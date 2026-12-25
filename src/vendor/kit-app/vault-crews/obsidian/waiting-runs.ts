// vendored from obsidian-kit@0.169.0, src/apps/vault-crews/obsidian/waiting-runs.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Die wartenden Läufe im Speicher der App: Liste, Auswahl je Aktion und das Anwenden oder Verwerfen. Gemerkt wird die Auswahl nur hier, nach
 *  einem Neustart ist wieder alles gewählt. Ohne Obsidian testbar: alles Äußere kommt über `WaitingRunsDeps`. */
import { t } from "../../../kit/i18n";
import { errorMessage } from "../../../kit/error-message";
import { shownAs, type ApplyRefusal } from "../core/apply-run";
import type { RunResult } from "../core/types";
import type { WaitingRun } from "../core/waiting-run";

export interface WaitingRunsDeps {
  list(known: ReadonlySet<string>): Promise<{ runs: WaitingRun[]; unreadable: string[] }>;
  apply(runId: string, accepted: ReadonlySet<string>, abort: AbortSignal, shown: ReadonlyMap<string, string>): Promise<RunResult | ApplyRefusal>;
  discard(runId: string): Promise<ApplyRefusal | null>;
  /** Belegt die Lauf-Schlange ohne Lauf; `null`, wenn gerade etwas läuft. */
  hold(): (() => void) | null;
  notice(text: string): void;
  changed(): void;
}

export class WaitingRuns {
  private list: WaitingRun[] = [];
  private lost: string[] = [];
  private readonly unticked = new Set<string>();
  private readonly phases = new Map<string, "queued" | "applying">();
  private aborter: AbortController | null = null;
  private generation = 0;
  private dead = false;

  constructor(private readonly deps: WaitingRunsDeps) {}

  get runs(): readonly WaitingRun[] { return this.list; }
  get unreadable(): readonly string[] { return this.lost; }

  /** `expected`: Läufe, deren Metadaten noch nachlaufen können (eben beendet). Zwei Aufrufe zugleich: der jüngere gilt. */
  async refresh(expected: readonly string[] = []): Promise<void> {
    const mine = ++this.generation;
    const next = await this.deps.list(new Set([...this.list.map((r) => r.runId), ...expected]));
    if (mine !== this.generation || this.dead) return;
    this.list = next.runs;
    this.lost = next.unreadable;
    this.deps.changed();
  }

  hasFor(teamId: string): boolean {
    return this.list.some((r) => r.teamId === teamId);
  }

  /** Vorgabe: jede geplante Aktion ist gewählt. */
  isTicked(runId: string, actionId: string): boolean {
    return !this.unticked.has(`${runId}\n${actionId}`);
  }

  tick(runId: string, actionId: string, on: boolean): void {
    if (this.phase(runId) !== "idle") return;
    if (on) this.unticked.delete(`${runId}\n${actionId}`);
    else this.unticked.add(`${runId}\n${actionId}`);
    this.deps.changed();
  }

  phase(runId: string): "idle" | "queued" | "applying" {
    return this.phases.get(runId) ?? "idle";
  }

  async apply(runId: string): Promise<void> {
    const run = this.list.find((r) => r.runId === runId);
    if (run === undefined || this.dead || this.phase(runId) !== "idle") return;
    const release = this.deps.hold();
    if (release === null) {
      this.deps.notice(t("notice.run.inProgress"));
      return;
    }
    const accepted = new Set(run.actions.filter((a) => a.outcome.result === "planned" && this.isTicked(runId, a.id)).map((a) => a.id));
    const shown = new Map(run.actions.map((a) => [a.id, shownAs(a.outcome)]));
    const aborter = new AbortController();
    this.aborter = aborter;
    await this.busy(runId, async () => {
      const res = await this.deps.apply(runId, accepted, aborter.signal, shown);
      return "refused" in res ? res : null;
    }, () => { this.aborter = null; release(); });
  }

  async discard(runId: string): Promise<void> {
    if (this.dead || this.phase(runId) !== "idle") return;
    await this.busy(runId, () => this.deps.discard(runId), () => {});
  }

  /** Bricht ein laufendes Anwenden ab; Geschriebenes bleibt und ist rückgängig zu machen. */
  abort(): boolean {
    if (this.aborter === null) return false;
    this.aborter.abort();
    return true;
  }

  unload(): void {
    this.abort();
    this.dead = true;
  }

  private async busy(runId: string, work: () => Promise<ApplyRefusal | null>, done: () => void): Promise<void> {
    this.phases.set(runId, "applying");
    this.deps.changed();
    try {
      const refused = await work();
      if (refused !== null) this.deps.notice(refused.message);
    } catch (e) {
      this.deps.notice(errorMessage(e));
    } finally {
      // Erst die Liste neu lesen, dann die Karte freigeben: sonst ließe sich ein entschiedener Lauf noch einmal klicken.
      done();
      try { await this.refresh(); } catch { /* die Liste bleibt stehen */ }
      this.phases.delete(runId);
      if (!this.dead) this.deps.changed();
    }
  }
}
