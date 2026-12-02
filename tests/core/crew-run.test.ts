// Die Naht zwischen Lauf-Schlange, API und Orchestrator: die frisch gelesene Crew-Datei und der eine Lauf je Eintrag.
import { beforeEach, describe, expect, it } from 'vitest';
import { createVaultCrewsApi } from '../../src/core/api';
import { inspectCrew, runJob } from '../../src/core/crew-run';
import { RunQueue } from '../../src/core/run-queue';
import { buildDenylist } from '../../src/core/paths';
import type { RunEvent } from '../../src/core/ports';
import { DEFAULT_REQUEST_SETTINGS } from '../../src/vendor/kit/sampling-profiles';
import { FakeClock } from '../helpers/fake-clock';
import { fakeRequestPort } from '../helpers/fake-request-port';
import { FakeSnapshotStore } from '../helpers/fake-snapshot';
import { FixtureMetadataPort, InMemoryVaultPort } from '../helpers/in-memory-vault';
import { RecorderReporter } from '../helpers/recorder-reporter';
import { ScriptLlmClient } from '../helpers/script-llm';

const MAXIMA = { maxWrites: 10, maxLlmCalls: 8, wallClockMs: 600_000, maxNoteBytes: 65_536, callTimeoutMs: 1000, stallTimeoutMs: 1000 };
const teamFm = (tasks: unknown[]): Record<string, unknown> => ({ 'crew-kind': 'team', name: 'Einordnen', version: 1, trigger: 'manual', write_scope: ['T/**/*.md'], tasks });
const TASKS = [
	{ id: 'c', kind: 'collector', collector: 'input.notes' },
	{ id: 'l', kind: 'llm', agent: 'a', inputs: ['c'], instruction: 'x', output: { family: 'frontmatter.set', allowed_keys: ['type'] } },
	{ id: 'w', kind: 'actions', inputs: ['l'], allowed_actions: ['frontmatter.patch'], allowed_keys: ['type'] },
];

describe('inspectCrew', () => {
	let vault: InMemoryVaultPort;
	let meta: FixtureMetadataPort;
	const inspect = (id: string) => inspectCrew(id, { meta, crewRoot: '_crews', denylist: buildDenylist('.obsidian', '_crews'), maxima: MAXIMA });
	const add = async (path: string, fm: Record<string, unknown>) => { await vault.create(path, 'x'); meta.setFrontmatter(path, fm); };

	beforeEach(async () => {
		vault = new InMemoryVaultPort();
		meta = new FixtureMetadataPort(vault);
		await add('_crews/agents/a.md', { 'crew-kind': 'agent', name: 'A' });
		await add('_crews/teams/einordnen.md', teamFm(TASKS));
	});

	it('liefert Name, Annahme von Notizen, Schreibbereich und ob die Crew verschiebt', async () => {
		expect(await inspect('einordnen')).toEqual({ kind: 'ok', name: 'Einordnen', acceptsNotes: true, writeScope: ['T/**/*.md'], movesNotes: false });
		await add('_crews/teams/ablegen.md', { ...teamFm([
			{ id: 'c', kind: 'collector', collector: 'input.notes' },
			{ id: 'l', kind: 'llm', agent: 'a', inputs: ['c'], instruction: 'x', output: { family: 'note.file', destinations: [{ folder: 'T/Ablage' }] } },
			{ id: 'w', kind: 'actions', inputs: ['l'], allowed_actions: ['note.move'] },
		]), review: false });
		expect(await inspect('ablegen')).toMatchObject({ kind: 'ok', movesNotes: true });
	});

	it('liest die Datei jedes Mal frisch', async () => {
		expect((await inspect('einordnen')).kind).toBe('ok');
		meta.setFrontmatter('_crews/teams/einordnen.md', { ...teamFm(TASKS), tasks: [] });
		const r = await inspect('einordnen');
		expect(r.kind).toBe('invalid');
		if (r.kind === 'invalid') expect(r.message).toContain('tasks');
	});

	it.each(['gibtsnicht', 'EINORDNEN', '../agents/a', 'sub/einordnen', 'einordnen.md', '.', '', 'a\\b'])('unbekannt: %j', async (id) => {
		await add('_crews/teams/sub/einordnen.md', teamFm(TASKS));
		expect(await inspect(id)).toEqual({ kind: 'unknown' });
	});
});

describe('runJob', () => {
	async function setup() {
		const vault = new InMemoryVaultPort();
		const meta = new FixtureMetadataPort(vault);
		await vault.create('_crews/teams/einordnen.md', 'x');
		meta.setFrontmatter('_crews/teams/einordnen.md', teamFm(TASKS));
		await vault.create('_crews/agents/a.md', 'Du ordnest ein.');
		meta.setFrontmatter('_crews/agents/a.md', { 'crew-kind': 'agent', name: 'A' });
		await vault.create('T/n.md', 'Text\n');
		const reporter = new RecorderReporter();
		const llm = new ScriptLlmClient([{ content: '{"items":[{"path":"T/n.md","set":{"type":"brief"}}]}' }]);
		const deps = {
			vault, meta, llm, reporter, request: fakeRequestPort(), snapshot: new FakeSnapshotStore(), clock: new FakeClock(Date.UTC(2026, 0, 1, 10)),
			settings: { crewRoot: '_crews', configDir: '.obsidian', endpoints: [{ url: 'http://localhost:1234', model: 'test-model' }], deniedEndpoints: [], limits: MAXIMA, undoHistoryDepth: 3, request: DEFAULT_REQUEST_SETTINGS },
		};
		return { vault, reporter, llm, deps };
	}

	it('führt die Crew des Eintrags mit seiner Übergabe aus, meldet den Fortschritt und reicht jedes Ereignis weiter', async () => {
		const s = await setup();
		const progress: [number, number][] = [];
		const out = await runJob({ ticket: 't', crewId: 'einordnen', caller: 'img', notes: ['T/n.md'] }, new AbortController().signal, (i, n) => progress.push([i, n]), s.deps);
		expect(out).toMatchObject({ status: 'ok', writes: 1, planned: 0, errorKind: null });
		expect(out.runId).not.toBeNull();
		expect(await s.vault.read(`_crews/runs/${out.runId}/run.md`)).toContain('- Aufrufer: img');
		expect(progress.map((p) => p[0])).toEqual([1, 2, 3]);
		expect(new Set(progress.map((p) => p[1]))).toEqual(new Set([3]));
		const types = s.reporter.events.map((e: RunEvent) => e.type);
		expect(types[0]).toBe('runStarted');
		expect(types).toContain('runFinished');
	});

	it('gibt das Abbruch-Signal an den Lauf', async () => {
		const s = await setup();
		const controller = new AbortController();
		controller.abort();
		const out = await runJob({ ticket: 't', crewId: 'einordnen', caller: 'x', notes: ['T/n.md'] }, controller.signal, () => {}, s.deps);
		expect(out.status).toBe('aborted');
		expect(s.llm.calls).toHaveLength(0);
	});
});

// `run_crew`: der bestätigte Lauf darf nur starten, wenn die beim Start gelesene Crew nichts berührt, was nicht in der Vorschau stand.
describe('run_crew — bestätigte Pfade gelten am gelesenen Stand des Laufs', () => {
	const REPLY = { content: '{"items":[{"path":"Privat/p.md","set":{"type":"brief"}}]}' };
	const fm = (scope: string[]): Record<string, unknown> => ({ ...teamFm(TASKS), write_scope: scope });

	async function setup() {
		const vault = new InMemoryVaultPort();
		const meta = new FixtureMetadataPort(vault);
		await vault.create('_crews/teams/e.md', 'x');
		meta.setFrontmatter('_crews/teams/e.md', fm(['T/**/*.md']));
		await vault.create('_crews/agents/a.md', 'A');
		meta.setFrontmatter('_crews/agents/a.md', { 'crew-kind': 'agent', name: 'A' });
		await vault.create('T/n.md', 'Text\n');
		await vault.create('Privat/p.md', 'Text\n');
		const deps = {
			vault, meta, llm: new ScriptLlmClient([REPLY, REPLY, REPLY]), reporter: new RecorderReporter(), request: fakeRequestPort(), snapshot: new FakeSnapshotStore(), clock: new FakeClock(Date.UTC(2026, 0, 1, 10)),
			settings: { crewRoot: '_crews', configDir: '.obsidian', endpoints: [{ url: 'http://localhost:1234', model: 'test-model' }], deniedEndpoints: [], limits: MAXIMA, undoHistoryDepth: 3, request: DEFAULT_REQUEST_SETTINGS },
		};
		const closed: string[] = [];
		const queue = new RunQueue({ execute: (j, s, p) => runJob(j, s, p, deps), queueClosed: (_n, k) => { closed.push(k); }, changed: () => {}, now: () => 1 });
		const api = createVaultCrewsApi({
			queue, ready: async () => {},
			listCrews: () => [{ id: 'e', name: 'E', description: '', acceptsNotes: true, writeScope: ['T/**/*.md'], review: false, valid: true }],
			inspectCrew: (id) => inspectCrew(id, { meta, crewRoot: '_crews', denylist: buildDenylist('.obsidian', '_crews'), maxima: MAXIMA }),
			folders: () => ({ crewRoot: deps.settings.crewRoot, configDir: '.obsidian' }), errorText: (k) => `Klasse ${k}`,
		});
		/** Ruft das Werkzeug; `during` läuft im Bestätigungs-Dialog. */
		const tool = (during: () => void | Promise<void> = () => {}, notes = ['Privat/p.md']) =>
			api.executeTool('run_crew', { crew: 'e', notes }, { confirm: async () => { await during(); return true; } });
		const widen = (): void => { meta.setFrontmatter('_crews/teams/e.md', fm(['**/*.md'])); };
		return { vault, meta, deps, queue, api, closed, tool, widen };
	}

	it('während der Bestätigung geweiteter Schreibbereich: verweigert, nichts geschrieben, lesbare Meldung', async () => {
		const s = await setup();
		const r = await s.tool(s.widen);
		expect(r).toMatchObject({ ok: true, data: { status: 'refused', errorKind: 'scope_changed', writes: 0 } });
		if (r.ok) expect(r.content).toContain('Klasse scope_changed');
		expect(await s.vault.read('Privat/p.md')).toBe('Text\n');
		const runId = (r as { data: { runId: string } }).data.runId;
		expect(await s.vault.read(`_crews/runs/${runId}/run.md`)).toContain('**/*.md');
	});

	it('die Verweigerung leert die Schlange nicht, und der direkte Lauf der API nimmt die Crew-Datei vom Start', async () => {
		const s = await setup();
		let direct: Promise<unknown> = Promise.resolve();
		const r = await s.tool(async () => {
			s.widen();
			const t = await s.api.run('e', { caller: 'img', notes: ['Privat/p.md'] });
			direct = s.api.wait((t as { ticket: string }).ticket);
		});
		// Der direkte Lauf wurde während der Bestätigung angenommen und lief vor dem Werkzeug.
		expect(await direct).toMatchObject({ status: 'ok', writes: 1 });
		expect(r).toMatchObject({ ok: true, data: { status: 'refused', errorKind: 'scope_changed' } });
		expect(s.closed).toEqual([]);
	});

	it('ein bestätigter Eintrag verschmilzt in der Schlange nicht mit einem unbestätigten gleichen Inhalts', async () => {
		const s = await setup();
		const release = s.queue.hold()!;
		const direct = await s.api.run('e', { caller: 'img', notes: ['Privat/p.md'] });
		const tool = s.tool();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(s.queue.status().queued).toBe(2);
		s.widen();
		release();
		expect(await s.api.wait((direct as { ticket: string }).ticket)).toMatchObject({ status: 'ok' });
		expect(await tool).toMatchObject({ ok: true, data: { status: 'refused', errorKind: 'scope_changed' } });
	});

	it('Teilmenge genügt: ein während der Bestätigung verengter Schreibbereich läuft', async () => {
		const s = await setup();
		s.meta.setFrontmatter('_crews/teams/e.md', fm(['T/**/*.md', 'Privat/**/*.md']));
		const r = await s.tool(() => { s.meta.setFrontmatter('_crews/teams/e.md', fm(['Privat/**/*.md'])); });
		expect(r).toMatchObject({ ok: true, data: { status: 'ok', writes: 1 } });
	});

	it('wechselt der Crew-Ordner während der Bestätigung, startet nichts', async () => {
		const s = await setup();
		await s.vault.create('_neu/teams/e.md', 'x');
		s.meta.setFrontmatter('_neu/teams/e.md', fm(['T/**/*.md']));
		await s.vault.create('_neu/agents/a.md', 'A');
		s.meta.setFrontmatter('_neu/agents/a.md', { 'crew-kind': 'agent', name: 'A' });
		const r = await s.tool(() => { s.deps.settings.crewRoot = '_neu'; });
		expect(r).toMatchObject({ ok: true, data: { status: 'refused', errorKind: 'scope_changed' } });
	});
});
