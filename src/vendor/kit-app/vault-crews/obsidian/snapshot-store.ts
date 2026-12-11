// vendored from obsidian-kit@0.149.0, src/apps/vault-crews/obsidian/snapshot-store.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Die Lauf-Ablage der App: der Kit-Baustein `run-snapshot` hinter dem Port `SnapshotStore` des obsidian-freien Kerns. Neue Läufe liegen unter
 *  `<configDir>/plugins/vault-crews/snapshots/by-run/`; die Läufe bis 0.34.0 unter `undo/` liest der Baustein an ihrem Ort (nie umgeschrieben). Der Lauf des Orchestrators
 *  ist über `meta.runId` wiederzufinden, in beiden Ablagen. */
import type { App } from "obsidian";
import { discardRun, listRuns, pruneRuns, startRunSnapshot, type RunHandle, type RunInfo, type RunSnapshotOptions } from "../../../kit-obsidian/run-snapshot";
import { DEFAULT_GFS_POLICY } from "../../../kit/rotation";
import type { SnapshotStore } from "../core/ports";

/** Wie die App ihre Läufe liest und zurückholt. `bareBinaryMoves` wirkt nur beim Zurückholen (Altläufe unter `undo/` mit reinem Zug einer Nicht-UTF-8-Notiz); ein neues `note.move` einer solchen Notiz scheitert beim Sichern. */
export const CREW_RUNS = { pluginId: "vault-crews", legacy: { format: "vault-crews", dir: "undo" }, bareBinaryMoves: true } as const satisfies RunSnapshotOptions;

/** Der jüngste Lauf-Stand zur `runId` des Orchestrators; `null`, wenn es keinen (mehr) gibt. */
export async function findCrewRun(app: App, runId: string): Promise<RunInfo | null> {
  return (await listRuns(app, CREW_RUNS)).runs.find((r) => r.manifest.meta?.runId === runId) ?? null;
}

/** Entfernt den Stand eines Laufs endgültig (`id` aus `listRuns`): nur auf die ausdrückliche Wahl „Lauf verwerfen“. Best effort. Liefert die Byte-Kopien, die der Kit-Baustein dabei stehen ließ (die einzige Kopie von Bytes, die nicht zurückgeschrieben werden konnten). */
export async function discardCrewRun(app: App, id: string): Promise<string[]> {
  try { return (await discardRun(app, { ...CREW_RUNS, id })).kept; } catch { /* bleibt liegen und dünnt aus */ return []; }
}

export class RunSnapshotStore implements SnapshotStore {
  private readonly open = new Map<string, Promise<RunHandle>>();

  constructor(private readonly app: App) {}

  private handle(runId: string, teamId: string, createdAt: number): Promise<RunHandle> {
    let run = this.open.get(runId);
    if (run === undefined) {
      run = startRunSnapshot(this.app, { ...CREW_RUNS, origin: `vault-crews:${teamId}`, meta: { runId, teamId }, now: new Date(createdAt), thin: false });
      this.open.set(runId, run);
      run.catch(() => { this.open.delete(runId); });
    }
    return run;
  }

  async capture(runId: string, teamId: string, createdAt: number, path: string): Promise<void> {
    await (await this.handle(runId, teamId, createdAt)).capture([path]);
  }

  async captureMove(runId: string, teamId: string, createdAt: number, from: string, to: string): Promise<void> {
    const run = await this.handle(runId, teamId, createdAt);
    if (run.manifest().entries.some((e) => e.path === to && e.movedFrom !== undefined)) return; // first-write-wins
    await run.captureMove(from, to);
  }

  /** Aufbewahrung nach Kit-GFS: `keepLast` gilt für den laufenden Tag, ältere Stände laufen je Tag/Woche/Monat aus; der eben abgeschlossene Lauf bleibt immer. */
  async finalize(runId: string, left: ReadonlyMap<string, string | null>, keepLast: number, now: number): Promise<void> {
    const opened = this.open.get(runId);
    this.open.delete(runId);
    const run = opened === undefined ? undefined : await opened;
    await run?.finish(left);
    await pruneRuns(this.app, { ...CREW_RUNS, policy: { ...DEFAULT_GFS_POLICY, today: keepLast }, now: new Date(now), protect: run ? [run.id] : [] });
  }
}
