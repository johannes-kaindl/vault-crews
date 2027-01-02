// vendored from obsidian-kit@0.178.1, src/apps/vault-crews/core/panel-view-model.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Pure ViewModel-Schicht des Run-Panels (UI-STANDARD §6): die gesamte
// Entscheidungslogik als `State → ViewModel`, ganz OHNE `obsidian`-Import und ohne
// DOM. Node-testbar ohne Mock. Die View (panel.ts) hält nur den Zustand, ruft
// `reduceRun` je Event und rendert das von `buildPanelViewModel` gelieferte ViewModel
// via createEl — sie trifft selbst keine Entscheidung mehr.
import { estimateTokens } from "../../../kit/model-context";
import { t } from "../../../kit/i18n";
import { formatRelative as formatRelativeText } from "../../../kit/time-text";
import type { RunEvent } from "./ports";
import type { ErrorKind, RunResult, RunStatus, TaskModel } from "./types";
import type { CrewModelRow } from "./model-resolution";

// ── Navigations- und Lauf-Zustand (zwei orthogonale Achsen, §2 der Spec) ──────

export type NavState = "crews" | "history";

/** Notbremse gegen Amoklauf-Modelle: der Live-Text pro Task wird auf die letzten
 *  MAX_LIVE_CHARS Zeichen begrenzt (Tail behalten). „Voller Task-Output" ist der
 *  Normalfall; der Cap greift praktisch nie. */
export const MAX_LIVE_CHARS = 100_000;

function appendCapped(buf: string, add: string): string {
  const next = buf + add;
  return next.length > MAX_LIVE_CHARS ? next.slice(next.length - MAX_LIVE_CHARS) : next;
}

// Status-Indikator nach UI-STANDARD §8: Der Kit-Baustein `status-indicator` (`buildStatus`/`paintStatus`) zeichnet
// Lucide-Icon UND Zustandsklasse UND Text als `aria-label` — Farbe allein trägt nie. Dieses Modul bleibt frei von
// `obsidian`-Importen und nennt deshalb nur die Phase (gleiche Namen wie `StatusPhase` im Kit) und, für die zwei Zustände,
// die der Standard nicht kennt (wartet, übersprungen), das neutrale Symbol der Phase `idle`.
export type TaskLineStatus = "waiting" | "running" | "ok" | "failed" | "skipped" | "stale";
export type TaskPhase = "idle" | "checking" | "ok" | "error" | "warning";
export interface TaskStatusVM { phase: TaskPhase; idleIcon: string; }
const TASK_STATUS: Record<TaskLineStatus, TaskStatusVM> = {
  waiting: { phase: "idle", idleIcon: "circle-dashed" },
  running: { phase: "checking", idleIcon: "circle" },
  ok: { phase: "ok", idleIcon: "circle" },
  failed: { phase: "error", idleIcon: "circle" },
  skipped: { phase: "idle", idleIcon: "circle-minus" },
  stale: { phase: "warning", idleIcon: "circle" },
};

export interface TaskLine { taskId: string; status: TaskLineStatus; }

export interface RunningState {
  kind: "running";
  runId: string;
  teamId: string;
  total: number;
  index: number;
  currentTaskId: string | null;
  /** Nur in einem `per_note`-Schritt: die laufende Notiz (1-basiert) und ihre Zahl; sonst null. */
  note: { index: number; total: number } | null;
  lines: TaskLine[];
  tokenCount: number;
  /** Geschätzte Denk-Token (Zeichen / 3,5, wie der Client sie für das Ergebnis schätzt) — nicht die Zahl der Stücke: ein Modell,
   *  das sein ganzes Denken in einem Stück liefert (Gemma 4 nach dem Zurücksetzen), zählte sonst „1“. */
  thinkCount: number;
  thinkChars: number;
  /** Voller Content-Output des laufenden Tasks (reset pro Task), Tail-gekappt. */
  streamText: string;
  /** Voller Reasoning-Output des laufenden Tasks (reset pro Task), Tail-gekappt. */
  thinkText: string;
  /** Tatsächlich angewendete Schreibziele (actionApplied === "applied"), run-scoped. */
  writes: string[];
  /** Gesetzt, sobald der Nutzer Abbrechen geklickt hat — persistiert im Zustand, damit
   *  token-getriebene Re-Renders keinen aktiven Abbrechen-Button wiederbeleben. */
  aborting: boolean;
}
export interface DoneState {
  kind: "done";
  result: RunResult;
  /** Aus RunningState.writes übernommen — die „Dateien als Links" der Done-Karte. */
  writes: string[];
  /** Aus RunningState.aborting übernommen: Nutzer hat Abbrechen geklickt. Erlaubt der
   *  Karte die ehrliche Unterscheidung „schon fertig, bevor der Abbruch griff". */
  abortRequested: boolean;
}
export type RunState = { kind: "idle" } | RunningState | DoneState;

/** Anzeigefertiges Futter für die persistente Verlauf-Karte (host-geliefert, §6). */
export interface RunSummary {
  teamName: string;
  status: RunStatus;
  runId: string;
  undoable: boolean;
  when: number;
  writes: number;
  durationS: number;
  errorKind: ErrorKind | null;
  /** Quelle eines Collectors ohne Treffer (Alt-Eintraege ohne Feld: undefined). */
  emptyCollector?: string | null;
  /** Die einzige übergebene Notiz lag außerhalb des `write_scope` und wurde nicht beschrieben. */
  inputOutsideScope?: string;
}

// ── Reducer: RunState × RunEvent → RunState (pure, kein Seiteneffekt) ──────────

/** Bildet den nächsten Lauf-Zustand. Bewusst nicht-mutierend an den Rändern (neuer
 *  Zustand pro Übergang), damit er isoliert testbar ist; innerhalb eines RunningState
 *  werden Zähler/Zeilen in place fortgeschrieben (dasselbe Objekt lebt über den Lauf). */
export function reduceRun(state: RunState, e: RunEvent): RunState {
  switch (e.type) {
    case "runStarted":
      return {
        kind: "running", runId: e.runId, teamId: e.teamId,
        total: 0, index: 0, currentTaskId: null, note: null, lines: [],
        tokenCount: 0, thinkCount: 0, thinkChars: 0, streamText: "", thinkText: "", writes: [], aborting: false,
      };
    case "taskStarted":
      if (state.kind === "running") {
        state.total = e.total;
        state.index = e.index;
        state.currentTaskId = e.taskId;
        state.note = null;
        state.tokenCount = 0;
        state.thinkCount = 0;
        state.thinkChars = 0;
        state.streamText = "";
        state.thinkText = "";
        const existing = state.lines.find((l) => l.taskId === e.taskId);
        if (existing) existing.status = "running";
        else state.lines.push({ taskId: e.taskId, status: "running" });
      }
      return state;
    case "noteStarted":
      if (state.kind === "running") {
        state.note = { index: e.index, total: e.total };
        state.tokenCount = 0;
        state.thinkCount = 0;
        state.thinkChars = 0;
        state.streamText = "";
        state.thinkText = "";
      }
      return state;
    case "token":
      if (state.kind === "running") {
        if (e.isThink) {
          state.thinkChars += e.text.length;
          state.thinkCount = estimateTokens(state.thinkChars, "cautious");
          state.thinkText = appendCapped(state.thinkText, e.text);
        } else {
          state.tokenCount += 1;
          state.streamText = appendCapped(state.streamText, e.text);
        }
      }
      return state;
    case "contentReset":
      // Der bisher als Antwort gezeigte Text war Denken (Gemma 4 ohne Öffner); das Denken kommt über `onReasoning`.
      if (state.kind === "running") state.streamText = "";
      return state;
    case "taskFinished":
      if (state.kind === "running") {
        const line = state.lines.find((l) => l.taskId === e.taskId);
        if (line) line.status = e.status;
      }
      return state;
    case "actionApplied":
      if (state.kind === "running"
        && e.outcome.result === "applied"
        && !state.writes.includes(e.outcome.action.path)) {
        state.writes.push(e.outcome.action.path);
      }
      return state;
    case "runFinished":
      // Ein wartender Lauf hat seine eigene Karte; eine zweite Ergebnis-Karte wäre doppelt.
      if (e.result.status === "pending") return { kind: "idle" };
      return {
        kind: "done",
        result: e.result,
        writes: state.kind === "running" ? state.writes : [],
        abortRequested: state.kind === "running" ? state.aborting : false,
      };
  }
}

/** Markiert einen laufenden Zustand als „Abbruch angefordert" (Klick auf Abbrechen).
 *  Idempotent: ein zweiter Aufruf ändert nichts (Guard gegen Mehrfach-Abbruch). */
export function markAborting(state: RunState): RunState {
  if (state.kind === "running") state.aborting = true;
  return state;
}

// ── ViewModel: State → deklarative Render-Beschreibung ────────────────────────

export interface TeamRowVM {
  id: string;
  name: string;
  description: string;
  statusText: string;
  runLabel: string;
  editLabel: string;
  /** Erste Fehlermeldung, falls die Definition nicht vollstaendig parst — die Zeile bleibt
   *  startbar (der Preflight zeigt den echten Fehler), deutet ihn aber schon hier an. */
  problem: string | null;
  /** Welches Modell und welche Denkstufe jeder Agent der Crew bekommt (nur lesend); null, wenn die Crew keine `llm`-Task hat. */
  models: ModelsVM | null;
}

export interface ModelsVM {
  heading: string;
  lines: string[];
  /** Je Agent das Modell, das der letzte Lauf der Crew aufgelöst hat; leer ohne letzten Lauf oder ohne gemerktes Modell. */
  lastUsed: string[];
  settingsLabel: string;
}

/** Eine Zeile der Dateiliste: Pfad, was sich getan hat (`null`: unbekannt), und bei einer Änderung beide Stände. */
export interface SummaryFileVM {
  path: string;
  note: string | null;
  change: { before: string; after: string; label: string } | null;
}

export interface SummaryVM {
  /** Bei Verlauf-Karten der Crew-Name, sonst null (Crews-Done kennt seine Crew im Header). */
  teamName: string | null;
  heading: string;
  filesText: string;
  files: SummaryFileVM[];
  durationText: string;
  abortNote: string | null;
  primaryLabel: string;
  /** Undo nur anbieten, wenn der Lauf etwas geschrieben hat (Snapshot existiert). */
  undoable: boolean;
  undoLabel: string;
  nextActionLabel: string;
  nextActionText: string;
}

export interface CrewHistoryRowVM { teamId: string; text: string; }

export type BodyVM =
  | { kind: "crewsIdle"; empty: boolean; emptyText: string; installLabel: string; teams: TeamRowVM[]; strayText: string | null }
  | { kind: "crewsRunning"; lines: { status: TaskStatusVM; label: string }[]; streamText: string; thinkText: string; streamEmptyText: string; thinkingLabel: string }
  | { kind: "crewsDone"; summary: SummaryVM; backLabel: string }
  | { kind: "history"; empty: boolean; emptyText: string; latest: SummaryVM | null; crewsHeading: string; crews: CrewHistoryRowVM[] };

export interface StatusLineVM { text: string; abortLabel: string; aborting: boolean; }

export interface PanelViewModel {
  body: BodyVM;
  statusLine: StatusLineVM | null;
}

/** Team-Kopfdaten, wie sie der Host liefert (identisch zu PanelTeam in panel.ts —
 *  hier strukturell dupliziert, um panel.ts nicht zirkulär zu importieren). */
export interface TeamInfo {
  id: string;
  name: string;
  description: string;
  lastRun: { status: RunStatus; when: number; errorKind?: ErrorKind | null; emptyCollector?: string | null; models?: ReadonlyArray<TaskModel> } | null;
  /** Siehe TeamRowVM.problem — null, solange die Definition sauber parst. */
  problem: string | null;
  /** Eine Zeile je `llm`-Task (`describeCrewModels`); fehlt bei einer Crew, die nicht parst. */
  models?: CrewModelRow[];
}

export interface PanelInputs {
  navState: NavState;
  runState: RunState;
  teams: TeamInfo[];
  latest: RunSummary | null;
  nowMs: number;
  /** Markdown-Dateien mit `crew-kind:`, die flach im crewRoot liegen statt in teams/ oder
   *  agents/. Sie werden nicht geladen — ohne Hinweis sieht das aus wie ein leerer Vault. */
  strayCount: number;
}

export function buildPanelViewModel(inputs: PanelInputs): PanelViewModel {
  const { navState, runState, teams, latest, nowMs, strayCount } = inputs;
  return {
    body: navState === "history"
      ? buildHistoryBody(teams, latest, nowMs)
      : buildCrewsBody(runState, teams, nowMs, strayCount),
    statusLine: buildStatusLineVM(runState),
  };
}

function buildCrewsBody(runState: RunState, teams: TeamInfo[], nowMs: number, strayCount: number): BodyVM {
  if (runState.kind === "running") {
    return {
      kind: "crewsRunning",
      lines: runState.lines.map((l) => ({
        status: TASK_STATUS[l.status],
        label: `${l.taskId} — ${t(`panel.status.${l.status}`)}`,
      })),
      streamText: runState.streamText,
      thinkText: runState.thinkText,
      streamEmptyText: t("panel.streamEmpty"),
      thinkingLabel: t("panel.thinking", runState.thinkCount),
    };
  }
  if (runState.kind === "done") {
    return {
      kind: "crewsDone",
      summary: summaryFromResult(runState.result, runState.writes, runState.abortRequested),
      backLabel: t("panel.done.back"),
    };
  }
  return {
    kind: "crewsIdle",
    empty: teams.length === 0,
    emptyText: t("panel.idle.empty"),
    installLabel: t("cmd.installExamples"),
    // Auch bei nicht-leerer Liste: eine verirrte Datei ist sonst genauso unsichtbar, und
    // der leere Zustand ist nur der Fall, in dem es am meisten weh tut.
    strayText: strayCount > 0 ? t("panel.idle.stray", strayCount) : null,
    teams: teams.map((tm) => ({
      id: tm.id,
      name: tm.name,
      description: tm.description,
      statusText: tm.lastRun === null
        ? t("panel.idle.never")
        : `${t(`panel.status.${tm.lastRun.status}`)} · ${formatRelative(nowMs, tm.lastRun.when)}${lastRunReason(tm.lastRun)}`,
      runLabel: t("panel.idle.run"),
      editLabel: t("panel.idle.edit"),
      problem: tm.problem,
      models: buildModelsVM(tm.models ?? [], tm.lastRun?.models ?? []),
    })),
  };
}

/** Die Zeilen der Modellanzeige: sagt, was das Panel weiß, und nicht mehr (es pingt den Endpunkt nie, das wirkliche Modell steht erst beim Start fest). */
function buildModelsVM(rows: CrewModelRow[], lastModels: ReadonlyArray<TaskModel>): ModelsVM | null {
  if (rows.length === 0) return null;
  return {
    heading: t("panel.models.heading"),
    lines: rows.map(modelLine),
    lastUsed: lastUsedLines(rows, lastModels),
    settingsLabel: t("panel.models.settings"),
  };
}

/** „Zuletzt benutzt“ je Zeile der Crew; Namen und Reihenfolge kommen aus `describeCrewModels` (die Zeilen), nicht aus dem Lauf: ein `taskId`, den die
 *  Crew-Datei seither nicht mehr führt, und ein leeres Modell erzeugen keine Zeile. */
function lastUsedLines(rows: CrewModelRow[], lastModels: ReadonlyArray<TaskModel>): string[] {
  const out: string[] = [];
  for (const r of rows) {
    const model = lastModels.find((m) => m.taskId === r.taskId)?.model.trim() ?? "";
    if (model !== "") out.push(t("panel.models.lastUsed", `${r.agentName} (${r.taskId})`, model));
  }
  return out;
}

function modelLine(r: CrewModelRow): string {
  const who = `${r.agentName} (${r.taskId})`;
  const think = t(`panel.models.think.${r.thinking}`);
  switch (r.source) {
    case "agent": return t("panel.models.agent", who, r.effective, think);
    case "endpoint": return t("panel.models.endpoint", who, r.effective, think);
    case "none": return t("panel.models.none", who, think);
    case "managed": return t("panel.models.managed", who, think);
    case "conditional":
      if (r.fallback === null) return t("panel.models.conditionalManaged", who, r.wanted ?? "", think);
      if (r.fallback === "") return t("panel.models.conditionalNone", who, r.wanted ?? "", think);
      return t("panel.models.conditional", who, r.wanted ?? "", r.fallback, think);
  }
}

function buildHistoryBody(teams: TeamInfo[], latest: RunSummary | null, nowMs: number): BodyVM {
  const crews: CrewHistoryRowVM[] = teams
    .filter((tm) => tm.lastRun !== null)
    .sort((a, b) => (b.lastRun?.when ?? 0) - (a.lastRun?.when ?? 0))
    .map((tm) => ({
      teamId: tm.id,
      text: t("panel.history.crewRow", tm.name, t(`panel.status.${tm.lastRun!.status}`), formatRelative(nowMs, tm.lastRun!.when)),
    }));
  return {
    kind: "history",
    empty: latest === null,
    emptyText: t("panel.history.empty"),
    latest: latest === null ? null : summaryFromLastRun(latest),
    crewsHeading: t("panel.history.crewsHeading"),
    crews,
  };
}

/** Statuszeile nur während eines Laufs — sie hängt nicht am Tab, deshalb eigener Einstieg für die View. */
export function buildStatusLineVM(runState: RunState): StatusLineVM | null {
  return runState.kind === "running" ? buildStatusLine(runState) : null;
}

function buildStatusLine(s: RunningState): StatusLineVM {
  const text = s.aborting
    ? t("panel.statusLine.aborting")
    : s.currentTaskId === null
      ? t("panel.statusLine.starting")
      : s.note !== null
        ? t("panel.statusLine.runningNote", s.index, s.total, s.currentTaskId, s.note.index, s.note.total)
        : t("panel.statusLine.running", s.index, s.total, s.currentTaskId);
  return { text, abortLabel: t("panel.cancel"), aborting: s.aborting };
}

// ── Summary-Mapping (live Done vs. persistenter Verlauf) ──────────────────────

function summaryFiles(result: RunResult, writes: string[]): SummaryFileVM[] {
  if (result.changes === undefined) return writes.map((path) => ({ path, note: null, change: null }));
  return result.changes.map(({ path, kind, before, after }) => ({
    path,
    note: t(`panel.file.${kind}`),
    change: kind !== "new" && kind !== "unchanged" && before !== null && after !== null && before !== after ? { before, after, label: t("panel.file.showChange") } : null,
  }));
}

function summaryFromResult(result: RunResult, writes: string[], abortRequested: boolean): SummaryVM {
  return {
    teamName: null,
    heading: t(`panel.status.${result.status}`),
    filesText: t("panel.done.filesWritten", result.writes),
    files: summaryFiles(result, writes),
    durationText: t("panel.done.duration", result.durationS),
    abortNote: abortNote(result.status, abortRequested),
    primaryLabel: result.status === "ok" || (result.writes === 0 && result.emptyCollector != null) ? t("panel.openLog") : t("panel.viewFailure"),
    undoable: result.undoable,
    undoLabel: t("panel.undo"),
    nextActionLabel: t("panel.nextAction"),
    nextActionText: nextActionText(result.status, result.errorKind, result.writes === 0 ? result.emptyCollector : null, result.inputOutsideScope),
  };
}

function summaryFromLastRun(s: RunSummary): SummaryVM {
  return {
    teamName: s.teamName,
    heading: t(`panel.status.${s.status}`),
    filesText: t("panel.done.filesWritten", s.writes),
    files: [],
    durationText: t("panel.done.duration", s.durationS),
    abortNote: null,
    primaryLabel: s.status === "ok" || (s.writes === 0 && s.emptyCollector != null) ? t("panel.openLog") : t("panel.viewFailure"),
    undoable: s.undoable,
    undoLabel: t("panel.undo"),
    nextActionLabel: t("panel.nextAction"),
    nextActionText: nextActionText(s.status, s.errorKind, s.writes === 0 ? s.emptyCollector : null, s.inputOutsideScope),
  };
}

/** Ehrlicher Abbruch-Hinweis (§3): geklickt, aber regulär fertig → „war schon fertig";
 *  tatsächlich abgebrochen → knappe Bestätigung; sonst kein Hinweis. */
function abortNote(status: RunStatus, abortRequested: boolean): string | null {
  if (status === "aborted") return t("panel.abortNote.aborted");
  if (abortRequested && status === "ok") return t("panel.abortNote.finishedFirst");
  return null;
}

/** Grund im Klartext hinter der Statuszeile — nur bei Lauf, der nicht durchging. */
function lastRunReason(last: { status: RunStatus; errorKind?: ErrorKind | null; emptyCollector?: string | null }): string {
  if ((last.status === "ok" || last.status === "partial") && last.emptyCollector != null) {
    return ` — ${t("panel.status.emptyCollector", last.emptyCollector)}`;
  }
  if ((last.status !== "refused" && last.status !== "failed") || last.errorKind == null) return "";
  return ` — ${t(`notice.errorKind.${last.errorKind}`)}`;
}

/** Text der Notice nach einem Lauf. Ein Lauf ohne Schreibvorgang, dessen Collector nichts
 *  fand, nennt diese Ursache statt „0 Dateien geschrieben“ — sonst sieht „Quelle leer“
 *  aus wie „Modell hat sich enthalten“. */
export function runNoticeText(teamName: string, result: RunResult, endpointReason?: string | null): string {
  // `endpointReason`: der Grund, den der LLM Endpoint Manager für „kein Endpunkt“ nennt (Text je Fehlercode, Kit
  // `managerErrorText`). Er ersetzt nur die allgemeine Zeile „Start LM Studio …“, nie die Ursache eines anderen Fehlers.
  const generic = result.errorKind !== null ? t(`notice.errorKind.${result.errorKind}`) : t("notice.errorKind.io");
  // Die übergebene Notiz außerhalb des `write_scope` ist die Ursache der Konsistenz-Verweigerung und ersetzt deren allgemeine Zeile; in jedem
  // anderen Ausgang steht der Satz dahinter.
  const outside = result.inputOutsideScope !== undefined ? t("notice.run.inputOutsideScope", result.inputOutsideScope) : null;
  const explains = outside !== null && result.status === "failed" && result.errorKind === "consistency";
  const reason = explains ? outside : result.errorKind === "endpoint_unreachable" && endpointReason ? endpointReason : generic;
  const text = statusText(teamName, result, reason);
  return outside === null || explains ? text : `${text} ${outside}`;
}

function statusText(teamName: string, result: RunResult, reason: string): string {
  switch (result.status) {
    case "ok":
    case "partial":
      if (result.writes === 0 && result.emptyCollector != null) {
        return t("notice.run.emptyCollector", teamName, result.emptyCollector);
      }
      return t(result.status === "ok" ? "notice.run.ok" : "notice.run.partial", teamName, result.writes);
    case "aborted": return t("notice.run.aborted", teamName, result.writes);
    case "failed": return t("notice.run.failed", teamName, reason);
    case "refused": return t("notice.run.refused", teamName, reason);
    case "pending": return t("notice.run.pending", teamName, result.planned ?? 0);
  }
}

function nextActionText(status: RunStatus, errorKind: ErrorKind | null, emptyCollector?: string | null, inputOutsideScope?: string): string {
  if (inputOutsideScope !== undefined) return t("panel.nextAction.inputOutsideScope", inputOutsideScope);
  if (errorKind !== null) return t(`notice.errorKind.${errorKind}`);
  if ((status === "ok" || status === "partial") && emptyCollector != null) return t("panel.nextAction.emptyCollector", emptyCollector);
  return status === "ok" ? t("panel.nextAction.ok") : t("panel.nextAction.partial");
}


export function formatRelative(nowMs: number, whenMs: number): string {
  return formatRelativeText(nowMs, whenMs, {
    justNow: t("panel.relative.justNow"),
    minutes: (n) => t("panel.relative.minutesAgo", n),
    hours: (n) => t("panel.relative.hoursAgo", n),
    days: (n) => t("panel.relative.daysAgo", n),
  });
}
