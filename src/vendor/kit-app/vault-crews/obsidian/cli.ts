// vendored from obsidian-kit@0.161.0, src/apps/vault-crews/obsidian/cli.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// The plugin's actions at the Obsidian CLI (`vault-crews:<name>`), under the contract of the kit (`cli-actions`).
// Each action translates what the plugin already does into an answer; the work stays in `main.ts` and the core. No action starts a
// run, calls a model or shows an endpoint address or a key. The answers are English and do not go through the plugin's i18n.
import { utcIso } from "../../../kit/local-stamp";
import type { UndoPreparation } from "../core/undo-plan";
import type { RunStatus } from "../core/types";
import { ExampleInstallError } from "../core/install-examples";
import type { CliAction } from "../../../kit-obsidian/cli-actions";
import { CliActionError, cliCount, cliStateText, type CliOutcome } from "../../../kit/cli-contract";
import type { CrewInfo } from "../../../kit/vault-crews-source";

/** The last run as the history card of the panel shows it, with the id of its crew. */
export interface CliLastRun {
  crewId: string;
  teamName: string;
  status: RunStatus;
  runId: string;
  when: number;
  writes: number;
  durationS: number;
  errorKind: string | null;
  undoable: boolean;
  emptyCollector?: string | null;
  inputOutsideScope?: string;
}

/** The settings the status command shows: a positive list. Endpoints, keys and the block list are not part of it. */
export interface CliShownSettings {
  crewRoot: string;
  hideCrewFolder: boolean;
  showStatusBar: boolean;
  recordCalls: boolean;
  maxWrites: number;
  wallClockMinutes: number;
  callTimeoutS: number;
  stallTimeoutS: number;
  undoHistoryDepth: number;
}

/** What the actions read from the plugin. The plugin builds it in `onload`. */
export interface CrewsCliHost {
  settings(): CliShownSettings;
  /** The crew list has been built once (after the layout is ready). */
  crewsListed(): boolean;
  /** Resolves when the crew list has been built once. */
  crewsReady(): Promise<void>;
  /** The list the plugin API offers (`api.list`). */
  listCrews(): CrewInfo[];
  strayCrewFiles(): number;
  queueStatus(): { running: { ticket: string; crewId: string } | null; queued: number };
  lastRun(): CliLastRun | null;
  fileExists(path: string): Promise<boolean>;
  errorText(errorKind: string): string;
  /** The first half of "Undo last run": what it would put back. Writes nothing. */
  prepareUndo(): Promise<UndoPreparation>;
  /** The call behind "Abort current run"; `false` when no run is under way. */
  abortRunning(): boolean;
  /** What "Install example crews" would write and what it would leave. Writes nothing. */
  planExamples(): Promise<{ create: string[]; skipped: string[] }>;
  /** The call behind "Install example crews": writes the missing files and reloads the crew list. */
  installExamples(): Promise<{ created: string[]; skipped: string[] }>;
}

const runLogPath = (crewRoot: string, runId: string): string => `${crewRoot}/runs/${runId}/run.md`;
const iso = (ms: number): string => utcIso(ms) ?? "";

/** The write scope the crew of the last run has now, as one line; empty without such a run or crew. */
function undoWriteScope(host: CrewsCliHost): string {
  const last = host.lastRun();
  if (last === null || !last.undoable) return "";
  return cliStateText(host.listCrews().find((c) => c.id === last.crewId)?.writeScope.join(", ") ?? "");
}

/** What `vault-crews:status` shows: switches, limits, counts and the run state. */
export function crewsCliState(host: CrewsCliHost): Record<string, unknown> {
  const s = host.settings();
  const crews = host.listCrews();
  const queue = host.queueStatus();
  const last = host.lastRun();
  return {
    crew_folder: cliStateText(s.crewRoot),
    hide_crew_folder: s.hideCrewFolder,
    show_status_bar: s.showStatusBar,
    record_calls: s.recordCalls,
    max_writes: s.maxWrites,
    wall_clock_minutes: s.wallClockMinutes,
    call_timeout_s: s.callTimeoutS,
    stall_timeout_s: s.stallTimeoutS,
    undo_history_depth: s.undoHistoryDepth,
    crews_listed: host.crewsListed(),
    crews_valid: crews.filter((c) => c.valid).length,
    crews_invalid: crews.filter((c) => !c.valid).length,
    stray_crew_files: host.strayCrewFiles(),
    run_active: queue.running !== null,
    run_crew: cliStateText(queue.running?.crewId ?? ""),
    runs_queued: queue.queued,
    last_run_crew: cliStateText(last?.crewId ?? ""),
    last_run_status: cliStateText(last?.status ?? ""),
    last_run_when: last === null ? "" : iso(last.when),
    last_run_writes: last?.writes ?? 0,
    last_run_error_kind: cliStateText(last?.errorKind ?? ""),
    last_run_undoable: last?.undoable ?? false,
    undo_write_scope: undoWriteScope(host),
  };
}

async function listCrews(host: CrewsCliHost): Promise<CliOutcome> {
  await host.crewsReady();
  const crews = host.listCrews();
  const folder = host.settings().crewRoot;
  const stray = host.strayCrewFiles();
  const invalid = crews.filter((c) => !c.valid).length;
  return {
    summary: `${cliCount(crews.length, "crew")} in the crew folder ${folder}${invalid > 0 ? ` (${invalid} with an error in the crew file)` : ""}.`,
    details: [
      ...crews.map((c) => (c.valid
        ? `${c.id}: writes to ${c.writeScope.join(", ") || "nothing"}${c.acceptsNotes ? "; accepts notes" : ""}`
        : `${c.id}: invalid, the crew file has an error`)),
      ...(stray > 0 ? [`Crew files directly in ${folder} that are not loaded (they belong into teams/ or agents/): ${stray}`] : []),
    ],
    effect: "none",
    data: {
      crew_folder: folder,
      crews: crews.map((c) => ({
        id: c.id, name: c.name, description: c.description, valid: c.valid, accepts_notes: c.acceptsNotes, write_scope: c.writeScope,
      })),
      stray_crew_files: stray,
    },
  };
}

async function lastRun(host: CrewsCliHost): Promise<CliOutcome> {
  await host.crewsReady();
  const run = host.lastRun();
  if (run === null) return { summary: "No run has been recorded yet.", effect: "none", data: { run: null } };
  const path = runLogPath(host.settings().crewRoot, run.runId);
  const log = (await host.fileExists(path)) ? path : null;
  const error = run.errorKind === null ? null : host.errorText(run.errorKind);
  return {
    summary: `Last run: crew ${run.crewId}, ${run.status}, ${cliCount(run.writes, "file")} written, ${iso(run.when)}.`,
    details: [
      ...(error === null ? [] : [`error ${run.errorKind}: ${error}`]),
      log === null ? "The run log is not there any more." : `log: ${log}`,
      run.undoable ? 'It can be undone with "Undo last run" in Obsidian.' : "It cannot be undone.",
    ],
    effect: "none",
    data: {
      run: {
        crew_id: run.crewId, crew_name: run.teamName, status: run.status, run_id: run.runId, when: iso(run.when),
        writes: run.writes, duration_s: run.durationS, error_kind: run.errorKind, error, undoable: run.undoable,
        empty_collector: run.emptyCollector ?? null, input_outside_scope: run.inputOutsideScope ?? null, log,
      },
    },
  };
}

/** What "Undo last run" would do, as an answer. Read from the same preparation the dialog of the app is built from. */
async function previewUndo(host: CrewsCliHost): Promise<CliOutcome> {
  await host.crewsReady();
  const prepared = await host.prepareUndo();
  if (prepared.kind === "busy") {
    throw new CliActionError("refused", "a run or an undo is under way", 'Wait for it, or cancel the run with the action "abort".');
  }
  if (prepared.kind === "nothing") return { summary: "There is no run to undo.", effect: "unchanged", data: { run_id: null } };
  const { plan, runId, teamId } = prepared;
  if (plan.unreadable.length > 0) throw new Error(`the saved state of ${plan.unreadable.join(", ")} cannot be read`);
  const deletes: string[] = [];
  for (const path of plan.deletes) if (await host.fileExists(path)) deletes.push(path);
  const touched = [...plan.moves.flatMap((m) => [m.from, m.to]), ...plan.restores, ...deletes];
  // With an entry it cannot restore, the app asks a second question before it closes the run; the log is marked only then.
  const log = runLogPath(host.settings().crewRoot, runId);
  if (plan.unrestored.length === 0 && (await host.fileExists(log))) touched.push(log);
  const paths = [...new Set(touched)];
  const effect = deletes.length > 0 ? "deleted" : paths.length > 0 ? "changed" : "unchanged";
  return {
    summary: `Undo of the last run (${runId}, crew ${teamId}): move back ${plan.moves.length}, restore ${plan.restores.length}, put into the trash ${deletes.length}.`,
    details: [
      ...plan.moves.map((m) => `move back: ${m.from} -> ${m.to}`),
      ...plan.restores.map((p) => `restore: ${p}`),
      ...deletes.map((p) => `trash: ${p}`),
      ...plan.conflicts.map((p) => `changed since the run: ${p}`),
      ...plan.skipped.map((p) => `left untouched: ${p}`),
    ],
    effect,
    paths,
    needsReview: plan.unrestored,
    data: {
      run_id: runId, crew_id: teamId, moves: plan.moves, restores: plan.restores, deletes,
      changed_since_run: plan.conflicts, left_untouched: plan.skipped, cannot_restore: plan.unrestored,
    },
  };
}

function examplesOutcome(folder: string, created: readonly string[], skipped: readonly string[], act: boolean): CliOutcome {
  const data = { crew_folder: folder, create: created, kept: skipped };
  if (created.length === 0) return { summary: "All example crew files are there already.", effect: "unchanged", data };
  return {
    summary: `${act ? "Installed" : "Would install"} ${cliCount(created.length, "example crew file")} in ${folder}; ${skipped.length} there already and left as they are.`,
    details: created.map((p) => `create: ${p}`),
    effect: "created",
    paths: created,
    data,
  };
}

const nothingRunning = (): CliOutcome => ({ summary: "No run is under way.", effect: "unchanged", data: { running: null } });

function abortOutcome(host: CrewsCliHost, act: boolean): CliOutcome {
  const { running, queued } = host.queueStatus();
  if (running === null) return nothingRunning();
  if (act && !host.abortRunning()) return nothingRunning();
  return {
    summary: `${act ? "Asked the run to stop" : "Would cancel the run"}: crew ${running.crewId} (${running.ticket}); runs waiting behind it: ${queued}.`,
    effect: "changed",
    data: { running: { ticket: running.ticket, crew_id: running.crewId }, queued },
  };
}

/** The actions of this plugin; `status` is added by the kit. */
export function crewsCliActions(host: CrewsCliHost): CliAction[] {
  return [
    {
      name: "list-crews",
      description: "List the crews: id, name, description, whether the crew file is valid, whether it accepts notes and where it may write.",
      writes: false,
      run: () => listCrews(host),
    },
    {
      name: "last-run",
      description: "Show the most recent run: crew, status, time, number of files written, error class, whether it can be undone and the path of its log.",
      writes: false,
      run: () => lastRun(host),
    },
    {
      name: "undo",
      description: 'Show what "Undo last run" would do: notes moved back, restored or put into the trash, and what changed since the run. '
        + "The app shows this before you confirm, so the CLI only previews it; undo it in Obsidian.",
      writes: true,
      dryRun: true,
      review: true,
      writesTo: {
        description: "The files the last run wrote, as its snapshot lists them (a moved note goes back to its old path), and the log of that run in the crew folder. The state shows the write scope its crew has now.",
        state: "undo_write_scope",
      },
      preview: () => previewUndo(host),
      // Never called by the kit for an action with `review`.
      run: () => { throw new CliActionError("needs-review", "an undo is applied in the app", 'Run the command "Undo last run" in Obsidian.'); },
    },
    {
      name: "install-examples",
      description: 'Write the example crews, their agents and the runs view into the crew folder, like the command "Install example crews". '
        + "Only missing files are written; a file that is there stays as it is.",
      writes: true,
      dryRun: true,
      writesTo: { description: "Files under teams/, agents/ and runs/ in the crew folder.", state: "crew_folder" },
      preview: async () => {
        const plan = await host.planExamples();
        return examplesOutcome(host.settings().crewRoot, plan.create, plan.skipped, false);
      },
      run: async () => {
        const done = await host.installExamples().catch((e: unknown) => {
          if (!(e instanceof ExampleInstallError)) throw e;
          throw new CliActionError("failed", `only a part of the example files was written: ${e.message}`, "Call the action again for the rest.", { effect: "created", paths: e.created });
        });
        return examplesOutcome(host.settings().crewRoot, done.created, done.skipped, true);
      },
    },
    {
      name: "abort",
      description: 'Cancel the run that is under way, like the command "Abort current run". Notes it has already written stay; "Undo last run" in the app reverses them. '
        + "The stopped run still writes its log, and a run waiting behind it starts then.",
      writes: true,
      dryRun: true,
      stateOnly: true,
      writesTo: {
        description: "The stopped run writes its log under runs/ in the crew folder; a run waiting behind it writes in the write scope of its crew.",
        state: "crew_folder",
      },
      preview: () => abortOutcome(host, false),
      run: () => abortOutcome(host, true),
    },
  ];
}
