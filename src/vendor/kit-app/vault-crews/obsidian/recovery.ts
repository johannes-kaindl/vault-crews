// vendored from obsidian-kit@0.166.0, src/apps/vault-crews/obsidian/recovery.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Crash-Recovery (Spec §5.3/§7): beim nächsten Plugin-Load prüft das Plugin die Sperrdatei `runs/run-lock.json` und das `state.json` ihres Laufs.
// Sperre und Zustand haben dieselbe Form wie im Kern (`core/run-files`). Drei Fälle:
//   `running`  – Absturz mitten im Lauf → Dialog mit genau EINER empfohlenen Handlung.
//   `applying` – Absturz beim Anwenden eines wartenden Laufs → derselbe Dialog.
//   `pending`  – Absturz zwischen dem Schreiben des Lauf-Ordners und der Freigabe der Sperre (oder zwischen Klick und `applying`): im Vault ist
//                nichts geschehen, die Sperre wird still freigegeben, der Lauf wartet weiter.
// Ein aktives Lock mit abgeschlossenem `state.json` ist nur ein schlecht getimter Read, kein Absturz.
import { Modal, type App } from "obsidian";
import type { VaultPort } from "../core/ports";
import type { ActionOutcome, RunResult, RunState } from "../core/types";
import { runResultOf } from "../core/run-result";
import { buildRunMd, buildStateJson } from "../core/run-log";
import { t } from "../../../kit/i18n";
import { isPlainObject } from "../../../kit/settings_schema";
import { releaseRunLock } from "../core/run-files";
import { vaultDirname } from "../../../kit/vault-path";

export interface OrphanedRun {
  runId: string;
  runDir: string;
  state: RunState;
}

export type OrphanCheck = { kind: "none" } | { kind: "release"; runId: string } | { kind: "orphan"; run: OrphanedRun };

/**
 * Prüft `<crewRoot>/runs/run-lock.json` + das referenzierte `state.json`. `none` bei fehlender/kaputter Lock-Datei
 * (korrupt → wie der Kern selbst: stiller Übernahme-Fall, kein Dialog), released Lock oder abgeschlossenem `state.json`.
 *
 * Wird beim Plugin-`onload` aufgerufen, also lange NACHDEM der Prozess, der einen früheren Lauf ausgeführt hat, beendet
 * ist: ein aktives Lock heißt dann „auf DIESEM Gerät abgestürzt“, ohne Vergleich der Uhrzeit. Der eine Fehlalarm – ein über
 * Cloud-Sync geteilter Vault, auf zwei Desktops zugleich offen – ist laut Spec §10 Risiko 8 außerhalb des Rahmens und
 * ungefährlich: die Handlung ist ein vom Nutzer bestätigter Klick.
 */
export async function checkOrphanedRun(vault: VaultPort, crewRoot: string): Promise<OrphanCheck> {
  const lockPath = `${crewRoot}/runs/run-lock.json`;
  const none: OrphanCheck = { kind: "none" };
  let lock: unknown;
  try {
    if (!(await vault.exists(lockPath))) return none;
    lock = JSON.parse(await vault.read(lockPath));
  } catch {
    return none;
  }
  if (!isPlainObject(lock) || lock.active === false || typeof lock.runId !== "string") return none;

  const runId = lock.runId;
  const runDir = `${crewRoot}/runs/${runId}`;
  let state: unknown;
  try {
    state = JSON.parse(await vault.read(`${runDir}/state.json`));
  } catch {
    return none;
  }
  if (!isPlainObject(state)) return none;
  if (state.status === "pending") return { kind: "release", runId };
  if (state.status !== "running" && state.status !== "applying") return none;
  return { kind: "orphan", run: { runId, runDir, state: state as unknown as RunState } };
}

/** Die Sperre eines wartenden Laufs still freigeben. Starb der Prozess beim Klick auf Anwenden zwischen den beiden Dateien, steht in `run.md`
 *  schon `applying`; die Liste der wartenden Läufe liest dort, deshalb wird `run.md` zuerst wieder aus `state.json` geschrieben. */
export async function releaseWaitingLock(vault: VaultPort, crewRoot: string, runId: string): Promise<void> {
  const dir = `${crewRoot}/runs/${runId}`;
  try {
    await vault.modify(`${dir}/run.md`, buildRunMd(JSON.parse(await vault.read(`${dir}/state.json`)) as RunState));
  } catch (e) {
    console.error("vault-crews: run.md des wartenden Laufs ließ sich nicht neu schreiben", e);
  }
  await releaseRunLock(vault, crewRoot, runId);
}

export interface RecoveryDeps {
  vault: VaultPort;
  /** Pfade, die der Snapshot dieses Laufs kennt (`findCrewRun`); leer ohne Snapshot. */
  savedPaths(runId: string): Promise<string[]>;
  /** Nur wenn der Snapshot Einträge hat: der Lauf ist dann über „Letzten Lauf rückgängig machen“ erreichbar. */
  onFinished(result: RunResult): void;
}

/**
 * Zeigt den verwaisten Lauf und genau EINE empfohlene Handlung: „Verwaisten Lauf
 * abschließen". Deps (vault) sind injiziert — kein Zugriff auf ein Plugin-Singleton
 * (main.ts konstruiert diese Klasse selbst). Kein git mehr: die Partial-Writes des
 * abgestürzten Laufs liegen im Vault, ihr write-ahead-Snapshot ebenfalls → der Lauf
 * ist über den normalen Undo-Pfad rollbar (postHash=null → ohne Konfliktwarnung).
 */
export class RecoveryModal extends Modal {
  constructor(
    app: App,
    private readonly orphan: OrphanedRun,
    private readonly deps: RecoveryDeps,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: t("recovery.title") });
    const explain = this.orphan.state.status === "applying" ? "recovery.explainApplying" : "recovery.explain";
    contentEl.createEl("p", { text: t(explain, this.orphan.state.teamId) });

    const finishBtn = contentEl.createEl("button", { cls: "mod-cta", text: t("recovery.finish") });
    // `void`: no-floating-promises-konformes Fire-and-forget — addEventListener
    // erwartet einen void-zurückgebenden Listener (dieselbe Konvention, aus der
    // gleichen Erwägung, wie in panel.ts, nur dass finish() hier tatsächlich async ist).
    finishBtn.addEventListener("click", () => { void this.finish(); });
  }

  /** Schließt den verwaisten Lauf ab: run.md/state.json auf 'aborted' schreiben und
   *  das Lock freigeben. Public (statt private), damit main.ts (und diese Tests) den
   *  Effekt direkt auslösen können, ohne eine simulierte DOM-Klick-Zeremonie.
   *
   *  Kein Commit: das Snapshot-Netz (write-ahead beim Applizieren) macht git in der
   *  Recovery überflüssig. Die Partial-Writes des abgestürzten Laufs liegen bereits im
   *  Vault, ihr Pre-Image-Snapshot ebenfalls — der Lauf ist über den normalen Undo-Pfad
   *  rollbar (mit postHash=null, also ohne Konfliktwarnung). Wichtig bleibt nur, dass
   *  BEIDE — run.md UND state.json — den finalen 'aborted'-Status tragen; sonst hinge
   *  state.json für immer auf "running".
   */
  async finish(): Promise<void> {
    const { vault } = this.deps;
    const { runDir, state } = this.orphan;
    let saved: string[] = [];
    try { saved = await this.deps.savedPaths(this.orphan.runId); } catch { /* ohne Snapshot-Liste bleibt das gespeicherte Register */ }

    // Was beim Absturz noch geplant war, hat einen unbekannten Stand (beim Anwenden) oder wurde nie geschrieben (beim Planen).
    const left: ActionOutcome["result"] = state.status === "applying" ? "failed" : "declined";
    const finished: RunState = {
      ...state,
      status: "aborted",
      endedAt: state.endedAt ?? Date.now(),
      // Das Register wird nur je Schritt gespeichert; der Snapshot kennt auch das Geschriebene des abgebrochenen Schritts.
      writeRegister: [...new Set([...state.writeRegister, ...saved])],
      tasks: state.tasks.map((r) => ({
        ...r, outcomes: r.outcomes.map((o) => (o.result === "planned" ? { action: o.action, result: left, reason: t("why.crashed") } : o)),
      })),
    };

    // Log final schreiben + Lock freigeben. Kein Commit — die bereits im Vault liegenden Partial-Writes bleiben stehen.
    await vault.modify(`${runDir}/run.md`, buildRunMd(finished));
    await vault.modify(`${runDir}/state.json`, buildStateJson(finished));
    await releaseRunLock(vault, vaultDirname(vaultDirname(runDir)), this.orphan.runId);
    if (saved.length > 0) this.deps.onFinished({ ...runResultOf(finished), undoable: true });

    this.close();
  }
}
