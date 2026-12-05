// vendored from obsidian-kit@0.128.0, src/apps/vault-crews/core/ports.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Port-Interfaces (Dependency-Inversion): der pure-Layer kennt nur diese Verträge;
 *  Obsidian-/Node-Implementierungen leben in src/obsidian/. Quelle: Interface-Skelett (bindend). */
import type { ActionOutcome, FmValue, RunResult } from './types';
import type { EndpointConfig } from '../../../kit/endpoint_config';
import type { BackendId, Deviation, FamilyId, ResponseFacts, ThinkingLevel } from '../../../kit/sampling-profiles';

export interface VaultPort {
	read(path: string): Promise<string>;
	create(path: string, content: string): Promise<void>;
	modify(path: string, content: string): Promise<void>;
	append(path: string, content: string): Promise<void>;
	exists(path: string): Promise<boolean>;
	mkdir(path: string): Promise<void>;
	/** `add` vereinigt die Werte mit der vorhandenen Liste des Feldes (ein Einzelwert gilt als einelementige Liste, ein fehlendes Feld als leere);
	 *  die Vereinigung geschieht beim Schreiben, aus dem Stand der Datei in diesem Augenblick. Vergleich exakt, ohne Normalisierung. */
	patchFrontmatter(path: string, set: Record<string, FmValue>, remove: string[], add?: Record<string, (string | number)[]>): Promise<void>;
	/** Verschiebt oder benennt eine Datei um (`fileManager.renameFile`: Obsidian zieht Links nach). Wirft, wenn die Quelle fehlt oder der Zielpfad belegt ist;
	 *  der Zielordner muss existieren (er wird nicht angelegt). */
	rename(from: string, to: string): Promise<void>;
	/** Zieht Obsidian beim Verschieben Links nach, ohne zu fragen („Interne Links automatisch aktualisieren“ an; in Obsidian standardmäßig aus)? Ist die Einstellung aus (Obsidians Standard), zeigt Obsidian beim
	 *  `rename` einen Dialog „Update links“, und der Lauf wartet auf den Klick; der Orchestrator verweigert eine Crew mit `note.move` deshalb vorab. Eine Lesung,
	 *  die nicht gelingt, gilt als „aus“: die Gegenrichtung erzeugte den Dialog und den hängenden Lauf. */
	linksFollowMoves(): boolean;
	/** Datei in den Obsidian-Papierkorb verschieben (fileManager.trashFile) — nie Hard-Delete. */
	trash(path: string): Promise<void>;
	/** Schreibt Bytes (legt die Datei an oder ersetzt sie). Der Elternordner muss existieren. Nur für den Mitschnitt (`calls.jsonl.gz`). */
	writeBinary(path: string, bytes: Uint8Array): Promise<void>;
	/** Entfernt eine Datei endgültig (`adapter.remove`, kein Papierkorb) — für die eigene Zwischendatei des Mitschnitts. Eine fehlende Datei ist kein Fehler.
	 *  Der Adapter prüft den Ort nicht; wer es ruft, beschränkt es auf den eigenen Lauf-Ordner (`ownRunPath` im Orchestrator). */
	remove(path: string): Promise<void>;
}

export interface MetadataPort {
	listMarkdownFiles(folder: string): Promise<string[]>;
	getFrontmatter(path: string): Promise<Record<string, unknown> | null>;
	getBody(path: string): Promise<string>;
	/** Alle Tags des Vaults (ohne `#`) mit der Zahl der Notizen, die sie tragen; Reihenfolge unbestimmt. */
	listTags(): Promise<{ tag: string; count: number }[]>;
	/** Dateinamen (ohne `.md`) der Notizen im Ordner und seinen Unterordnern, zuletzt geänderte zuerst, höchstens `limit`. */
	recentNoteNames(folder: string, limit: number): Promise<string[]>;
	/** Die direkten Unterordner von `parent` als vault-relative Pfade, sortiert (UTF-16); ein fehlender Ordner hat keine. */
	listFolders(parent: string): Promise<string[]>;
}

/** `assistant` kommt nur im Reparatur-Call vor (die schlechte Antwort als Zug des Modells, Kit `answer-retry`). */
export interface LlmMessage { role: 'system' | 'user' | 'assistant'; content: string; }
/** Was ein Modellaufruf braucht — fertig aufgelöst. Die Werte baut `buildCrewParams`
 *  (crew-request.ts) aus Profil-Tabelle, Plugin-Überschreibung und Persona; der Client sendet
 *  sie unverändert und erfindet nichts dazu. */
export interface LlmParams {
	/** Das Modell, wie Nutzer/Agent es nennen (Anzeige, Log). */
	model: string;
	/** Das Modell, wie es über den Draht geht (nach `aliasOf`-Auflösung). */
	sentModel: string;
	/** Sampling- und Denk-Felder, flach in den Body gemischt. */
	params: Record<string, number | string>;
	/** Die gewünschte Denkstufe — Information für die Always-on-Erkennung
	 *  („Modell dachte trotz off"), nicht für den Draht. */
	thinkingLevel: ThinkingLevel;
	/** Wie der Client geschwärzte Werte in die Antwort zurücksetzt: `json` maskiert sie für JSON-Zeichenketten
	 *  (Schema mit JSON-Ausgabe), `text` setzt sie wörtlich ein (Markdown-Ausgabe). Fehlt das Feld, gilt `json`. */
	/** Das Denken dieses Modells steht ohne Öffner in `content` und endet mit `<channel|>` (Gemma 4): der Client liest den Kanal. */
	thinkChannel?: boolean;
	restoreContent?: 'text' | 'json';
}
export interface LlmStreamResult {
	content: string; thinkTokens: number; reasoned: boolean; finishReason: 'stop' | 'length' | 'aborted';
	/** Was `checkResponse` aus der Antwort braucht. Fehlt bei Test-Doubles; der echte Client
	 *  liefert es immer. */
	facts?: ResponseFacts;
}

/** Was der pure Orchestrator über das Modell hinter dem Endpunkt nicht selbst wissen kann:
 *  Familie und Draht-Schreibweise (aus dem Manager oder dem Namen), das Backend (Probe) —
 *  und wohin die Sitzung ihre Anfragen und Abweichungen meldet. Die Obsidian-Schicht
 *  implementiert es (main.ts); der Orchestrator wählt den Endpunkt per Failover selbst,
 *  deshalb kann die Antwort erst nach `checkEndpointAndModel` eingeholt werden. */
export interface RequestPort {
	describe(model: string): { family: FamilyId | null; sentModel: string };
	/** Wirft nie; `unknown`, wenn nichts erkannt wird. */
	backendOf(endpoint: EndpointConfig): Promise<BackendId>;
	recordRequest(params: Record<string, number | string>): void;
	report(deviations: Deviation[]): void;
}
export interface ModelInfo { id: string; contextLength: number | null; }
export interface LlmClient {
	/** Probt EINEN Endpunkt — mitsamt seinem Schlüssel, sonst antwortet ein Gateway, das
	 *  ohne Authentifizierung 401 sagt, und die Zeile gilt fälschlich als tot.
	 *  **Wirft nie**: das Kit reicht einen werfenden ping durch und reißt damit die ganze
	 *  Fallback-Kette ab (Falle 4 des Kit-Rollouts, dort als Consumer-Pflicht geführt) —
	 *  ein toter localhost würde sonst verhindern, dass der Zweitendpunkt drankommt. */
	ping(endpoint: EndpointConfig): Promise<boolean>;
	/** Retargetiert nachfolgende listModels/modelInfo/stream-Calls auf den übergebenen
	 *  Endpunkt (Multi-Endpoint-Failover, Spec §3.1: der in checkEndpointAndModel per
	 *  ping() als erreichbar aufgelöste Endpunkt muss auch tatsächlich benutzt werden).
	 *  Nimmt den ganzen Eintrag, nicht nur die URL: sonst müsste zur Laufzeit über einen
	 *  URL-Vergleich beantwortet werden, welcher Schlüssel zum aufgelösten Endpunkt gehört —
	 *  und der Resolver liefert die NORMALISIERTE URL, während der gespeicherte Eintrag roh
	 *  bleibt (Falle 3). */
	setEndpoint(cfg: EndpointConfig): void;
	listModels(): Promise<string[]>;
	modelInfo(model: string): Promise<ModelInfo | null>;
	/** `onContentReset` (optional): der Client hat Text, den er schon als Antwort gemeldet hatte, als Denken erkannt (Gemma 4 ohne
	 *  Öffner schreibt das Denken in `content`, der Schluss `<channel|>` kommt zuletzt). Wer die Antwort anzeigt, leert sie dann. */
	stream(messages: LlmMessage[], params: LlmParams, onToken: (t: string, isThink: boolean) => void, signal: AbortSignal, onContentReset?: () => void): Promise<LlmStreamResult>;
}

/** Typisierter LLM-Call-Fehler: der Orchestrator entscheidet Fehlerpfade über `kind`
 *  statt über Message-Sniffing (Zusatz-Vertrag zum Skelett, s. Plan Task 12/13). */
export class LlmCallError extends Error {
	constructor(
		message: string,
		readonly kind: 'overflow' | 'timeout' | 'stalled' | 'http',
		/** Nur bei `http`: Status und Servertext — `checkResponse` erkennt daran eine abgelehnte Anfrage. */
		readonly http?: { status: number; detail: string },
	) {
		super(message);
		this.name = 'LlmCallError';
	}
}

export interface JsonTransport {
	getJson(url: string, headers?: Record<string, string>): Promise<unknown>;
	postJson(url: string, body: unknown, headers?: Record<string, string>): Promise<unknown>;
}

// ── Snapshot-Undo (Design-Spec 2026-07-06 §4): git-freies Sicherheitsnetz über die
//    Obsidian-Adapter-API. buildUndoPlan (undo-plan.ts) rechnet damit; AdapterSnapshotStore
//    (obsidian/) implementiert den Store. ──────────────────────────────────────────────
export interface SnapshotEntry {
	/** Pfad nach dem Lauf; bei einer verschobenen Notiz der NEUE Pfad (`movedFrom` trägt den alten). */
	path: string;
	/** Alter Pfad einer im Lauf verschobenen Notiz (`note.move`). Fehlt bei allen anderen Einträgen und in Manifesten vor dem Verschieben. */
	movedFrom?: string;
	existedBefore: boolean;
	preHash: string | null;   // fnv1a des Pre-Image (null gdw. !existedBefore)
	postHash: string | null;  // fnv1a des Post-Run-Inhalts (finalize; null nach Crash)
	blob: string | null;      // Blob-Dateiname (null gdw. !existedBefore)
}
export interface SnapshotManifest {
	runId: string;
	teamId: string;
	createdAt: number;
	entries: SnapshotEntry[];
}
export interface SnapshotStore {
	/** Pre-Image erfassen; first-write-wins (no-op, wenn Pfad im Lauf schon erfasst).
	 *  Persistiert Blob + Manifest write-ahead. */
	capture(runId: string, teamId: string, createdAt: number, path: string, existedBefore: boolean, preContent: string | null): Promise<void>;
	/** Verschiebung erfassen, BEVOR `rename` läuft (write-ahead). Gibt es schon einen Eintrag für `from` (die Notiz wurde vorher im Lauf geändert),
	 *  bekommt er `path = to` und `movedFrom = from` und behält sein Pre-Image; sonst entsteht ein Nur-Zug-Eintrag ohne Blob.
	 *  Ein Eintrag mit `movedFrom` und `existedBefore: false` kann nicht entstehen: die Quelle eines `note.move` liegt im Sammelmaterial,
	 *  existierte also vor dem Lauf. Wiederholung desselben Paars ist ein No-op. */
	captureMove(runId: string, teamId: string, createdAt: number, from: string, to: string): Promise<void>;
	/** Post-Run-Hashes nachtragen + Retention nach Kit-GFS (keepLast = Tiefe für den laufenden Tag) prunen. */
	finalize(runId: string, postHashes: Record<string, string>, keepLast: number, now: number): Promise<void>;
	load(runId: string): Promise<SnapshotManifest | null>;
	readBlob(runId: string, blob: string): Promise<string>;
	discard(runId: string): Promise<void>;
	list(): Promise<string[]>;
}

export type RunEvent =
	| { type: 'runStarted'; runId: string; teamId: string }
	| { type: 'taskStarted'; taskId: string; index: number; total: number }
	/** Ein `per_note`-Schritt beginnt die Notiz `index` von `total` (1-basiert, `total` = Zahl der tatsächlich verarbeiteten Notizen). */
	| { type: 'noteStarted'; taskId: string; index: number; total: number; path: string }
	| { type: 'token'; taskId: string; isThink: boolean; text: string }
	/** Der bisher gestreamte Antworttext war Denken (Gemma 4 ohne Öffner): die Anzeige der Antwort wird geleert. */
	| { type: 'contentReset'; taskId: string }
	| { type: 'taskFinished'; taskId: string; status: 'ok' | 'failed' | 'skipped' }
	| { type: 'actionApplied'; outcome: ActionOutcome }
	| { type: 'runFinished'; result: RunResult };
export interface RunReporter { emit(e: RunEvent): void; }
