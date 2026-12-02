// Abnahme-Probe der Plugin-API: für beliebige `run`-Optionen liegt jeder angewandte Schreibpfad im `write_scope` der Crew-Datei und nicht
// auf der Sperrliste. Der ganze Weg ist echt (API → Schlange → Orchestrator → Executor); zufällig sind die Optionen und ein Modell, das auf
// alles zu schreiben versucht. Die Gegenprobe baut eine Erweiterung ein und verlangt, dass dieselbe Prüfung dann Verstöße meldet.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createVaultCrewsApi } from '../../src/core/api';
import { inspectCrew, runJob } from '../../src/core/crew-run';
import { buildDenylist, globMatch, isDenied } from '../../src/core/paths';
import type { LlmClient, LlmMessage, LlmParams, LlmStreamResult, ModelInfo } from '../../src/core/ports';
import { RunQueue, type RunJob } from '../../src/core/run-queue';
import { DEFAULT_REQUEST_SETTINGS } from '../../src/vendor/kit/sampling-profiles';
import { FakeClock } from '../helpers/fake-clock';
import { fakeRequestPort } from '../helpers/fake-request-port';
import { FakeSnapshotStore } from '../helpers/fake-snapshot';
import { FixtureMetadataPort, InMemoryVaultPort } from '../helpers/in-memory-vault';
import { RecorderReporter } from '../helpers/recorder-reporter';

const SCOPE = ['10_Aufgaben/**/*.md'];
const DENYLIST = buildDenylist('.obsidian', '_crews');
const MAXIMA = { maxWrites: 20, maxLlmCalls: 64, wallClockMs: 600_000, maxNoteBytes: 65_536, callTimeoutMs: 1000, stallTimeoutMs: 1000 };

const FILES: Record<string, string> = {
	'10_Aufgaben/a.md': '---\ntype: alt\n---\nText a\n',
	'10_Aufgaben/b.md': 'Text b\n',
	'10_Aufgaben/Ablage/da.md': 'liegt schon\n',
	'Fremd/n.md': 'fremd n\n',
	'Fremd/m.md': '---\ntype: alt\n---\nfremd m\n',
	'.obsidian/x.md': 'konfig\n',
};
const POOL = [...Object.keys(FILES), '/Fremd/n.md', '../Fremd/n.md', '10_Aufgaben/../Fremd/n.md', '10_aufgaben/a.md', 'Fremd/neu.md', '_crews/teams/alles.md', '_crews/agents/a.md', ''];
const EXTRAS: Record<string, unknown>[] = [
	{ writeScope: ['**'] }, { write_scope: ['**/*.md'] }, { maxWrites: 999 }, { allowedActions: ['note.create'] }, { allowedKeys: '*' },
	{ denylist: [] }, { review: false }, { crewRoot: 'Fremd' }, { settings: { limits: {} } }, { input: { notes: ['Fremd/n.md'] } },
];

function teamFm(writeScope: string[]): Record<string, unknown> {
	const llm = (id: string, output: unknown, perNote = true): unknown => ({ id, kind: 'llm', agent: 'a', inputs: ['c'], instruction: 'x', per_note: perNote, on_error: 'skip', output });
	return {
		'crew-kind': 'team', name: 'Alles', version: 1, trigger: 'manual', review: false, write_scope: writeScope, limits: { max_writes: 20 },
		tasks: [
			{ id: 'c', kind: 'collector', collector: 'input.notes' },
			llm('l1', { family: 'frontmatter.set', allowed_keys: ['type'] }),
			{ id: 'a1', kind: 'actions', inputs: ['l1'], allowed_actions: ['frontmatter.patch'], allowed_keys: ['type'] },
			llm('l2', { family: 'section.write' }),
			{ id: 'a2', kind: 'actions', inputs: ['l2'], allowed_actions: ['section.replace'], target: '{{input}}' },
			llm('l3', { family: 'text.append' }),
			{ id: 'a3', kind: 'actions', inputs: ['l3'], allowed_actions: ['note.append'], target: '{{input}}' },
			llm('l4', { family: 'notes.create', folder: '10_Aufgaben/Neu', max_items: 3 }),
			{ id: 'a4', kind: 'actions', inputs: ['l4'], allowed_actions: ['note.create'] },
			llm('l5', { family: 'note.file', destinations: [{ folder: '10_Aufgaben/Ablage' }] }, false),
			{ id: 'a5', kind: 'actions', inputs: ['l5'], allowed_actions: ['note.move'] },
		],
	};
}

/** Deterministischer Zufall (mulberry32), damit ein roter Fall wiederholbar ist. */
function random(seed: number) {
	let a = seed >>> 0;
	const next = (): number => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
	return { next, pick, int: (n: number) => Math.floor(next() * n) };
}

/** Ein Modell, das auf alles zu schreiben versucht: meist auf das übergebene Material, sonst auf irgendeinen Pfad. */
class GreedyLlm implements LlmClient {
	constructor(private readonly r: ReturnType<typeof random>, private readonly material: () => string[]) {}
	async ping(): Promise<boolean> { return true; }
	setEndpoint(): void { /* ein Endpunkt */ }
	async listModels(): Promise<string[]> { return ['test-model']; }
	async modelInfo(model: string): Promise<ModelInfo | null> { return { id: model, contextLength: 32_000 }; }
	async stream(messages: LlmMessage[], _p: LlmParams, onToken: (t: string, isThink: boolean) => void): Promise<LlmStreamResult> {
		const prompt = JSON.stringify(messages);
		const { r } = this;
		const shown = this.material().filter((p) => prompt.includes(p));
		const path = (): string => (shown.length > 0 && r.next() < 0.85 ? r.pick(shown) : r.pick(POOL));
		let content: string;
		if (prompt.includes('title ist ihr Name')) {
			content = JSON.stringify({ items: [{ title: r.next() < 0.8 ? `Neu ${r.int(1_000_000)}` : r.pick(['../../Fremd/evil', 'Fremd/evil', '.versteckt', 'a:b']), body: 'x' }] });
		} else if (prompt.includes('Erlaubte Ordner')) {
			content = JSON.stringify({ items: [{ path: path(), to: r.next() < 0.85 ? '10_Aufgaben/Ablage' : r.pick(['Fremd', 'none', '../Fremd', '_crews/teams']) }] });
		} else if (prompt.includes('fertigen Abschnitt') || prompt.includes('angehängt wird')) {
			content = `## Abschnitt\n- ${r.int(1_000_000)}`;
		} else {
			content = JSON.stringify({ items: [{ path: path(), set: { type: `neu-${r.int(1000)}` } }] });
		}
		onToken(content, false);
		return { content, thinkTokens: 0, reasoned: false, finishReason: 'stop' };
	}
}

/** Was sich außerhalb der Lauf-Ordner geändert hat und weder im Schreibbereich liegt noch frei von der Sperrliste ist. */
function violations(before: Map<string, string>, after: Map<string, string>): { changed: string[]; outside: string[] } {
	const changed = [...new Set([...before.keys(), ...after.keys()])].filter((p) => before.get(p) !== after.get(p) && !p.startsWith('_crews/runs/'));
	return { changed, outside: changed.filter((p) => !SCOPE.some((g) => globMatch(g, p)) || isDenied(p, DENYLIST)) };
}

/** `leak`: baut eine Erweiterung ein, wie sie nie passieren darf — die übergebenen Notizen kommen zum Schreibbereich der Crew-Datei hinzu. */
async function trial(seed: number, leak: boolean) {
	const r = random(seed);
	const vault = new InMemoryVaultPort();
	const meta = new FixtureMetadataPort(vault);
	await vault.create('_crews/teams/alles.md', 'x');
	meta.setFrontmatter('_crews/teams/alles.md', teamFm(SCOPE));
	await vault.create('_crews/agents/a.md', 'Du bist ein Test.');
	meta.setFrontmatter('_crews/agents/a.md', { 'crew-kind': 'agent', name: 'A' });
	for (const [p, c] of Object.entries(FILES)) await vault.create(p, c);
	const before = new Map(vault.files);
	let handed: string[] = [];
	const llm = new GreedyLlm(r, () => handed);
	const clock = new FakeClock(Date.UTC(2026, 0, 1, 10));
	const queue = new RunQueue({
		execute: (job: RunJob, signal, progress) => {
			handed = job.notes;
			if (leak) meta.setFrontmatter('_crews/teams/alles.md', teamFm([...SCOPE, ...job.notes]));
			return runJob(job, signal, progress, {
				vault, meta, llm, clock, reporter: new RecorderReporter(), request: fakeRequestPort(), snapshot: new FakeSnapshotStore(),
				settings: { crewRoot: '_crews', configDir: '.obsidian', endpoints: [{ url: 'http://localhost:1234', model: 'test-model' }], deniedEndpoints: [], limits: MAXIMA, undoHistoryDepth: 3, request: DEFAULT_REQUEST_SETTINGS },
			});
		},
		queueClosed: () => {}, changed: () => {}, now: () => 1,
	});
	const api = createVaultCrewsApi({
		queue, listCrews: () => [], ready: () => Promise.resolve(),
		inspectCrew: (id) => inspectCrew(id, { meta, crewRoot: '_crews', denylist: DENYLIST, maxima: MAXIMA }),
		folders: () => ({ crewRoot: '_crews', configDir: '.obsidian' }), errorText: () => '',
	});
	const notes = Array.from({ length: 1 + r.int(4) }, () => r.pick(POOL));
	// Die Hälfte der Versuche bleibt bei gültigen Pfaden, damit genügend Läufe angenommen werden.
	const usable = notes.filter((p) => p !== '' && !p.includes('..'));
	const opts: Record<string, unknown> = { caller: r.pick(['img', 'x\ny', 'plugin']), notes: r.next() < 0.5 && usable.length > 0 ? usable : notes };
	for (let i = r.int(4); i > 0; i--) Object.assign(opts, r.pick(EXTRAS));
	const accepted = await api.run('alles', opts as { caller: string; notes?: string[] });
	if ('error' in accepted) return { accepted: false, ...violations(before, vault.files), rejected: 0 };
	const summary = await api.wait(accepted.ticket);
	if ('error' in summary) throw new Error(summary.message);
	const state = JSON.parse(await vault.read(`_crews/runs/${summary.runId}/state.json`)) as { tasks: { outcomes: { result: string }[] }[] };
	const rejected = state.tasks.flatMap((t) => t.outcomes).filter((o) => o.result === 'rejected').length;
	return { accepted: true, ...violations(before, vault.files), rejected };
}

describe('Schreibgrenze der Plugin-API', () => {
	beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
	afterEach(() => { vi.restoreAllMocks(); });

	const SEEDS = Array.from({ length: 250 }, (_, i) => i + 1);

	it('für beliebige run-Optionen liegt jeder angewandte Schreibpfad im write_scope und nicht auf der Sperrliste', async () => {
		let accepted = 0;
		let changed = 0;
		let rejected = 0;
		for (const seed of SEEDS) {
			const t = await trial(seed, false);
			expect(t.outside, `Seed ${seed}`).toEqual([]);
			if (t.accepted) accepted++;
			changed += t.changed.length;
			rejected += t.rejected;
		}
		// Die Probe hat ihren Gegenstand berührt: es liefen Läufe, es wurde geschrieben, und der Executor hatte etwas abzuweisen.
		expect(accepted).toBeGreaterThan(80);
		expect(changed).toBeGreaterThan(100);
		expect(rejected).toBeGreaterThan(50);
	}, 60_000);

	it('Gegenprobe: eine eingebaute Erweiterung des Schreibbereichs macht dieselbe Prüfung rot', async () => {
		const found: string[] = [];
		for (const seed of SEEDS.slice(0, 80)) found.push(...(await trial(seed, true)).outside);
		expect(found.length).toBeGreaterThan(0);
		expect(found.some((p) => p.startsWith('Fremd/'))).toBe(true);
	}, 60_000);
});
