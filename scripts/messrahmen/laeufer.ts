/** Messrahmen: ein Crew-Lauf in Node, ohne Obsidian.
 *
 *  Der Ablauf ist der des Plugins: `executeRun` aus `src/vendor/kit-app/vault-crews/core/orchestrator.ts` mit denselben Kern-Bausteinen (Parser, Prompt, Validierung mit
 *  Reparatur-Runde, Executor, `state.json`, `run.md`, `calls.jsonl.gz`). Ersetzt sind nur die Ports: Vault im Speicher (`speicher-vault.ts`),
 *  Netz über fetch (`netz.ts`), Familie aus dem Modellnamen (Kit `describeModel`, ohne LLM Endpoint Manager), Backend per Kit-Probe oder per Argument.
 *  Jeder Lauf beginnt auf einem frisch aus dem Fixture gebauten Vault; danach wird der ganze Vault samt Lauf-Ordner unter `ausDir` abgelegt.
 *  Der Mitschnitt ist immer an (für das Maß „gültig ohne Reparatur“); die Namensrichtlinie für neue Notizen (`safeName`) fehlt, Titel gehen roh durch. */
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { executeRun, type RunDeps } from '../../src/vendor/kit-app/vault-crews/core/orchestrator';
import { LocalLlmClient } from '../../src/vendor/kit-app/vault-crews/core/local-llm-client';
import { createCallRecorder } from '../../src/vendor/kit-app/vault-crews/core/call-log';
import type { RequestPort, SnapshotManifest, SnapshotStore } from '../../src/vendor/kit-app/vault-crews/core/ports';
import { recordingTransport } from '../../src/vendor/kit/recording-transport';
import { describeModel } from '../../src/vendor/kit/endpoint-source';
import { createBackendProbe } from '../../src/vendor/kit/backend-probe';
import { fetchModelContext } from '../../src/vendor/kit/model-context';
import { normalizeEndpoint } from '../../src/vendor/kit/endpoint';
import { authHeaders } from '../../src/vendor/kit/endpoint_config';
import { DEFAULT_REQUEST_SETTINGS, type BackendId, type Deviation } from '../../src/vendor/kit/sampling-profiles';
import { fetchCapability, fetchJsonTransport, fetchSseTransport, nodeClock } from './netz';
import { antwortSchema, armEinstellung, armGilt, mitSchema, type Arm, type Familie } from './arme';
import { SpeicherVault } from './speicher-vault';

export const CREWS = ['tags', 'ablegen', 'anlegen', 'zusammenfassung'] as const;
export type Crew = (typeof CREWS)[number];
export const FAMILIE: Record<Crew, Familie> = {
	tags: 'frontmatter.set', ablegen: 'note.file', anlegen: 'notes.create', zusammenfassung: 'section.write',
};

const CREW_ROOT = '_crews';
/** Grenzen wie die Standardwerte des Plugins (`DEFAULT_SETTINGS`, `MAX_LLM_CALLS_CEILING`, `MAX_NOTE_BYTES` in `src/vendor/kit-app/vault-crews/obsidian/app.ts`). */
const LIMITS = { maxWrites: 10, maxLlmCalls: 64, wallClockMs: 10 * 60_000, maxNoteBytes: 65_536, callTimeoutMs: 300_000, stallTimeoutMs: 60_000 };

export interface LaufOptionen {
	fixturesDir: string;
	crew: Crew;
	arm: Arm;
	/** OpenAI-kompatibler Endpunkt, etwa `http://localhost:1234/v1`. */
	endpunkt: string;
	modell: string;
	apiKey?: string;
	/** Backend fest vorgeben (`lmstudio`, `ollama`, …); sonst Kit-Probe gegen den Endpunkt. */
	backend?: BackendId;
	ausDir: string;
	nr: number;
}

export interface LaufMeta {
	crew: Crew; arm: Arm; modell: string; endpunkt: string; nr: number;
	status: string; runId: string; gestartet: string; dauer_ms: number;
	/** Was `checkResponse` an der Antwort beanstandet hat (Kit `Deviation`), je Aufruf gesammelt. */
	abweichungen: Deviation[];
}

/** Ordner eines Laufs unter `ausDir`: `<crew>/<modell>/<arm>/<nr>`. */
export function laufDir(ausDir: string, crew: Crew, modell: string, arm: Arm, nr: number): string {
	return join(ausDir, crew, modell.replace(/[^A-Za-z0-9._-]+/g, '_'), arm, String(nr).padStart(2, '0'));
}

function walk(dir: string, out: string[] = []): string[] {
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		if (statSync(p).isDirectory()) { out.push(p); walk(p, out); } else out.push(p);
	}
	return out;
}

function vaultPath(root: string, p: string): string { return relative(root, p).split(sep).join('/'); }

/** Baut den Vault eines Laufs aus dem Fixture: Notizsatz, Team-Datei und die Rolle des Arms mit dessen `max_tokens`. */
export function baueVault(fixturesDir: string, crew: Crew, arm: Arm): SpeicherVault {
	const base = join(fixturesDir, crew);
	const v = new SpeicherVault();
	const root = join(base, 'vault');
	for (const p of walk(root)) {
		if (statSync(p).isDirectory()) v.addFolder(vaultPath(root, p));
		else v.seed(vaultPath(root, p), readFileSync(p, 'utf8'));
	}
	const team = readFileSync(join(base, 'team.md'), 'utf8');
	v.seed(`${CREW_ROOT}/teams/${crew}.md`, team);
	const e = armEinstellung(arm);
	const rolle = readFileSync(join(base, `rolle-${e.rolle}.md`), 'utf8').replace(/^max_tokens: \d+$/m, `max_tokens: ${e.maxTokens}`);
	v.seed(`${CREW_ROOT}/agents/${agentOf(team)}.md`, rolle);
	return v;
}

/** Die Rolle des (einzigen) Modellschritts der Mess-Crew. */
function agentOf(teamMd: string): string {
	const m = /^---\n([\s\S]*?)\n---/.exec(teamMd);
	const fm = parseYaml(m?.[1] ?? '') as { tasks?: { kind?: string; agent?: string }[] };
	const agent = fm.tasks?.find((t) => t.kind === 'llm')?.agent;
	if (agent === undefined) throw new Error('Mess-Crew ohne Modellschritt');
	return agent;
}

/** Snapshot-Store im Speicher: der Messrahmen misst kein Rückgängig, der Orchestrator braucht den Store trotzdem (write-ahead vor jedem Schreiben). */
class SpeicherSnapshot implements SnapshotStore {
	private readonly manifests = new Map<string, SnapshotManifest>();
	async capture(runId: string, teamId: string, createdAt: number, path: string, existedBefore: boolean): Promise<void> {
		const m = this.manifests.get(runId) ?? { runId, teamId, createdAt, entries: [] };
		if (!m.entries.some((x) => x.path === path)) m.entries.push({ path, existedBefore, preHash: null, postHash: null, blob: null });
		this.manifests.set(runId, m);
	}
	async captureMove(runId: string, teamId: string, createdAt: number, from: string, to: string): Promise<void> {
		const m = this.manifests.get(runId) ?? { runId, teamId, createdAt, entries: [] };
		m.entries.push({ path: to, movedFrom: from, existedBefore: true, preHash: null, postHash: null, blob: null });
		this.manifests.set(runId, m);
	}
	async finalize(): Promise<void> { /* nichts zu halten */ }
	async load(runId: string): Promise<SnapshotManifest | null> { return this.manifests.get(runId) ?? null; }
	async readBlob(): Promise<string> { return ''; }
	async discard(runId: string): Promise<void> { this.manifests.delete(runId); }
	async list(): Promise<string[]> { return [...this.manifests.keys()]; }
}

/** Führt einen Lauf aus und legt Vault und `lauf.json` unter `laufDir(...)` ab. Ein Arm, der für die Familie nicht gilt, wirft. */
export async function fuehreLaufAus(o: LaufOptionen): Promise<{ dir: string; meta: LaufMeta }> {
	const familie = FAMILIE[o.crew];
	if (!armGilt(o.arm, familie)) throw new Error(`Arm ${o.arm} gilt nicht für ${o.crew} (${familie})`);
	const vault = baueVault(o.fixturesDir, o.crew, o.arm);
	const callLog = createCallRecorder();
	const recorded = recordingTransport(fetchSseTransport, (x) => { callLog.accept(x); });
	const schema = armEinstellung(o.arm).schema ? antwortSchema(familie) : null;
	const transport = schema === null ? recorded : mitSchema(recorded, schema);
	const endpoint = { url: o.endpunkt, model: o.modell, ...(o.apiKey !== undefined ? { apiKey: o.apiKey } : {}) };
	const withAuth = (key?: string): typeof fetchCapability => (req) => fetchCapability({ ...req, headers: { ...authHeaders(key), ...(req.headers ?? {}) } });
	const llm = new LocalLlmClient(
		endpoint,
		{ transport },
		fetchJsonTransport,
		(url, model, apiKey) => fetchModelContext(withAuth(apiKey), normalizeEndpoint(url), model.trim(), { timers: nodeClock }),
		nodeClock,
		{ callTimeoutMs: LIMITS.callTimeoutMs, stallTimeoutMs: LIMITS.stallTimeoutMs },
	);
	const probe = createBackendProbe(withAuth(o.apiKey));
	const abweichungen: Deviation[] = [];
	const request: RequestPort = {
		describe: (model) => { const d = describeModel(model, undefined); return { family: d.family, sentModel: d.sentModel }; },
		backendOf: async (cfg) => o.backend ?? (await probe(cfg.url, cfg.model ?? '').catch(() => null)) ?? 'unknown',
		recordRequest: () => { /* der Mitschnitt trägt die Anfrage */ },
		report: (ds) => { abweichungen.push(...ds); },
	};
	const deps: RunDeps = {
		vault, meta: vault, llm, request,
		snapshot: new SpeicherSnapshot(),
		clock: nodeClock,
		reporter: { emit: () => { /* kein Panel */ } },
		settings: {
			crewRoot: CREW_ROOT, configDir: '.obsidian', endpoints: [endpoint], deniedEndpoints: [],
			limits: LIMITS, undoHistoryDepth: 15, request: DEFAULT_REQUEST_SETTINGS,
		},
		abort: new AbortController().signal,
		callLog,
	};
	const gestartet = new Date();
	const result = await executeRun(`${CREW_ROOT}/teams/${o.crew}.md`, deps);
	const dauer = Date.now() - gestartet.getTime();

	const dir = laufDir(o.ausDir, o.crew, o.modell, o.arm, o.nr);
	rmSync(dir, { recursive: true, force: true });
	for (const [p, c] of vault.files) { const f = join(dir, 'vault', p); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, c); }
	for (const [p, b] of vault.binaries) { const f = join(dir, 'vault', p); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, b); }
	const meta: LaufMeta = {
		crew: o.crew, arm: o.arm, modell: o.modell, endpunkt: o.endpunkt, nr: o.nr,
		status: result.status, runId: result.runId, gestartet: gestartet.toISOString(), dauer_ms: dauer, abweichungen,
	};
	writeFileSync(join(dir, 'lauf.json'), `${JSON.stringify(meta, null, 2)}\n`);
	return { dir, meta };
}
