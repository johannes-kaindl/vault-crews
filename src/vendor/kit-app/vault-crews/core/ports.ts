// vendored from obsidian-kit@0.178.1, src/apps/vault-crews/core/ports.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Port-Interfaces (Dependency-Inversion): der pure-Layer kennt nur diese Verträge;
 *  Obsidian-/Node-Implementierungen leben in src/obsidian/. Quelle: Interface-Skelett (bindend). */
import type { ActionOutcome, FmValue, RunResult } from './types';
import type { EndpointConfig } from '../../../kit/endpoint_config';
import type { BackendId, Deviation, FamilyId, ResponseFacts, ThinkingLevel, ModelProfile } from '../../../kit/sampling-profiles';

export interface VaultPort {
	read(path: string): Promise<string>;
	/** Legt die Datei an und liefert den geschriebenen Text: In einer Notiz bleibt Text aus dem Modell Text (Kit `foreign-note`), und der Lauf merkt sich, was in der Datei steht. */
	create(path: string, content: string): Promise<string>;
	modify(path: string, content: string): Promise<void>;
	/** Lesen-Ändern-Schreiben in einem Zug (bei einer Notiz Kit `editNote`, sonst `vault.process`): `fn` bekommt den Stand im Augenblick des Schreibens, ist rein (kann wiederholt laufen) und liefert den neuen Inhalt;
	 *  liefert es den Stand unverändert, wird nichts geschrieben. Zurück kommt, was danach in der Datei steht. */
	process(path: string, fn: (content: string) => string): Promise<string>;
	append(path: string, content: string): Promise<void>;
	exists(path: string): Promise<boolean>;
	mkdir(path: string): Promise<void>;
	/** `add` vereinigt die Werte mit der vorhandenen Liste des Feldes (ein Einzelwert gilt als einelementige Liste, ein fehlendes Feld als leere);
	 *  die Vereinigung geschieht beim Schreiben, aus dem Stand der Datei in diesem Augenblick. Vergleich exakt, ohne Normalisierung.
	 *  `expected`: was die Felder aus `set` und `remove` in diesem Augenblick noch tragen müssen (ein Feld, das darin fehlt, darf nicht da sein). Weicht eines ab, wirft es `StaleNoteError` und schreibt nichts.
	 *  Trägt ein Feld aus `set` oder `remove` schon das, was dort stehen soll, weicht es nicht ab. Andere Felder, der Text und die Vereinigung aus `add` bleiben davon frei.
	 *  Liefert den Text vor und nach diesem Schreibzug. */
	patchFrontmatter(path: string, set: Record<string, FmValue>, remove: string[], add?: Record<string, (string | number)[]>, expected?: Readonly<Record<string, unknown>>): Promise<{ before: string; after: string }>;
	/** Die Eigenschaften im gelesenen Text, so gelesen wie beim Schreiben durch `patchFrontmatter`; ohne lesbaren Kopf leer. */
	fieldsIn(text: string): Record<string, unknown>;
	/** Verschiebt oder benennt eine Datei um (`fileManager.renameFile`: Obsidian zieht Links nach). Wirft, wenn die Quelle fehlt oder der Zielpfad belegt ist;
	 *  der Zielordner muss existieren (er wird nicht angelegt). */
	rename(from: string, to: string): Promise<void>;
	/** Die Notizen, die auf `path` verweisen und deren Bytes kein gültiges UTF-8 sind (sortiert; eine nicht lesbare zählt dazu). `fileManager.renameFile` liest jede verlinkende Notiz als UTF-8 und schreibt sie beim Nachziehen
	 *  neu: eine Latin-1-Notiz verlöre dabei ihre Umlaute, und kein Schnappschuss hält ihre Bytes (gemessen an 1.15.1, Pilot `zug-bytes`). Der Executor weist ein `note.move` deshalb vorab ab, wenn die Liste nicht leer ist. */
	nonUtf8Linkers(path: string, to?: string): Promise<string[]>;
	/** Die Dateien aus `among`, deren Verweise Obsidian umschriebe, wenn `from` nach `to` verschoben wird (sortiert). Der Executor weist ein `note.move` ab, wenn eine für Crews gesperrte
	 *  darunter ist. Ein `[[Name]]`, das Obsidian stehen lässt, zählt nicht. So aktuell wie Obsidians Cache. */
	notesRewrittenByMove(from: string, to: string, among: (path: string) => boolean): string[];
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

/** Die Änderung steht schon im offenen Editor, Obsidian konnte sie aber nicht sichern: Sie kommt mit einem späteren Sichern auf die Platte. Der Schritt ist gescheitert, die Notiz gilt trotzdem als
 *  berührt, sonst ließe das Rückgängig sie stehen. `text`: der Stand, den der Zug dort ließ; `null`, wenn er nicht bekannt ist. */
export class WriteUnsavedError extends Error {
	constructor(message: string, readonly text: string | null) {
		super(message);
		this.name = 'WriteUnsavedError';
	}
}

/** Was der Schritt überschriebe, hat sich seit der Prüfung geändert; nichts geschrieben. */
export class StaleNoteError extends Error {
	constructor(readonly path: string) {
		super(`changed since checked: ${path}`);
		this.name = 'StaleNoteError';
	}
}

export interface MetadataPort {
	listMarkdownFiles(folder: string): Promise<string[]>;
	/** Aus Obsidians Metadaten-Cache, der einem Schreiben hinterherhinkt. Wer daneben den Text liest und beides vergleicht oder weitergibt, nimmt `frontmatterIn`. */
	getFrontmatter(path: string): Promise<Record<string, unknown> | null>;
	/** Die Eigenschaften im gelesenen Text, mit denselben Typen wie im Cache; `null` ohne Kopf und bei einem, der sich nicht als Eigenschaften lesen lässt. */
	frontmatterIn(text: string): Record<string, unknown> | null;
	/** Text nach dem Frontmatter, wie ein Programm ihn liest: offene Änderungsmarken in abgelehnter Form (`pure/machine-read`). Nie zurückschreiben. */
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
	describe(model: string): { family: FamilyId | null; sentModel: string; profile?: ModelProfile };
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

/** Der Stand vor dem Lauf, je Lauf (`runId`): die App legt ihn über den Kit-Baustein `run-snapshot` ab (`obsidian/snapshot-store.ts`), gelesen und zurückgeholt wird er dort. */
export interface SnapshotStore {
	/** Vorab-Stand von `path` sichern, BEVOR geschrieben wird (write-ahead); je Pfad nur beim ersten Mal. Wirft, wenn er sich nicht sichern lässt: dann wird nicht geschrieben. */
	capture(runId: string, teamId: string, createdAt: number, path: string): Promise<void>;
	/** Verschiebung erfassen, BEVOR `rename` läuft. Wurde die Quelle im Lauf schon gesichert, wandert ihr Vorab-Stand mit; eine Wiederholung ändert nichts. */
	captureMove(runId: string, teamId: string, createdAt: number, from: string, to: string): Promise<void>;
	/** Abschluss des Laufs: `left` ist, was er je Pfad hinterlassen hat (`null`: die Datei fehlt; nicht genannte gelten als unverändert). Danach dünnt die Aufbewahrung aus (`keepLast` = Tiefe für den laufenden Tag). */
	finalize(runId: string, left: ReadonlyMap<string, string | null>, keepLast: number, now: number): Promise<void>;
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
