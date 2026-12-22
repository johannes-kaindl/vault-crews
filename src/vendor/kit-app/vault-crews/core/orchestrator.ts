// vendored from obsidian-kit@0.161.0, src/apps/vault-crews/core/orchestrator.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Orchestrator: die deterministische Run-Zustandsmaschine (Spec §3.1).
 *  IDLE → PREFLIGHT → RUNNING(1..n, sequenziell) → COMMITTING → DONE, mit
 *  REFUSED (Preflight) und FAILED/ABORTED (Partial-Commit, §5.3). Das LLM entscheidet
 *  nur Inhalte innerhalb enger Verträge; hier lebt Ablauf, Pfade, Schreibgrenzen.
 *  Pure: ausschließlich über injizierte Ports (ports.ts) — kein obsidian-Import. */
import { noteName } from '../../../kit/rel-path';
import { buildDenylist, expandTarget, normalizeVaultPath } from './paths';
import { globMatch } from '../../../kit/glob-match';
import { parseAgentDef, parseTeamDef } from './crew-parser';
import { collectorSource, emptyInputSource, runCollector } from './collectors';
import { buildPrompt } from './prompt-builder';
import { resolveDestinations, resolveValueTables } from './value-sources';
import { buildSchema } from './schemas';
import { validateOutput } from './output-validator';
import { executeActions, type ExecutorContext } from './action-executor';
import { buildRunMd, buildStateJson } from './run-log';
import { fnv1a } from './collectors';
import { isAlwaysOnThinker } from './model-info';
import { resolveTaskModel } from './model-resolution';
import { buildCrewParams } from './crew-request';
import { isLinkRetarget } from '../../../kit/link-retarget';
import { redactKeysInValue } from '../../../kit/redact';
import { errorMessage as errMsg } from '../../../kit/error-message';
import { gzipText } from '../../../kit/gzip-text';
import { isInFolder } from '../../../kit/folder-scope';
import { checkRelPath } from '../../../kit/rel-path';
import { buildCallEntries, redactCallEntry, serializeCallEntry, type CallOutcome, type CallRecorder } from './call-log';
import { askUntilValid, type AskReply, type AskUntilValidResult, type TextMessage, type Verdict } from '../../../kit/answer-retry';
import { normalizeEndpoint } from '../../../kit/endpoint';
import { resolveActiveEndpointConfig, type EndpointConfig } from '../../../kit/endpoint_config';
import { localDate, localParts } from '../../../kit/local-stamp';
import type { ClockPort } from '../../../kit/clock';
import { isTruncated, checkResponse, type BackendId, type FamilyId, type RequestSettings, type ThinkingLevel } from '../../../kit/sampling-profiles';
import { LlmCallError } from './ports';
import type {
	LlmClient, LlmMessage, LlmParams, LlmStreamResult, MetadataPort, RequestPort, RunReporter, SnapshotStore, VaultPort,
} from './ports';
import type {
	Action, ActionsTaskDef, AgentDef, Artifact, CollectedFile, CollectorTaskDef, Destination, ErrorKind, LlmTaskDef, NoteRecord,
	RunInput, RunLimits, RunResult, RunState, RunStatus, SlugTableData, TaskDef, TaskRecord, TeamDef,
} from './types';
import { isPlainObject } from '../../../kit/settings_schema';

export interface RunDeps {
	vault: VaultPort;
	meta: MetadataPort;
	llm: LlmClient;
	/** Familie/Backend des Modells und die Sitzungs-Aufzeichnung der Anfragen (Abschnitt „Anfrage"). */
	request: RequestPort;
	snapshot: SnapshotStore;
	clock: ClockPort;
	reporter: RunReporter;
	/** configDir: injiziert (Vault#configDir) für die Denylist — nicht im Skelett-RunDeps,
	 *  aber vom pure-Layer (buildDenylist) zwingend benötigt; Wiring liefert es in Task 16. */
	settings: {
		crewRoot: string;
		configDir: string;
		endpoints: EndpointConfig[];
		/** Warum der LLM Endpoint Manager keinen Endpunkt liefert (z. B. `secret-missing`); nur Protokolltext. */
		endpointHint?: string;
		deniedEndpoints: string[];
		limits: RunLimits;
		undoHistoryDepth: number;
		/** Plugin-Überschreibungen und Denkstufe je Modus (Abschnitt „Anfrage"). */
		request: RequestSettings;
	};
	abort: AbortSignal;
	/** Letzte Zulassung an genau der Crew, mit der dieser Lauf rechnet (vor Endpunkt, Sperre und Lauf-Ordner): ein Text verweigert den Lauf
	 *  (`scope_changed`), `null` lässt ihn zu. */
	admit?: (team: TeamDef) => string | null;
	/** Aufrufer und übergebene Notizen dieses Laufs (`input.notes`). Steht in run.md und state.json (über `persist()`), nie in einem Prompt. */
	input?: RunInput;
	/** Mitschnitt je Modellaufruf: der Puffer, den der `recordingTransport` am Draht füllt. Fehlt er, ist der Mitschnitt aus und der Orchestrator ruft nichts. */
	callLog?: CallRecorder;
	/** Namensrichtlinie für den Dateinamen einer vom Modell vorgeschlagenen neuen Notiz (`note.create`), siehe `ExecutorContext.safeName`. */
	safeName?: (segment: string) => string;
}

type TaskStatus = TaskRecord['status'];
interface Refusal { kind: ErrorKind; message: string; }

/** Obergrenze der Notizen, die ein `per_note`-Schritt verarbeitet; weitere stehen als `skipped` im Protokoll. */
export const PER_NOTE_MAX = 20;
/** Die Gesamtgrenze der Collector-Eingabe in Zeichen (`TOTAL_CAP` in collectors.ts), nur für die Meldung. */
const TOTAL_CAP_CHARS = 262_144;
/** Name der Einstellung, die `limits.wallClockMs` setzt (EN-Name in Klammern), für die Meldung bei Ablauf der Wanduhr. */
const WALL_CLOCK_SETTING = 'Zeitlimit (Minuten)';
/** Anteil des Kontexts, den das Budget des Prompts freihält (`Kontext - max_tokens - 22 %`). Gemessen am 2026-12-02 (Welle 40) an LM Studio gegen `usage.prompt_tokens`, je 24 Proben aus Markdown, JSON
 *  und Code: die Schätzung (Zeichen / 3,5) liegt unter der echten Zählung, Verhältnis echt/geschätzt Median 1,09 (qwen3.8-27b) und 1,11 (gemma-4-e4b), 95-Prozent-Wert 1,23 und 1,28, Maximum 1,31.
 *  Reserve = 1 - 1/1,28 = 22 %. Vorher 15 %: bei `max_tokens` unter rund einem Drittel des Kontexts konnte der Prompt den Kontext übersteigen. Die Reparatur-Runde (Prompt plus ungültige Antwort) fängt der Overflow-Retry nur beim ersten Aufruf. */
const BUDGET_RESERVE = 0.22;
const CONTEXT_FALLBACK = 8192;
/** Namen der Mitschnitt-Dateien im Lauf-Ordner: die lesbare Zwischendatei während des Laufs, die gepackte danach. */
const CALL_LOG_JSONL = 'calls.jsonl';
const CALL_LOG_GZ = 'calls.jsonl.gz';
/** Die Aufforderung am Ende der Reparatur-Nachricht (Kit `askUntilValid`, `instruction`): der Ausgangs-Prompt mit dem Format steht davor in der History. */
const REPAIR_INSTRUCTION = 'Antworte erneut, exakt in dem im System-Prompt geforderten Format.';
type ValidatedOutput = { ok: true; json: unknown; actions: Action[] };

/** Was für jeden Modellaufruf eines `llm`-Tasks feststeht (Agent, Modell, gesendete Parameter, Budget). */
interface LlmCallContext {
	task: LlmTaskDef; rec: TaskRecord; agent: AgentDef;
	model: string; sentModel: string; wire: LlmParams['params']; thinkingLevel: ThinkingLevel; family: FamilyId | null;
	check: { family: FamilyId | null; thinking: ThinkingLevel; backend: BackendId };
	sentMax: number; budget: number;
	/** Wertemengen aus dem Bestand (`values`), einmal je Schritt aufgelöst: sie liegen über den Tabellen der Eingaben. */
	extraTables: Record<string, SlugTableData>;
	/** Die fertige Zielliste von `note.file` (feste Ziele, dann Laufzeitziele), einmal je Schritt aufgelöst; sonst leer. */
	destinations: Destination[];
}
/** Was ein einzelner Aufruf sieht: seine Eingaben, den Namen für Rohantwort-Dateien und, in `per_note`, den Pfad der Notiz. */
interface NoteCall {
	inputs: Artifact[];
	/** Basis des Dateinamens der Rohantworten (`artifacts/<label>-<n>.txt`); bei `per_note` mit Notiz-Index. */
	label: string;
	/** Pfad der gerade bearbeiteten Notiz; null außerhalb von `per_note` (für Prüfung und Schema der Tasks 5 und 7). */
	notePath: string | null;
}
/** Wohin die Austausche eines `stream()`-Aufrufs gehören: der Schritt (bei `per_note` mit Notiz) und die laufende Nummer der Chat-Anfragen innerhalb des Modellaufrufs
 *  (`n` zählt Overflow-Wiederholung, Reparatur und Fallback ohne Stream weiter). */
interface CallLogContext { kontext: string; versuch: { n: number }; }
interface CallFailure { ok: false; kind: ErrorKind; message: string; aborted: boolean; promptHash: string | null; }
type CallResult = { ok: true; value: ValidatedOutput; promptHash: string | null } | CallFailure;

export function executeRun(teamPath: string, deps: RunDeps): Promise<RunResult> {
	return new RunFsm(teamPath, deps).run();
}

/** Die Schwärzung des Lauf-Zustands warf (fail-closed); es wurde nichts geschrieben. */
class RedactionFailed extends Error {
	constructor(reason: string) { super(`Lauf-Zustand nicht schwärzbar: ${reason}`); }
}

/** Der Stream wurde vom Nutzer abgebrochen, während eine Reparatur-Antwort lief (kein Fehler des Modells). */
class StreamAborted extends Error {}

class RunFsm {
	private readonly state: RunState;
	private readonly denylist: string[];
	private limits: RunLimits;
	private readonly artifacts = new Map<string, Artifact>();
	/** Pfad → fnv1a des Stands, den dieser Lauf zuletzt selbst geschrieben hat (Stale-Schutz späterer Schritte). */
	private readonly ownHashes = new Map<string, string>();
	/** Der Lauf-Stand ist abgeschlossen; ein zweiter Ausgang (Absturz, dann Schwärzungsfehler) schließt ihn nicht noch einmal. */
	private sealed = false;
	/** Je geschriebenem Pfad der Text, den der Lauf selbst hinterlassen hat. Er wird beim Schreiben festgehalten, nicht am Laufende von der Platte gelesen: sonst zählte, was Nutzer oder Sync
	 *  während des Laufs ändern, als Ergebnis des Laufs, und das Rückgängig überschriebe es mit Haken. */
	private readonly runTexts = new Map<string, string>();
	/** Pfade, in die während des Laufs jemand anderes geschrieben hat. Ihr Stand in `runTexts` bleibt der davor, auch wenn der Lauf sie danach noch einmal schreibt (beim Rückgängig: geändert). */
	private readonly foreign = new Set<string>();
	/** Collector-Task-Id → Quelle, fuer Collectors, die 0 Notizen fanden. */
	private readonly emptyCollectors = new Map<string, string>();
	private readonly agents = new Map<string, AgentDef>();
	private readonly modelCtx = new Map<string, number | null>();
	/** Der aufgelöste Endpunkt — trägt URL, Schlüssel und Modell zusammen. Vor der
	 *  Auflösung null; jede Modellfrage geht über ihn. */
	private activeEndpoint: EndpointConfig | null = null;
	/** Was der aktive Endpunkt tatsächlich meldet. Entscheidet, ob der Modell-Wunsch eines
	 *  Agenten auf DIESER Leitung überhaupt existiert. */
	private availableModels: ReadonlySet<string> = new Set();
	private team: TeamDef | null = null;
	/** Backend hinter dem aktiven Endpunkt — einmal je Lauf nach der Endpunkt-Wahl erkannt. */
	private backend: BackendId = 'unknown';
	private stopped = false;   // ein Task hat den Lauf abgebrochen (on_error abort / actions-Fail)
	private aborted = false;   // Watchdog / User-Abbruch
	/** `acquireLock` hat die endgültige Lauf-Id gewählt; davor ist `state.runId` nur die Vorab-Id (Zeitstempel + Crew). */
	private runIdFinal = false;
	/** Die Lauf-Id, mit der DIESER Lauf die Sperre genommen hat; `null`, solange er keine nahm. */
	private lockRunId: string | null = null;
	/** Mitschnitt: Zahl der geschriebenen Zeilen, die Zeilen selbst (für das Packen am Ende) und der erste Schreibfehler. */
	private callNr = 0;
	private readonly callLines: string[] = [];
	private callLogError: string | null = null;

	constructor(private readonly teamPath: string, private readonly deps: RunDeps) {
		const now = deps.clock.now();
		const teamId = noteName(teamPath);
		this.limits = deps.settings.limits;
		this.denylist = buildDenylist(deps.settings.configDir, deps.settings.crewRoot);
		this.state = {
			runId: formatRunId(now, teamId), teamId, teamPath,
			status: 'running', startedAt: now, endedAt: null,
			model: '', contextLength: null, alwaysOnThinker: false,
			writeRegister: [], llmCalls: 0, tasks: [], errorTask: null, errorKind: null,
			...(deps.input !== undefined ? { input: { caller: deps.input.caller, notes: [...deps.input.notes] } } : {}),
		};
	}

	async run(): Promise<RunResult> {
		try {
			return await this.runPhases();
		} catch (e) {
			// Die Schwärzung wirft fail-closed (Zirkel, BigInt, kein JSON-Abbild): dann ist nichts
			// geschrieben worden, und der Lauf endet als Fehler, ohne erneut persist() zu rufen.
			if (e instanceof RedactionFailed) return this.finishUnredactable(e);
			return this.finishCrashed(e);
		}
	}

	private async runPhases(): Promise<RunResult> {
		const refusal = await this.preflight();
		if (refusal !== null) return this.finishRefused(refusal);

		this.deps.reporter.emit({ type: 'runStarted', runId: this.state.runId, teamId: this.state.teamId });
		await this.taskLoop();
		await this.finalize();

		const result = this.result();
		this.announce(result);
		return result;
	}

	// ── PREFLIGHT ────────────────────────────────────────────────────────────

	private async preflight(): Promise<Refusal | null> {
		return (
			(await this.parseTeamAndAgents())
			?? this.checkAdmission()
			?? this.checkLinksFollowMoves()
			?? (await this.checkEndpointAndModel())
			?? (await this.acquireLock())
			?? (await this.openRun())
		);
	}

	private async parseTeamAndAgents(): Promise<Refusal | null> {
		const agentFolder = `${this.deps.settings.crewRoot}/agents`;
		let knownAgents: string[] = [];
		try {
			knownAgents = (await this.deps.meta.listMarkdownFiles(agentFolder)).map(noteName);
		} catch { knownAgents = []; }

		const teamFm = await this.deps.meta.getFrontmatter(this.teamPath);
		const teamRes = parseTeamDef(this.teamPath, teamFm, { knownAgents, maxima: this.limits, denylist: this.denylist });
		if (!teamRes.ok) return { kind: 'crew_invalid', message: teamRes.errors.join('\n') };
		this.team = teamRes.value;

		const llmTasks = this.team.tasks.filter((t): t is LlmTaskDef => t.kind === 'llm');
		this.limits = { ...this.limits, maxLlmCalls: llmTasks.length * 2 };

		const errors: string[] = [];
		for (const agentId of new Set(llmTasks.map((t) => t.agent))) {
			const path = `${agentFolder}/${agentId}.md`;
			try {
				const fm = await this.deps.meta.getFrontmatter(path);
				const body = await this.deps.meta.getBody(path);
				const res = parseAgentDef(path, fm, body);
				if (res.ok) this.agents.set(agentId, res.value);
				else errors.push(...res.errors);
			} catch (e) {
				errors.push(`${path}: nicht lesbar (${errMsg(e)})`);
			}
		}
		if (errors.length > 0) return { kind: 'crew_invalid', message: errors.join('\n') };
		return null;
	}

	private checkAdmission(): Refusal | null {
		const message = this.team === null ? null : this.deps.admit?.(this.team) ?? null;
		return message === null ? null : { kind: 'scope_changed', message };
	}

	/** Eine Crew mit `note.move` startet nicht, wenn Obsidian die Links beim Verschieben nicht selbst nachzieht: sonst fragt Obsidian im Lauf
	 *  per Dialog „Update links“, und der Lauf (auch ein unbeaufsichtigter) wartet auf einen Klick und hält die Ein-Lauf-Sperre. Das ist
	 *  die Prüfung VOR Sperre, Lauf-Ordner und Snapshot. Wirft der Port, gilt die Einstellung als „aus“. */
	private checkLinksFollowMoves(): Refusal | null {
		const moves = this.team?.tasks.some((t) => t.kind === 'actions' && t.allowedActions.includes('note.move')) ?? false;
		if (!moves) return null;
		let follows = false;
		try { follows = this.deps.vault.linksFollowMoves(); } catch { follows = false; }
		if (follows) return null;
		return {
			kind: 'links_not_followed',
			message: 'Die Crew verschiebt Notizen (note.move), aber in Obsidian ist „Interne Links automatisch aktualisieren“ aus '
				+ '(Einstellungen → Dateien und Links). Obsidian würde im Lauf nach den Links fragen und der Lauf wartete auf einen Klick; die Crew startet deshalb nicht.',
		};
	}

	private async checkEndpointAndModel(): Promise<Refusal | null> {
		const denied = new Set(this.deps.settings.deniedEndpoints.map(normalizeEndpoint));
		const candidates = this.deps.settings.endpoints.filter((e) => !denied.has(normalizeEndpoint(e.url)));
		const active = await resolveActiveEndpointConfig(candidates, (cfg) => this.deps.llm.ping(cfg));
		if (active === null) {
			const hint = this.deps.settings.endpointHint;
			return { kind: 'endpoint_unreachable', message: hint ? `Kein erreichbarer LLM-Endpoint (${hint})` : 'Kein erreichbarer LLM-Endpoint' };
		}
		this.activeEndpoint = active;
		// Das Modell, auf dem der Lauf standardmäßig rechnet — es gehört jetzt zur Leitung,
		// nicht mehr zu einem globalen Feld. Einzelne Tasks können davon abweichen, wenn ihr
		// Agent ein Modell nennt, das DIESER Endpunkt führt (s. resolveTaskModel).
		this.state.model = active.model?.trim() ?? '';
		// Der resolveActiveEndpoint-Treffer ist per ping() bestätigt erreichbar — alle
		// nachfolgenden Calls (listModels/modelInfo/stream) MÜSSEN ihn auch tatsächlich
		// ansprechen, sonst bricht Multi-Endpoint-Failover (endpoints[0] tot, [1] lebt).
		this.deps.llm.setEndpoint(active);
		// Das Backend bestimmt, welche Sampling-Felder wirken (Profil-Tabelle). Der Port wirft nie;
		// „unbekannt" ist ein gültiger Zustand und schickt dann nur, was jedes Backend versteht.
		this.backend = await this.deps.request.backendOf(active);

		try {
			const available = new Set(await this.deps.llm.listModels());
			this.availableModels = available;
			// Erst jetzt steht fest, welches Modell ein Task wirklich anspricht: der Wunsch
			// eines Agenten gilt nur, wenn DIESE Leitung ihn führt — sonst das Modell der Zeile.
			for (const model of this.effectiveModels()) {
				if (model === '') {
					return { kind: 'model_missing', message: 'Für diesen Endpunkt ist kein Modell gewählt' };
				}
				if (!available.has(model)) return { kind: 'model_missing', message: `Modell nicht geladen: ${model}` };
				const info = await this.deps.llm.modelInfo(model);
				this.modelCtx.set(model, info?.contextLength ?? null);
				if (isAlwaysOnThinker(model)) this.state.alwaysOnThinker = true;
			}
		} catch (e) {
			// Defense in depth: ein unerwarteter Netzwerk-Throw hier darf niemals uncaught
			// aus executeRun() entkommen (verletzt "ein fehlgeschlagener Lauf ist immer
			// sicher/geloggt") — auf denselben Refusal-Pfad wie ein erkannt-unerreichbarer
			// Endpoint abbilden.
			return { kind: 'endpoint_unreachable', message: `Endpoint-Abfrage fehlgeschlagen: ${errMsg(e)}` };
		}
		this.state.contextLength = this.modelCtx.get(this.activeEndpoint?.model ?? '') ?? null;
		return null;
	}

	private async acquireLock(): Promise<Refusal | null> {
		const path = this.lockPath();
		const locked = await this.deps.vault.exists(path);
		const busy: Refusal = { kind: 'io', message: 'Ein anderer Lauf ist aktiv (Run-Lock)' };
		if (locked && this.isLockHeld(await this.deps.vault.read(path).catch(() => ''))) return busy;
		// Die endgültige Lauf-Id steht fest, bevor die Sperrdatei sie trägt (die Wiederherstellung nach einem Absturz liest
		// `runs/<runId>/state.json` aus ihr) und bevor Snapshot oder Ereignisse sie lesen. Die Sperre schützt die Wahl vor
		// einem Wettlauf; den Lauf-Ordner legt erst `openRun` an.
		this.state.runId = await this.freeRunId(this.state.runId);
		this.runIdFinal = true;
		this.lockRunId = this.state.runId;
		if (locked) {
			// Noch einmal beim Schreiben geprüft: zwischen der Prüfung oben und hier kann ein anderer Lauf die Sperre genommen haben.
			let taken = false;
			await this.deps.vault.process(path, (current) => {
				taken = this.isLockHeld(current);
				return taken ? current : this.lockContent();
			});
			if (taken) { this.lockRunId = null; return busy; }
		} else {
			// `vault.create` legt keinen Ordner an: in einem Vault, in dem die Crews von Hand angelegt wurden, fehlt
			// `<crewRoot>/runs/` noch (nur „Install example crews“ erzeugt ihn) — der erste Lauf endete sonst mit io.
			// `mkdir` ist idempotent und rekursiv (VaultPort).
			await this.deps.vault.mkdir(path.slice(0, path.lastIndexOf('/')));
			await this.deps.vault.create(path, this.lockContent());
		}
		return null;
	}

	/** Zählt `-2`, `-3`, … an, bis kein Lauf mit dieser Id existiert. Geprüft wird `state.json` (die erste `persist()`
	 *  schreibt sie), nicht der Ordner: ein Ordner ist im VaultPort-Fake und im Adapter nicht gleich sichtbar. */
	private async freeRunId(base: string): Promise<string> {
		let id = base;
		for (let n = 2; await this.deps.vault.exists(`${this.deps.settings.crewRoot}/runs/${id}/state.json`); n++) id = `${base}-${n}`;
		return id;
	}

	/** letzter Preflight-Schritt: Lauf im Vault sichtbar machen (run.md status running). */
	private async openRun(): Promise<Refusal | null> {
		this.state.status = 'running';
		await this.persist();
		return null;
	}

	// ── RUNNING ──────────────────────────────────────────────────────────────

	private async taskLoop(): Promise<void> {
		const tasks = this.team?.tasks ?? [];
		for (let i = 0; i < tasks.length; i++) {
			const task = tasks[i];
			if (task === undefined) continue;

			if (this.deps.clock.now() - this.state.startedAt > this.limits.wallClockMs) {
				this.abortRun(task.id, 'Watchdog: Wanduhr-Limit überschritten');
				break;
			}
			if (this.deps.abort.aborted) {
				this.abortRun(task.id, 'Lauf vom Benutzer abgebrochen');
				break;
			}

			const startedAt = this.deps.clock.now();
			this.deps.reporter.emit({ type: 'taskStarted', taskId: task.id, index: i + 1, total: tasks.length });
			const rec: TaskRecord = {
				taskId: task.id, kind: task.kind, status: 'ok', startedAt, endedAt: startedAt,
				model: null, promptHash: null, thinkTokens: 0, artifactJson: null, outcomes: [], error: null,
			};

			rec.status = await this.runTask(task, rec);
			rec.endedAt = this.deps.clock.now();
			this.state.tasks.push(rec);
			await this.persist();
			this.deps.reporter.emit({ type: 'taskFinished', taskId: task.id, status: rec.status });

			if (this.stopped || this.aborted) break;
		}
	}

	private runTask(task: TaskDef, rec: TaskRecord): Promise<TaskStatus> {
		switch (task.kind) {
			case 'collector': return this.runCollectorTask(task, rec);
			case 'llm': return this.runLlmTask(task, rec);
			case 'actions': return this.runActionsTask(task, rec);
		}
	}

	private async runCollectorTask(task: CollectorTaskDef, rec: TaskRecord): Promise<TaskStatus> {
		try {
			const input = this.deps.input?.notes ?? [];
			const artifact = await runCollector(task, { vault: this.deps.vault, meta: this.deps.meta, denylist: this.denylist, input });
			this.artifacts.set(task.id, artifact);
			rec.artifactJson = artifact.json;
			rec.collected = { count: artifact.files.length, source: collectorSource(task, input) };
			if (artifact.files.length === 0) this.emptyCollectors.set(task.id, rec.collected.source);
			return 'ok';
		} catch (e) {
			return this.failTask(task.id, rec, 'io', `Collector fehlgeschlagen: ${errMsg(e)}`);
		}
	}

	private async runLlmTask(task: LlmTaskDef, rec: TaskRecord): Promise<TaskStatus> {
		const inputs = this.inputArtifacts(task);
		if (inputs === null) return 'skipped';   // Upstream übersprungen/fehlgeschlagen → Kaskade
		// Kein Modellaufruf auf leerem Kontext: das Modell antwortet dort mit nichts, und der
		// Nutzer kann „Quelle leer" nicht von „Modell hat sich enthalten" unterscheiden.
		const emptySource = emptyInputSource(task.inputs, this.emptyCollectors);
		if (emptySource !== null) {
			rec.skipReason = `Collector fand 0 passende Notizen in ${emptySource} — Task nicht gestartet`;
			return 'skipped';
		}

		const agent = this.agents.get(task.agent);
		if (agent === undefined) return this.failLlm(task, rec, 'crew_invalid', `Agent nicht geladen: ${task.agent}`);
		rec.model = resolveTaskModel(agent.model, this.activeEndpoint ?? { url: '' }, this.availableModels);

		const ctxLen = this.modelCtx.get(rec.model) ?? CONTEXT_FALLBACK;
		const { family, sentModel } = this.deps.request.describe(rec.model);
		const { params: wire, thinkingLevel, requestedSeed } = buildCrewParams({
			family, backend: this.backend, agent, settings: this.deps.settings.request, model: sentModel,
		});
		const check = { family, thinking: thinkingLevel, backend: this.backend };
		// Seed fürs Protokoll: der Wert, der gelten sollte (Persona vor Plugin-Überschreibung), und ob das Kit ihn auf den Draht gelegt hat.
		const wireSeed = typeof wire.seed === 'number' ? wire.seed : undefined;
		const loggedSeed = wireSeed ?? requestedSeed;
		if (loggedSeed !== undefined) { rec.seed = loggedSeed; rec.seedSent = wireSeed !== undefined; }
		// Das Profil kann das Budget für eine Denkstufe anheben: die Kontextrechnung nimmt, was gesendet wird.
		const sentMax = typeof wire.max_tokens === 'number' ? wire.max_tokens : agent.maxTokens;
		const budget = Math.max(1, ctxLen - sentMax - Math.floor(ctxLen * BUDGET_RESERVE));
		let extraTables: Record<string, SlugTableData> = {};
		if (task.output.family === 'frontmatter.set' && Object.keys(task.output.values).length > 0) {
			try {
				const resolved = await resolveValueTables(task.output.values, this.deps.meta);
				extraTables = resolved.tables;
				if (resolved.notes.length > 0) rec.valueNotes = resolved.notes;
			} catch (e) {
				return this.failLlm(task, rec, 'io', `Wertemengen nicht lesbar: ${errMsg(e)}`);
			}
		}
		let destinations: Destination[] = [];
		if (task.output.family === 'note.file') {
			try {
				const resolved = await resolveDestinations(task.output, this.deps.meta, this.team as TeamDef, this.denylist);
				destinations = resolved.destinations;
				if (resolved.notes.length > 0) rec.valueNotes = resolved.notes;
			} catch (e) {
				return this.failLlm(task, rec, 'io', `Zielordner nicht lesbar: ${errMsg(e)}`);
			}
		}
		const call: LlmCallContext = { task, rec, agent, model: rec.model, sentModel, wire, thinkingLevel, family, check, sentMax, budget, extraTables, destinations };

		if (task.perNote) return this.runPerNote(call, inputs);

		const result = await this.callModel(call, { inputs, label: task.id, notePath: null });
		if (result.promptHash !== null) rec.promptHash = result.promptHash;
		if (!result.ok) return this.failCall(task, rec, result);

		// Zusatz-Vertrag: llm-Artifact.json = { output, actions }; files/slugTables geerbt.
		const artifact: Artifact = {
			taskId: task.id, json: { output: result.value.json, actions: result.value.actions },
			files: inputs.flatMap((a) => a.files), slugTables: { ...mergeSlugTables(inputs), ...extraTables },
		};
		this.artifacts.set(task.id, artifact);
		rec.artifactJson = artifact.json;
		return 'ok';
	}

	/** Ein Modellaufruf je Notiz der Eingaben (höchstens `PER_NOTE_MAX`). Jeder Aufruf sieht Kopien der Eingabe-Artefakte, die nur
	 *  diese Notiz tragen; die Aktionen aller Notizen bilden das Artefakt des Schritts. */
	private async runPerNote(call: LlmCallContext, inputs: Artifact[]): Promise<TaskStatus> {
		const { task, rec } = call;
		const unique: string[] = [];
		for (const f of inputs.flatMap((a) => a.files)) if (!unique.includes(f.path)) unique.push(f.path);
		if (unique.length === 0) {
			rec.skipReason = 'Keine Notizen als Eingabe — Task nicht gestartet';
			return 'skipped';
		}
		const processed = unique.slice(0, PER_NOTE_MAX);
		// Der Plan rechnet zwei Aufrufe je Modellschritt (Aufruf + Reparatur); jede weitere Notiz bringt zwei dazu.
		this.limits = { ...this.limits, maxLlmCalls: this.limits.maxLlmCalls + (processed.length - 1) * 2 };

		const notes: NoteRecord[] = [];
		rec.notes = notes;
		const outputs: unknown[] = [];
		const actions: Action[] = [];
		const hashes: string[] = [];
		let lastError: { kind: ErrorKind; message: string } | null = null;
		let status: TaskStatus = 'ok';
		const skipRest = (from: number, reason: string): void => {
			for (const p of unique.slice(from)) notes.push({ path: p, status: 'skipped', reason, truncated: null });
		};

		for (let i = 0; i < processed.length; i++) {
			const path = processed[i] ?? '';
			if (this.deps.abort.aborted) {
				this.abortRun(task.id, 'Lauf vom Benutzer abgebrochen');
				rec.error = { kind: 'aborted', message: 'Lauf vom Benutzer abgebrochen' };
				skipRest(i, 'Lauf abgebrochen');
				status = 'failed';
				break;
			}
			if (this.deps.clock.now() - this.state.startedAt > this.limits.wallClockMs) {
				status = this.failTask(task.id, rec, 'timeout', `Wanduhr-Limit überschritten (Einstellung „${WALL_CLOCK_SETTING}“)`);
				skipRest(i, 'Wanduhr-Limit überschritten');
				break;
			}
			this.deps.reporter.emit({ type: 'noteStarted', taskId: task.id, index: i + 1, total: processed.length, path });

			const noteInputs = inputs.map((a) => artifactForNote(a, path));
			const cut = noteInputs.map((a) => a.truncated?.[path]).find((c) => c !== undefined) ?? null;
			const record: NoteRecord = { path, status: 'ok', reason: null, truncated: cut };
			notes.push(record);

			let failure: CallFailure | null = null;
			if (cut !== null && cut.shown === 0) {
				failure = { ok: false, kind: 'context_overflow', message: `Notiz nicht gelesen: die Gesamtgrenze der Collector-Eingabe (${TOTAL_CAP_CHARS} Zeichen) war schon erreicht`, aborted: false, promptHash: null };
			} else {
				const result = await this.callModel(call, { inputs: noteInputs, label: `${task.id}-n${i + 1}`, notePath: path });
				if (result.promptHash !== null) hashes.push(result.promptHash);
				if (result.ok) {
					outputs.push(result.value.json);
					actions.push(...result.value.actions);
				} else {
					failure = result;
				}
			}
			if (failure === null) continue;

			if (failure.aborted) {
				this.abortRun(task.id, failure.message);
				rec.error = { kind: 'aborted', message: failure.message };
				record.status = 'failed';
				record.reason = failure.message;
				skipRest(i + 1, 'Lauf abgebrochen');
				status = 'failed';
				break;
			}
			record.status = 'failed';
			record.reason = failure.message;
			lastError = { kind: failure.kind, message: failure.message };
			if (task.onError === 'abort') {
				status = this.failLlm(task, rec, failure.kind, failure.message);
				skipRest(i + 1, 'Schritt abgebrochen (on_error: abort)');
				break;
			}
		}
		if (status === 'ok') skipRest(processed.length, `Obergrenze von ${PER_NOTE_MAX} Notizen je Schritt`);
		if (hashes.length > 0) rec.promptHash = fnv1a(hashes.join('\n'));
		if (status !== 'ok') return status;

		if (!notes.some((n) => n.status === 'ok')) {
			// Alle Notizen sind mit on_error: skip gescheitert: nichts zu schreiben, der Schritt zählt als übersprungen (Lauf partial).
			rec.error = lastError;
			return 'skipped';
		}
		const files: CollectedFile[] = [];
		for (const f of inputs.flatMap((a) => a.files)) if (!files.some((g) => g.path === f.path)) files.push(f);
		const artifact: Artifact = { taskId: task.id, json: { output: outputs, actions }, files, slugTables: { ...mergeSlugTables(inputs), ...call.extraTables } };
		this.artifacts.set(task.id, artifact);
		rec.artifactJson = artifact.json;
		return 'ok';
	}

	/** Wandelt einen gescheiterten Aufruf eines Einzelschritts in den Task-Status (Abbruch durch den Nutzer oder `failLlm`). */
	private failCall(task: LlmTaskDef, rec: TaskRecord, f: CallFailure): TaskStatus {
		if (f.aborted) {
			this.abortRun(task.id, f.message);
			rec.error = { kind: 'aborted', message: f.message };
			return 'failed';
		}
		return this.failLlm(task, rec, f.kind, f.message);
	}

	/** Ein Modellaufruf samt Prüfung und höchstens einer Reparatur-Runde für die Eingaben `call.inputs`: der Teil von `runLlmTask`
	 *  ab „Primärer Call“ bis zum geprüften Ergebnis. Wirft nur `RedactionFailed` (fail-closed, beendet den Lauf); jeder andere Fehler kommt als `CallFailure` zurück. */
	private async callModel(ctx: LlmCallContext, call: NoteCall): Promise<CallResult> {
		const { task, rec, agent } = ctx;
		// Je Aufruf, nicht je Schritt: Zeitpunkt und Notiz gehören zum einzelnen Aufruf (`{{today}}`, Quell-Link bei `per_note`).
		const nowMs = this.deps.clock.now();
		const schema = buildSchema(task.output, { nowMs, notePath: call.notePath, destinations: ctx.destinations });
		// `{{today}}` gilt auch in der Anweisung (das Modell kennt das Datum nicht); eingesetzt wird nur dort, nicht im gesammelten Material.
		const dated: LlmTaskDef = { ...task, instruction: expandTarget(task.instruction, nowMs) };
		const sources = call.inputs.flatMap((a) => a.files);
		const slugTables = { ...mergeSlugTables(call.inputs), ...ctx.extraTables };
		const target = this.resolveTarget(task, call.notePath);
		const params: LlmParams = {
			model: ctx.model, sentModel: ctx.sentModel, params: ctx.wire, thinkingLevel: ctx.thinkingLevel,
			thinkChannel: ctx.family === 'gemma4', restoreContent: schema.outputFormat === 'json' ? 'json' : 'text',
		};
		const check = ctx.check;
		const perNote = call.notePath !== null;
		const logCtx: CallLogContext | null = this.deps.callLog === undefined ? null
			: { kontext: call.notePath !== null ? `${call.label}: ${call.notePath}` : call.label, versuch: { n: 0 } };
		let promptHash: string | null = null;
		const fail = (kind: ErrorKind, message: string): CallFailure => ({ ok: false, kind, message, aborted: false, promptHash });
		const abortedFailure = (): CallFailure => ({ ok: false, kind: 'aborted', message: 'Stream abgebrochen', aborted: true, promptHash });

		// Primärer Call mit genau einem reaktiven Overflow-Retry (Material halbieren).
		let result: LlmStreamResult;
		let usedMessages: LlmMessage[] = [];   // der Ausgangs-Prompt, der durchging (nach einem Overflow die verkleinerte Fassung)
		let overflowRetried = false;
		for (;;) {
			const b = overflowRetried ? Math.max(1, Math.floor(ctx.budget / 2)) : ctx.budget;
			try {
				const prompt = buildPrompt(agent, dated, call.inputs, schema, b, ctx.extraTables);
				promptHash = prompt.promptHash;
				// Eine einzelne Notiz, die nur gekürzt in den Prompt passt, wird nicht bearbeitet: das Modell sähe eine leere Notiz und
				// meldete „nichts zu tun“, das Protokoll sagte `ok`.
				if (perNote && prompt.truncated) {
					return fail('context_overflow', `Notiz passt allein nicht ins Kontextbudget (${b} Tokens): ${call.notePath ?? ''}`);
				}
				usedMessages = prompt.messages;
				result = await this.stream(prompt.messages, params, task.id, check, logCtx);
			} catch (e) {
				if (e instanceof RedactionFailed) throw e;   // fail-closed: der Lauf endet in `run()`, kein Task-Fehler
				if (e instanceof LlmCallError && e.kind === 'overflow' && !overflowRetried) {
					overflowRetried = true;
					continue;
				}
				return fail(llmErrorKind(e), errMsg(e));
			}
			break;
		}
		rec.thinkTokens += result.thinkTokens;
		if (params.thinkingLevel === 'off' && result.reasoned) this.state.alwaysOnThinker = true;
		if (result.finishReason === 'aborted') return abortedFailure();

		// Prüfen, bei Bedarf EINE Reparatur-Runde (Kit `askUntilValid`, maxRetries 1): der Reparatur-Call trägt die History — den
		// Ausgangs-Prompt, der tatsächlich durchging (nach einem Overflow die verkleinerte Fassung), die schlechte Antwort und den Grund.
		// Die erste Antwort liegt schon vor (Overflow-Schleife oben), deshalb gibt der erste `ask` sie zurück. Die Reparatur entfällt,
		// sobald das Call-Limit erreicht ist (`stream` würfe dann; die Meldung bleibt invalid_output).
		let lastErrors: string[] = [];
		const rawByAsk: string[] = [];
		let pending: AskReply | null = { content: result.content, truncated: isTruncated(result.finishReason) };
		let asks = 0;
		// Ob die gerade geprüfte Antwort am Token-Limit endete: bei den Markdown-Familien (outputFormat text) ist sie dann ungültig.
		let lastTruncated = false;
		const ask = async (messages: TextMessage[]): Promise<AskReply> => {
			asks += 1;
			if (pending !== null) { const first = pending; pending = null; lastTruncated = first.truncated === true; return first; }
			// Eine zweite Frage heißt: die erste Antwort war ungültig. Ihren Rohtext vor dem Call sichern (Absturz mitten in der Reparatur).
			await this.writeArtifact(call.label, asks - 1, rawByAsk[asks - 2] ?? '');
			const repair = await this.stream(messages, params, task.id, check, logCtx);
			rec.thinkTokens += repair.thinkTokens;
			if (params.thinkingLevel === 'off' && repair.reasoned) this.state.alwaysOnThinker = true;
			if (repair.finishReason === 'aborted') throw new StreamAborted();
			lastTruncated = isTruncated(repair.finishReason);
			return { content: repair.content, truncated: lastTruncated };
		};
		const validate = (content: string): Verdict<ValidatedOutput> => {
			rawByAsk.push(content);
			// Markdown-Familien (section.write, text.append): ein abgeschnittener Text sieht wie ein ganzer aus, kein Parser fängt ihn.
			// Darum gilt dort finish_reason length als ungültig; mit stopOnTruncated endet die Aufgabe als output_truncated, ohne
			// Reparatur und ohne Schreibvorgang (Angleichung an die JSON-Familien, CORE-DATA-01; Welle 38).
			if (schema.outputFormat === 'text' && lastTruncated) {
				lastErrors = ['markdown: am Token-Limit abgeschnitten'];
				return { ok: false, problem: '- markdown: am Token-Limit abgeschnitten' };
			}
			const v = validateOutput(content, schema, sources, slugTables, target);
			if (v.ok) return { ok: true, value: v };
			lastErrors = v.errors;
			return { ok: false, problem: v.errors.map((e) => `- ${e}`).join('\n') };
		};
		let outcome: AskUntilValidResult<ValidatedOutput>;
		try {
			outcome = await askUntilValid(ask, validate, {
				messages: usedMessages,
				instruction: REPAIR_INSTRUCTION,
				maxRetries: this.state.llmCalls < this.limits.maxLlmCalls ? 1 : 0,
				// Am Token-Limit abgeschnitten UND ungültig: die Reparatur träfe dieselbe Grenze und wäre ein verbrannter Call.
				// Die Ursache ist ein Budget, nicht das Modell (Fehlerart output_truncated).
				stopOnTruncated: true,
			});
		} catch (e) {
			if (e instanceof RedactionFailed) throw e;   // fail-closed (writeArtifact in der Reparatur-Runde): der Lauf endet in `run()`
			if (e instanceof StreamAborted) return abortedFailure();
			return fail(llmErrorKind(e), errMsg(e));
		}
		if (!outcome.ok) {
			// Der Rohtext der letzten (ungültigen) Antwort bleibt lesbar, nie als Schreibvorgang registriert.
			await this.writeArtifact(call.label, outcome.attempts, outcome.raw);
			if (outcome.truncated) return fail('output_truncated', truncatedMsg(ctx.sentMax));
			return fail('invalid_output', lastErrors.join('; '));
		}
		return { ok: true, value: outcome.value, promptHash };
	}

	private async runActionsTask(task: ActionsTaskDef, rec: TaskRecord): Promise<TaskStatus> {
		const inputs = this.inputArtifacts(task);
		if (inputs === null) return 'skipped';   // Upstream übersprungen/fehlgeschlagen → Kaskade

		const actions = inputs.flatMap(artifactActions);
		const ctx: ExecutorContext = {
			team: this.team as TeamDef, task, limits: this.limits,
			writtenPaths: new Set(this.uniqueWrites()),
			...(this.deps.safeName !== undefined ? { safeName: this.deps.safeName } : {}),
			sources: inputs.flatMap((a) => a.files),
			slugTables: mergeSlugTables(inputs),
			denylist: this.denylist,
			ownHashes: this.ownHashes,
			// Copy-on-Write: Pre-Image sichern, BEVOR der Executor schreibt (first-write-wins
			// macht der Store). Ein Throw hier → Aktion failed, nie Write ohne Sicherheitsnetz.
			preWrite: async (path) => {
				await this.noticeForeign(path);
				await this.deps.snapshot.capture(this.state.runId, this.state.teamId, this.state.startedAt, path);
			},
			postWrite: (path, text) => this.keepRunText(path, text),
			// Verschiebung: den Zug write-ahead erfassen, BEVOR rename läuft (Throw → Aktion failed, Notiz bleibt). Ein früher gesicherter
			// Vorab-Inhalt der Quelle wandert mit auf den neuen Pfad; finalize trägt den Hash am neuen Pfad aus dem Schreibregister nach.
			preMove: async (from, to) => {
				// Obsidian zieht beim Zug Verweise in anderen Notizen nach: vorher bei allen geschriebenen prüfen, damit `postMove` nur den eigenen Zug als Laufstand übernimmt.
				for (const path of this.runTexts.keys()) await this.noticeForeign(path);
				await this.deps.snapshot.captureMove(this.state.runId, this.state.teamId, this.state.startedAt, from, to);
			},
			postMove: (from, to) => this.keepAfterMove(from, to),
		};
		const { outcomes, writes, moves, taskFailed } = await executeActions(actions, ctx, this.deps.vault);
		rec.outcomes = outcomes;
		rec.artifactJson = { actions };
		for (const outcome of outcomes) this.deps.reporter.emit({ type: 'actionApplied', outcome });
		for (const w of writes) if (!this.state.writeRegister.includes(w)) this.state.writeRegister.push(w);
		// Eine verschobene Notiz steht danach unter dem neuen Pfad im Register (sie ist ein Schreibvorgang, nicht zwei); der alte Pfad existiert nicht mehr.
		for (const m of moves) {
			const at = this.state.writeRegister.indexOf(m.from);
			if (at !== -1) this.state.writeRegister[at] = m.to;
			if (!this.state.writeRegister.includes(m.to)) this.state.writeRegister.push(m.to);
		}

		if (taskFailed) {
			const kind = actionsErrorKind(outcomes);
			return this.failTask(task.id, rec, kind, `Aktions-Task fehlgeschlagen (${kind})`);
		}
		return 'ok';
	}

	/** Liegt unter `path` nicht mehr, was der Lauf dort hinterlassen hat (oder ist es nicht lesbar), war jemand anderes dran. */
	private async noticeForeign(path: string): Promise<void> {
		const own = this.runTexts.get(path);
		if (own === undefined || this.foreign.has(path)) return;
		let now: string | null = null;
		try { now = await this.deps.vault.read(path); } catch { /* weg oder nicht lesbar */ }
		if (now !== own) this.foreign.add(path);
	}

	/** Hält fest, was der Lauf eben geschrieben hat. `ownHashes` ist der eigene Schreibstand: ein späterer Schritt darf auf die Notiz schreiben, ohne daran als stale zu scheitern. */
	private async keepRunText(path: string, written: string | null): Promise<void> {
		let text = written;
		if (text === null) try { text = await this.deps.vault.read(path); } catch { /* seither entfernt */ }
		if (text === null) {
			// Unbekannt: nichts behaupten. Beim Rückgängig gilt dann der Vorabstand, jede Abweichung davon als Änderung.
			this.ownHashes.delete(path);
			if (!this.foreign.has(path)) this.runTexts.delete(path);
			this.foreign.add(path);
			return;
		}
		this.ownHashes.set(path, fnv1a(text));
		if (!this.foreign.has(path)) this.runTexts.set(path, text);
	}

	private async keepAfterMove(from: string, to: string): Promise<void> {
		const own = this.runTexts.get(from);
		const wasForeign = this.foreign.delete(from);
		this.runTexts.delete(from);
		this.ownHashes.delete(from);
		if (wasForeign) {
			this.foreign.add(to);
			if (own !== undefined) this.runTexts.set(to, own);
		} else {
			this.foreign.delete(to);
			await this.keepRunText(to, null);
		}
		// Verweise, die der Zug in schon geschriebenen Notizen nachgezogen hat, gehören zum Stand des Laufs. Nur eine Abweichung, die ausschließlich Verweise auf die verschobene
		// betrifft, hat der Zug gemacht; jede andere ist fremd (beim Rückgängig: geändert ohne Haken).
		for (const [path, before] of [...this.runTexts]) {
			if (path === to || this.foreign.has(path)) continue;
			let now: string | null = null;
			try { now = await this.deps.vault.read(path); } catch { /* weg oder nicht lesbar */ }
			if (now !== null && isLinkRetarget(before, now, from, to)) await this.keepRunText(path, now);
			else if (now !== before) this.foreign.add(path);
		}
	}

	// ── COMMITTING ─────────────────────────────────────────────────────────────

	private async finalize(): Promise<void> {
		await this.releaseLock();                 // Lock liegt außerhalb runDir
		await this.packCallLog();                  // vor dem letzten persist(): die Zeile in run.md steht nur nach gelungenem Packen
		this.state.status = this.finalStatus();
		this.state.endedAt = this.deps.clock.now();
		await this.persist();                      // run.md/state.json mit finalem Status (undoable steht drin)

		try {
			await this.sealSnapshot();
		} catch (e) {
			// Snapshot-Finalize ist nachgelagert; Wirkung ist im Vault. Protokollieren, nicht crashen.
			if (this.state.errorKind === null) { this.state.errorKind = 'io'; }
			this.state.tasks.push(protocolFailure(this.deps.clock.now(), 'io', `Snapshot-Finalize fehlgeschlagen: ${errMsg(e)}`));
			await this.persist();
		}
	}

	/** Was der Lauf je geschriebenem Pfad hinterlassen hat (`runTexts`), für die Erkennung späterer Änderungen beim Rückgängig. Ein Pfad ohne festgehaltenen Stand bleibt ungenannt (gilt als
	 *  unverändert gegenüber dem Vorabstand, eine Abweichung also als Änderung). */
	private async sealSnapshot(): Promise<void> {
		const written = this.uniqueWrites();
		if (written.length === 0 || this.sealed) return;
		const left = new Map<string, string | null>();
		for (const p of written) {
			const text = this.runTexts.get(p);
			if (text !== undefined) left.set(p, text);
		}
		await this.deps.snapshot.finalize(this.state.runId, left, this.deps.settings.undoHistoryDepth, this.deps.clock.now());
		this.sealed = true;
	}

	// ── Terminierung ────────────────────────────────────────────────────────

	private async finishRefused(refusal: Refusal): Promise<RunResult> {
		// Eine Verweigerung vor `acquireLock` trägt noch die Vorab-Id; ohne eigene Wahl überschriebe `persist()` den fertigen
		// Lauf derselben Crew aus derselben Sekunde.
		if (!this.runIdFinal) {
			try { this.state.runId = await this.freeRunId(this.state.runId); } catch { /* best effort: Verweigerung bleibt sichtbar */ }
			this.runIdFinal = true;
		}
		this.state.status = 'refused';
		this.state.errorKind = refusal.kind;
		this.state.endedAt = this.deps.clock.now();
		this.state.tasks.push(protocolFailure(this.state.endedAt, refusal.kind, refusal.message));
		try { await this.persist(); } catch { /* best effort: Refusal-Grund steht in errorKind */ }
		const result = this.result();
		this.announce(result);
		return result;
	}

	/** Ein Wurf, den keine Phase selbst behandelt (Vault, Reporter): die eigene Sperre wird frei, der Lauf endet als `failed`/`io`, und
	 *  protokolliert wird nur über `persist()`, also geschwärzt. */
	private async finishCrashed(e: unknown): Promise<RunResult> {
		await this.releaseLock();
		this.state.status = 'failed';
		this.state.errorKind = 'io';
		this.state.endedAt = this.deps.clock.now();
		this.state.tasks.push(protocolFailure(this.state.endedAt, 'io', `Lauf abgebrochen: ${errMsg(e)}`));
		// Ohne Post-Hashes rollte das Rückgängig die geschriebenen Notizen ohne Konfliktwarnung zurück.
		try { await this.sealSnapshot(); } catch { /* best effort */ }
		await this.packCallLog();
		if (!this.runIdFinal) {
			try { this.state.runId = await this.freeRunId(this.state.runId); this.runIdFinal = true; } catch { /* best effort */ }
		}
		try {
			// Ohne eigene Lauf-Id überschriebe `persist()` womöglich einen fertigen Lauf.
			if (this.runIdFinal) await this.persist();
		} catch (again) {
			if (again instanceof RedactionFailed) return this.finishUnredactable(again);
		}
		const result = this.result();
		if (!this.runIdFinal) delete result.inputOutsideScope;   // nie geschwärzt: kein Pfad daraus verlässt den Lauf
		this.announce(result);
		return result;
	}

	/** Der Lauf-Zustand ließ sich nicht schwärzen. run.md und state.json bleiben, wie sie waren
	 *  (nie ungeschwärzt geschrieben); der Lauf endet als `failed` mit `io`. Kein persist(). */
	private async finishUnredactable(e: RedactionFailed): Promise<RunResult> {
		this.state.status = 'failed';
		this.state.errorKind = 'io';
		this.state.endedAt = this.deps.clock.now();
		// Der Lauf-Stand trägt keinen Text aus dem Zustand, nur Hashes: ohne Abschluss rollte das Rückgängig spätere Änderungen ohne Konfliktwarnung zurück.
		try { await this.sealSnapshot(); } catch { /* best effort */ }
		await this.releaseLock();
		console.error(`vault-crews: ${e.message}`);
		const result = this.result();
		delete result.inputOutsideScope;   // der Zustand ist ungeschwärzt: kein Pfad daraus verlässt den Lauf
		this.announce(result);
		return result;
	}

	/** Meldet das Ende. Wirft der Reporter hier, steht das Ergebnis trotzdem: der Lauf ist zu Ende und wird kein zweites Mal gemeldet. */
	private announce(result: RunResult): void {
		try {
			this.deps.reporter.emit({ type: 'runFinished', result });
		} catch (e) {
			console.error('vault-crews: Reporter warf beim Lauf-Ende', e);
		}
	}

	private finalStatus(): RunStatus {
		if (this.aborted) return 'aborted';
		if (this.stopped) return 'failed';
		const degraded = this.state.tasks.some(
			(t) => t.status === 'skipped' || t.outcomes.some((o) => o.result !== 'applied') || (t.notes?.some((n) => n.status !== 'ok') ?? false),
		);
		return degraded ? 'partial' : 'ok';
	}

	/** Die einzige übergebene Notiz, wenn sie außerhalb des `write_scope` liegt und ein Schreibversuch auf sie abgelehnt wurde; sonst null.
	 *  Gelesen aus dem Zustand (nach `persist()` geschwärzt), damit nichts Ungeschwärztes in Notice oder data.json gerät. */
	private inputOutsideScope(): string | null {
		const notes = this.state.input?.notes ?? [];
		const only = notes.length === 1 ? notes[0] : undefined;
		const scope = this.team?.writeScope;
		if (only === undefined || scope === undefined || scope.some((g) => globMatch(g, only))) return null;
		const same = (p: string): boolean => {
			try { return normalizeVaultPath(p) === only; } catch { return false; }
		};
		return this.state.tasks.some((r) => r.outcomes.some((o) => o.result === 'rejected' && same(o.action.path))) ? only : null;
	}

	private result(): RunResult {
		const status = this.state.status === 'running' ? 'failed' : this.state.status;
		const outside = this.inputOutsideScope();
		return {
			...(outside !== null ? { inputOutsideScope: outside } : {}),
			runId: this.state.runId,
			status,
			undoable: this.uniqueWrites().length > 0,
			writes: this.uniqueWrites().length,
			durationS: this.state.endedAt === null ? 0 : Math.round((this.state.endedAt - this.state.startedAt) / 1000),
			errorTask: this.state.errorTask,
			errorKind: this.state.errorKind,
			alwaysOnThinker: this.state.alwaysOnThinker,
			emptyCollector: this.state.tasks.find((r) => r.collected?.count === 0)?.collected?.source ?? null,
			models: this.state.tasks.flatMap((r) => (r.kind === 'llm' && r.model !== null && r.model !== '' ? [{ taskId: r.taskId, model: r.model }] : [])),
		};
	}

	// ── Helfer ───────────────────────────────────────────────────────────────

	private effectiveModels(): Set<string> {
		const out = new Set<string>();
		for (const task of this.team?.tasks ?? []) {
			if (task.kind !== 'llm') continue;
			out.add(resolveTaskModel(
				this.agents.get(task.agent)?.model ?? null,
				this.activeEndpoint ?? { url: '' },
				this.availableModels,
			));
		}
		if (out.size === 0) out.add(this.activeEndpoint?.model?.trim() ?? '');
		return out;
	}

	/** Ziel des llm-Tasks = target des (eindeutigen) späteren actions-Tasks, der ihn konsumiert,
	 *  expandiert via ClockPort; sonst null (Integrationsentscheidung des Controllers). */
	private resolveTarget(llmTask: LlmTaskDef, notePath: string | null): string | null {
		const consumer = (this.team?.tasks ?? []).find(
			(t): t is ActionsTaskDef => t.kind === 'actions' && t.inputs.includes(llmTask.id),
		);
		if (consumer === undefined || consumer.target === null) return null;
		// `{{input}}` ist der Pfad der Notiz dieses Aufrufs. Ohne Notiz (kein per_note) gibt es keinen Pfad: kein Ziel statt eines Pfads
		// namens `{{input}}`, der Schritt scheitert dann an der Prüfung „ohne target“. Der Parser verhindert das schon.
		if (notePath === null && consumer.target.includes('{{input}}')) return null;
		return expandTarget(consumer.target, this.deps.clock.now(), notePath);
	}

	private inputArtifacts(task: LlmTaskDef | ActionsTaskDef): Artifact[] | null {
		const out: Artifact[] = [];
		for (const id of task.inputs) {
			const a = this.artifacts.get(id);
			if (a === undefined) return null;   // Upstream übersprungen/fehlgeschlagen → Kaskade
			out.push(a);
		}
		return out;
	}

	private async stream(
		messages: LlmMessage[], params: LlmParams, taskId: string,
		check: { family: FamilyId | null; thinking: ThinkingLevel; backend: BackendId },
		log: CallLogContext | null = null,
	): Promise<LlmStreamResult> {
		if (this.state.llmCalls >= this.limits.maxLlmCalls) {
			throw new LlmCallError(`LLM-Call-Limit erreicht (${this.limits.maxLlmCalls})`, 'http');
		}
		this.state.llmCalls += 1;
		this.deps.request.recordRequest(params.params);
		let result: LlmStreamResult;
		try {
			result = await this.deps.llm.stream(
				messages, params,
				(text, isThink) => this.deps.reporter.emit({ type: 'token', taskId, isThink, text }),
				this.deps.abort,
				() => this.deps.reporter.emit({ type: 'contentReset', taskId }),
			);
		} catch (e) {
			// Auch der gescheiterte Aufruf gehört in den Mitschnitt (Status aus der Fehlerart). `RedactionFailed` von dort ersetzt den Fehler: fail-closed geht vor.
			await this.logCall(log, { result: null, error: callErrorOf(e) });
			if (e instanceof LlmCallError && e.http !== undefined) {
				this.deps.request.report(checkResponse(check, { status: e.http.status, errorText: e.http.detail, content: '', reasoning: '' }));
			}
			throw e;
		}
		await this.logCall(log, {
			result: {
				content: result.content, reasoning: result.facts?.reasoning ?? '', aborted: result.finishReason === 'aborted',
				finishReason: result.facts?.finishReason ?? (result.finishReason === 'aborted' ? null : result.finishReason),
			},
			error: null,
		});
		// Abweichungen zwischen Profil und Antwort gehören in die Sitzung — kein stiller Wiederholversuch.
		if (result.facts) this.deps.request.report(checkResponse(check, result.facts));
		return result;
	}

	// ── Mitschnitt je Modellaufruf (calls.jsonl.gz) ─────────────────────────────

	/** Schreibt die Austausche, die der Transport seit dem letzten Aufruf gemeldet hat, als Zeilen nach `calls.jsonl` (nach jedem Aufruf auf die Platte, `append`).
	 *  Jede Zeile wird zuerst geschwärzt (fail-closed: `RedactionFailed`, nichts wird geschrieben); ein Schreibfehler stoppt den Lauf nicht, sondern den Mitschnitt. */
	private async logCall(log: CallLogContext | null, outcome: CallOutcome): Promise<void> {
		const recorder = this.deps.callLog;
		if (recorder === undefined || log === null) return;
		const exchanges = recorder.take();
		if (exchanges.length === 0) return;
		const entries = buildCallEntries(exchanges, outcome, {
			lauf: this.state.runId, kontext: log.kontext, firstNr: this.callNr + 1, firstVersuch: log.versuch.n + 1,
		});
		log.versuch.n += entries.length;
		const keys = this.deps.settings.endpoints.map((e) => e.apiKey);
		for (const entry of entries) {
			let line: string;
			try {
				line = serializeCallEntry(redactCallEntry(entry, keys));
			} catch (e) {
				throw new RedactionFailed(errMsg(e));
			}
			this.callNr += 1;
			this.callLines.push(line);
			if (this.callLogError !== null) continue;
			try {
				await this.deps.vault.append(this.ownRunPath(CALL_LOG_JSONL), line);
			} catch (e) {
				this.callLogError = errMsg(e);
			}
		}
	}

	/** Packt den Mitschnitt in `calls.jsonl.gz` und entfernt die lesbare `.jsonl`; läuft in jedem Ausgang, der noch schreiben darf, VOR dem letzten `persist()`,
	 *  damit die Zeile in `run.md` nur nach gelungenem Packen steht. Gepackt wird aus dem Speicher (alle Zeilen, auch wenn ein `append` scheiterte). */
	private async packCallLog(): Promise<void> {
		if (this.deps.callLog === undefined || this.callLines.length === 0) return;
		try {
			const gz = this.ownRunPath(CALL_LOG_GZ);
			await this.deps.vault.writeBinary(gz, await gzipText(this.callLines.join('')));
			const jsonl = this.ownRunPath(CALL_LOG_JSONL);
			if (await this.deps.vault.exists(jsonl)) await this.deps.vault.remove(jsonl);
			this.state.callLog = { file: CALL_LOG_GZ, calls: this.callNr };
		} catch (e) {
			this.state.callLog = { failed: errMsg(e) };
		}
	}

	/** Pfad einer Datei im Lauf-Ordner dieses Laufs; wirft für alles andere. Die Wächterbedingung für `writeBinary`/`remove` des Mitschnitts: ein Fehler bei der Namensbildung
	 *  darf nie eine Datei außerhalb des eigenen Lauf-Ordners treffen. */
	private ownRunPath(name: string): string {
		const path = `${this.runDir()}/${name}`;
		if (!checkRelPath(path).ok || !isInFolder(path, this.runDir())) throw new Error(`vault-crews: Pfad liegt nicht im Lauf-Ordner: ${path}`);
		return path;
	}

	private failLlm(task: LlmTaskDef, rec: TaskRecord, kind: ErrorKind, message: string): TaskStatus {
		rec.error = { kind, message };
		if (task.onError === 'skip') return 'skipped';
		this.state.errorTask = task.id;
		this.state.errorKind = kind;
		this.stopped = true;
		return 'failed';
	}

	private failTask(taskId: string, rec: TaskRecord, kind: ErrorKind, message: string): TaskStatus {
		rec.error = { kind, message };
		this.state.errorTask = taskId;
		this.state.errorKind = kind;
		this.stopped = true;
		return 'failed';
	}

	private abortRun(taskId: string, _message: string): void {
		this.aborted = true;
		this.state.errorTask = taskId;
		this.state.errorKind = 'aborted';
	}

	private uniqueWrites(): string[] {
		return [...new Set(this.state.writeRegister)];
	}

	private runDir(): string { return `${this.deps.settings.crewRoot}/runs/${this.state.runId}`; }
	// Non-dotfile: Obsidian's TFile-Index (getAbstractFileByPath, siehe ObsidianVaultPort)
	// indiziert keine Dotfiles → vault.read/modify würden auf `.lock` zur Laufzeit werfen.
	// create/exists/mkdir laufen über vault.adapter und funktionieren mit Dotfiles, aber
	// releaseLock() (modify) braucht denselben Pfad wie acquireLock() — also non-dotfile.
	private lockPath(): string { return `${this.deps.settings.crewRoot}/runs/run-lock.json`; }
	private lockContent(): string { return JSON.stringify({ active: true, runId: this.state.runId, startedAt: this.state.startedAt }); }

	private isLockHeld(content: string): boolean {
		try {
			const parsed: unknown = JSON.parse(content);
			if (!isPlainObject(parsed) || parsed.active === false || typeof parsed.startedAt !== 'number') return false;
			return this.deps.clock.now() - parsed.startedAt <= this.limits.wallClockMs;
		} catch {
			return false;   // korrupt → verwaist, übernehmen
		}
	}

	/** Gibt nur die Sperre frei, die DIESER Lauf genommen hat: trägt die Datei eine andere Lauf-Id (nach Ablauf übernommen), bleibt sie. */
	private async releaseLock(): Promise<void> {
		if (this.lockRunId === null) return;
		const path = this.lockPath();
		try {
			if (!(await this.deps.vault.exists(path))) return;
			const own = this.lockRunId;
			await this.deps.vault.process(path, (current) => {
				const lock: unknown = JSON.parse(current);
				return isPlainObject(lock) && lock.runId === own ? JSON.stringify({ active: false }) : current;
			});
		} catch { /* best effort */ }
	}

	private async persist(): Promise<void> {
		const dir = this.runDir();
		try { await this.deps.vault.mkdir(dir); } catch { /* existiert bereits */ }
		// EINE Stelle, an der alles vorbeikommt, was den Lauf verlässt: Log, state.json und
		// der zurückgegebene RunResult stammen aus diesem Objekt. Fehlerkörper sind der
		// wahrscheinliche Weg, auf dem ein Schlüssel in den (gesyncten) Vault gerät —
		// manche Gateways spiegeln den Authorization-Header in ihrer 401-Antwort.
		let redacted: RunState;
		try {
			redacted = redactKeysInValue(this.state, this.deps.settings.endpoints.map((e) => e.apiKey));
		} catch (e) {
			throw new RedactionFailed(errMsg(e));
		}
		Object.assign(this.state, redacted);
		await this.writeFile(`${dir}/run.md`, buildRunMd(this.state));
		await this.writeFile(`${dir}/state.json`, buildStateJson(this.state));
	}

	private async writeFile(path: string, content: string): Promise<void> {
		if (await this.deps.vault.exists(path)) await this.deps.vault.modify(path, content);
		else await this.deps.vault.create(path, content);
	}

	/** Rohen LLM-Output bei Validierungs-/Repair-Fehlschlag ablegen (Spec §2.4, §3.4 Schritt 4,
	 *  §9: „fehlerfall-artifacts"). Fixture-Korpus, kein Vault-Write des Modells: NICHT im
	 *  writeRegister, zählt nicht gegen max_writes — der runDir-Verzeichnis-Pathspec
	 *  (git-plan.ts) staged artifacts/ trotzdem automatisch für den Commit. */
	private async writeArtifact(taskId: string, attempt: number, content: string): Promise<void> {
		// Die Rohantwort stammt aus dem Netzweg (ein Gateway kann den Schlüssel spiegeln): dieselbe Schwärzung wie in `persist()`,
		// dieselbe Schlüsselliste, fail-closed. Lässt sie sich nicht schwärzen, wird nichts geschrieben, der Lauf endet wie dort.
		let redacted: string;
		try {
			redacted = redactKeysInValue(content, this.deps.settings.endpoints.map((e) => e.apiKey));
		} catch (e) {
			throw new RedactionFailed(errMsg(e));
		}
		const dir = `${this.runDir()}/artifacts`;
		try { await this.deps.vault.mkdir(dir); } catch { /* existiert bereits */ }
		await this.writeFile(`${dir}/${taskId}-${attempt}.txt`, redacted);
	}
}

// ── freie Helfer ─────────────────────────────────────────────────────────────

function formatRunId(nowMs: number, teamId: string): string {
	const d = new Date(nowMs);
	const p = localParts(d);
	return `${localDate(d)}-${p.hour}${p.minute}${p.second}-${teamId}`;
}

/** Kopie eines Eingabe-Artefakts, die nur die Notiz `path` trägt (`files` und, wo vorhanden, `json.files`). */
function artifactForNote(a: Artifact, path: string): Artifact {
	const files = a.files.filter((f) => f.path === path);
	const json = isPlainObject(a.json) && Array.isArray(a.json.files) ? { ...a.json, files } : a.json;
	return { ...a, files, json };
}

function mergeSlugTables(inputs: Artifact[]): Record<string, SlugTableData> {
	const out: Record<string, SlugTableData> = {};
	for (const a of inputs) for (const [key, table] of Object.entries(a.slugTables)) if (!Object.hasOwn(out, key)) out[key] = table;
	return out;
}

function artifactActions(a: Artifact): Action[] {
	const j = a.json;
	if (isPlainObject(j) && Array.isArray(j.actions)) return j.actions as Action[];
	return [];
}

function actionsErrorKind(outcomes: { result: string; reason: string | null }[]): ErrorKind {
	const reasons = outcomes.map((o) => o.reason ?? '');
	if (reasons.some((r) => r.includes('write_limit'))) return 'write_limit';
	if (reasons.some((r) => r.includes('consistency'))) return 'consistency';
	// Sind ALLE Aktionen abgelehnt oder veraltet, trägt keine den Vermerk der Schwelle (es bleibt keine, die sie umschreiben könnte). Ein
	// gescheiterter Aufgabenschritt ohne `failed` und ohne Schreiblimit ist dann immer die Konsistenz-Schwelle, kein Dateifehler.
	if (!outcomes.some((o) => o.result === 'failed') && outcomes.some((o) => o.result === 'rejected' || o.result === 'stale')) return 'consistency';
	return 'io';
}

/** Detailtext fuer `output_truncated` — nennt die Stellschraube, nicht nur den Befund. */
function truncatedMsg(maxTokens: number): string {
	return `Antwort am Token-Limit abgeschnitten (max_tokens: ${maxTokens})`;
}

/** Die Fehlerart eines gescheiterten Aufrufs für den Mitschnitt (Status der Zeile). */
function callErrorOf(e: unknown): NonNullable<CallOutcome['error']> {
	return { kind: e instanceof LlmCallError ? e.kind : 'other', message: errMsg(e) };
}

function llmErrorKind(e: unknown): ErrorKind {
	if (e instanceof LlmCallError) {
		switch (e.kind) {
			case 'overflow': return 'context_overflow';
			case 'timeout': return 'timeout';
			case 'stalled': return 'stalled';
			case 'http': return 'endpoint_error';
		}
	}
	return 'io';
}

/** Synthetischer Protokoll-Eintrag für Preflight-Verweigerungen / Commit-Fehler:
 *  surft den Grund in run.md, ohne einen echten Task zu erfinden (taskId 'preflight'). */
function protocolFailure(atMs: number, kind: ErrorKind, message: string): TaskRecord {
	return {
		taskId: 'preflight', kind: 'collector', status: 'failed', startedAt: atMs, endedAt: atMs,
		model: null, promptHash: null, thinkTokens: 0, artifactJson: null, outcomes: [],
		error: { kind, message },
	};
}

