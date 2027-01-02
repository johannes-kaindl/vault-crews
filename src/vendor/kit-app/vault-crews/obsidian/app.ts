// vendored from obsidian-kit@0.178.1, src/apps/vault-crews/obsidian/app.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Vault Crews — die Verdrahtung der App: Ports, Einstellungen, Texte, Befehle, Lauf-Panel, Crash-Recovery und die Ein-Lauf-Ausführung. Sie entscheidet nichts über den Lauf-Ablauf (das lebt im puren
// Orchestrator, `../core/orchestrator`), sondern baut die Ports genau einmal, hält die Lauf-Schlange und leitet die Ereignisse an Panel, Statusleiste und Notices weiter. Aus vault-crews@0.34.0 `src/main.ts` gehoben (Welle 42).
//
// Reihenfolge in `load` (PROF-OBS-07): registerI18n() + Sprache ZUERST, vor addCommand/addRibbonIcon/addSettingTab — sonst rendern die t()-Aufrufe die Keys.
// Netzwerk nur über die injizierten Transports (nie globales fetch); das Undo-Netz läuft git-frei über den Kit-Lauf `run-snapshot` (app.vault.adapter).
// Regel: `reloadSettings` speichert nicht; die vereinigten `lastRuns` stehen bis zum nächsten eigenen Speichern nur im Speicher.
import { probeModelList } from "../../../kit-obsidian/endpoint-probe";
import { noteName } from "../../../kit/rel-path";
import {
  Notice,
  normalizePath,
  getFrontMatterInfo,
  parseYaml,
  type App,
  type Plugin,
} from "obsidian";
import { getLang, t } from "../../../kit/i18n";
import { initPluginLanguage } from "../../../kit-obsidian/plugin-language";
import { openNote } from "../../../kit-obsidian/open-note";
import { openPluginSettings } from "../../../kit-obsidian/plugin-settings";
import { watchFolder } from "../../../kit-obsidian/watch-folder";
import { normalizeEndpoint } from "../../../kit/endpoint";
import type { ModelContext } from "../../../kit/model-context";
import {
  resolveActiveEndpointConfig,
  type EndpointConfig,
} from "../../../kit/endpoint_config";
import { migrateEndpointSettings } from "../core/endpoint-settings";
import { type EndpointStatus } from "../../../kit/endpoint_diagnostics";
import { mergeSettings } from "../../../kit/settings";
import { sanitizeChoice } from "../../../kit/endpoint-source";
import { DEFAULT_LLM_ENDPOINT_URL, defaultLlmEndpoints } from "../../../kit/llm-settings";
import { VAULT_CREWS_STRINGS_DE as DE, VAULT_CREWS_STRINGS_EN as EN, registerI18n } from "../strings";
import {
  clampNumberSetting,
  DEFAULT_SETTINGS,
  NUMBER_SETTING_MIN,
  SettingsTab,
  type NumberSettingKey,
  type PluginSettings,
  type SettingsHost,
} from "./settings";
import {
  RunPanelView,
  VIEW_TYPE_CREWS,
  type PanelHost,
  type PanelTeam,
  type RunSummary,
} from "./panel";
import { runNoticeText } from "../core/panel-view-model";
import { managerErrorText, resolveLlmConnectionStrings } from "../../../kit-obsidian/llm-connection-strings";
import { RecoveryModal, checkOrphanedRun, releaseWaitingLock } from "./recovery";
import { applyRun, discardRun } from "../core/apply-run";
import { listWaitingRuns } from "../core/waiting-run";
import { WaitingRuns } from "./waiting-runs";
import { touchedNotes, waitingCards, type LiveNotes, type WaitingCardVM } from "../core/preview-view";
import { fnv1a } from "../core/collectors";
import { addOpenSidebarCommand, openSidebarView } from "../../../kit-obsidian/sidebar-view";
import { normalizeVaultDir } from "../../../kit/vault-path";
import { pickItem } from "../../../kit-obsidian/pick-note";
import { revealCrewFolder } from "./reveal-crew-folder";
import { crewsCliActions, crewsCliState, type CrewsCliHost } from "./cli";
import { registerCliActions } from "../../../kit-obsidian/cli-actions";
import { confirmAction } from "../../../kit-obsidian/confirm";
import { startedOver } from "../../../kit-obsidian/external-settings";
import { safeFileName } from "../../../kit-obsidian/safe-file-name";
import { installExampleCrews, planExampleCrews } from "../core/install-examples";
import { findEndpointManager } from "../../../kit-obsidian/endpoint-source";
import { LLM_ENDPOINT_MANAGER_PLUGIN_ID, resolveEndpointSource, type EndpointSourceResult } from "../../../kit/endpoint-source";
import { pluginWaits } from "../../../kit-obsidian/plugin-api";
import { sanitizeRequestSettings, type FamilyId } from "../../../kit/sampling-profiles";
import { adoptUnknownOverrides } from "../../../kit/unknown-overrides";
import { createRequestSession, type RequestSession } from "../../../kit-obsidian/request-session";
import type { RequestSectionState } from "../../../kit-obsidian/request-section";
import { cachedProbe, fetchEndpointContext } from "../../../kit-obsidian/backend-probe";
import { hydrateLocalEndpoints, prepareLocalEndpoints } from "../../../kit-obsidian/endpoint-secrets";
import { createRequestPort } from "./request-port";
import { managerProfile } from "../../../kit/endpoint-source";
import { installFolderHide, type FolderHideHandle } from "../../../kit-obsidian/folder-hide";
import { createStatusBarItem, statusBarEnabled, type StatusBarItemHandle } from "../../../kit-obsidian/status-bar-item";
import { NOTICE_WITH_LINK_MS, showNoticeWithLink } from "./run-notice";
import { ObsidianMetadataPort, ObsidianVaultPort } from "./vault-port";
import { RequestUrlJsonTransport } from "./transports";
import { requestUrlTransport, xhrSseTransport } from "../../../kit-obsidian/chat-transport";
import type { SseTransport } from "../../../kit/chat-client";
import { recordingTransport } from "../../../kit/recording-transport";
import { createCallRecorder, type CallRecorder } from "../core/call-log";
import { CREW_RUNS, RunSnapshotStore, discardCrewRun, findCrewRun } from "./snapshot-store";
import { listRuns, readCheckedRun, restorePathRule, restoreRun, vaultRunIo, type RunInfo, type RunSnapshotIo } from "../../../kit-obsidian/run-snapshot";
import { openRunRestoreModal, restoreRunInteractive } from "../../../kit-obsidian/run-restore-modal";
import { addSnapshotBrowserCommand } from "../../../kit-obsidian/snapshot-browser";
import type { RunRestoreStringsOverride } from "../../../kit-obsidian/snapshot-strings";
import { LocalLlmClient } from "../core/local-llm-client";
import * as EXAMPLES_DE from "../core/example-assets";
import * as EXAMPLES_EN from "../core/example-assets-en";
import { createVaultCrewsApi, type VaultCrewsPluginApi } from "../core/api";
import { kodaFolderOf, libraryFolderOf } from "./koda-folder";
import { crewFileIds, misplacedCrewFile } from "../../../kit/crew-files";
import { checkCrewFile, inspectCrew, runJob } from "../core/crew-run";
import { createRunQueue, queueStatus, type JobOutcome, type RunJob } from "../core/run-queue";
import { acceptsNotes, parseAgentDef, parseTeamDef } from "../core/crew-parser";
import { describeCrewModels } from "../core/model-resolution";
import { dueByInterval } from "../../../kit/time-text";
import { errorMessage } from "../../../kit/error-message";
import { isPlainObject } from "../../../kit/settings_schema";
import { buildDenylist, normalizeVaultPath } from "../core/paths";
import { buildUndoPlan, type UndoPlan, type UndoPreparation } from "../core/undo-plan";
import type { LlmClient, MetadataPort, RunEvent, RunReporter, SnapshotStore, VaultPort } from "../core/ports";
import { realClock, type ClockPort } from "../../../kit/clock";
import type { AgentDef, ErrorKind, LlmTaskDef, RunLimits, RunResult, RunStatus, TaskModel } from "../core/types";
import type { CrewInfo, CrewRunStatus } from "../../../kit/vault-crews-source";
import { isLoopbackHost } from "../../../kit/loopback";

/** Feste V1-Grenzen, die die Settings-UI (bewusst) nicht exponiert. */
const MAX_NOTE_BYTES = 65_536;
/** Platzhalter-Deckel: der Orchestrator ersetzt maxLlmCalls im Preflight per Team
 *  (`llmTasks.length * 2`), BEVOR irgendein Call gezählt wird (parseTeamAndAgents ist
 *  der erste Preflight-Schritt) — dieser Wert gatet also nie einen echten Call, er ist
 *  nur eine defensive Obergrenze für ein pathologisch parse-loses Team. */
const MAX_LLM_CALLS_CEILING = 64;

interface LastRunInfo {
  status: RunStatus;
  when: number;
  runId: string;
  undoable: boolean;
  // Anzeige-Felder für die persistente Verlauf-Karte (optional — Alt-Einträge ohne
  // sie bleiben gültig und fallen im Panel auf 0/null zurück).
  writes?: number;
  durationS?: number;
  errorKind?: ErrorKind | null;
  emptyCollector?: string | null;
  /** Die einzige übergebene Notiz lag außerhalb des `write_scope` (die Karte sagt es). */
  inputOutsideScope?: string;
  /** Das Modell je `llm`-Task des Laufs (Modellanzeige „zuletzt benutzt“); Alt-Einträge ohne Feld bleiben gültig. */
  models?: TaskModel[];
}
type LastRuns = Record<string, LastRunInfo>;

/** Die API-Angaben einer Crew-Datei, die nicht parst. */
const unparsed = (): Pick<TeamListEntry, "valid" | "acceptsNotes" | "writeScope" | "review"> => ({ valid: false, acceptsNotes: false, writeScope: [], review: false });

/** Wartezeit, bis eine Salve von Vault-Ereignissen als eine Aenderung gilt. Kurz genug,
 *  dass das Panel unmittelbar wirkt; lang genug, dass Tippen im Editor nicht jedes Mal
 *  alle Team-Dateien neu liest. */
const CREW_REFRESH_DELAY_MS = 400;

/** Leichte Team-Kopfdaten für Picker + Panel-Liste (id/name/description). Der letzte
 *  Lauf-Status wird erst in getTeams() aus `lastRuns` dazugemischt. */
interface TeamListEntry {
  id: string;
  /** Die Crew-Datei, für „Bearbeiten“. */
  path: string;
  /** Ordner, aus denen die Collector-Tasks lesen; fehlt einer, sagt die Karte es vor dem Start. */
  folders: string[];
  name: string;
  description: string;
  /** Erste Meldung, falls parseTeamDef scheitert — die Zeile bleibt startbar, deutet den
   *  Fehler aber schon in der Liste an, statt ihn erst im Preflight zu zeigen. */
  problem: string | null;
  /** Gesetzt bei `trigger: interval` (Heartbeat), sonst null. */
  intervalMinutes: number | null;
  /** Je `llm`-Task der Crew der Agent (Modell, Denkstufe), für die Modellanzeige im Panel. Leer, wenn die Crew nicht parst oder ein Agent nicht lesbar ist. */
  agents: Array<{ taskId: string; agent: AgentDef }>;
  /** Die Crew-Datei parst; die folgenden drei Angaben gelten nur dann (sonst false/leer). */
  valid: boolean;
  /** Die Crew hat einen Collector `input.notes`. */
  acceptsNotes: boolean;
  writeScope: string[];
  review: boolean;
}

/** Woher ein Lauf aus der Oberfläche kommt; als `caller` steht `vault-crews:<Herkunft>` in Protokoll und Zusammenfassung. */
type RunOrigin = "panel" | "command" | "interval";

export class VaultCrewsApp implements SettingsHost, PanelHost {
  settings!: PluginSettings;

  constructor(readonly plugin: Plugin) {}

  get app(): App { return this.plugin.app; }

  private lastRuns: LastRuns = {};
  private settingTab: SettingsTab | null = null;
  private teamCache: TeamListEntry[] = [];
  // Dateien mit crew-kind:, die flach im crewRoot liegen. Werden nicht geladen — ohne
  // Hinweis sieht das im Panel aus wie ein leerer Vault.
  private strayCount = 0;
  // Sammelt Vault-Events: "modify" feuert bei jedem Speichern, und refreshTeams liest
  // Frontmatter aller Team-Dateien. Ohne Zusammenfassung liefe das bei jedem Tastendruck.

  private vault!: VaultPort;
  private meta!: MetadataPort;
  private snapshot!: SnapshotStore;
  private llm!: LlmClient;
  /** Ergebnis der letzten Quellenwahl gegen den LLM Endpoint Manager — nur dann gesetzt, wenn er
   *  installiert ist. Trägt Familie/Alias des Modells, das der Manager kennt. */
  private managerSource: EndpointSourceResult | null = null;
  /** Anfragen und Abweichungen dieser Sitzung (Abschnitt „Anfrage"); wird nicht gespeichert. */
  readonly requestSession: RequestSession = createRequestSession({ message: (d) => resolveLlmConnectionStrings({ lang: getLang() === "de" ? "de" : "en" }).deviationNotice(d) });
  private readonly requestPort = createRequestPort({
    managerSource: () => this.managerSource,
    probe: (url, model) => cachedProbe(url, model),
    session: this.requestSession,
    familyResolved: (family) => { this.adoptOverrides(family); },
    profile: (model, sentModel) => (this.managerSource?.kind === "manager" ? managerProfile(findEndpointManager(this.app), model, sentModel) : undefined),
  });
  private clock!: ClockPort;

  private statusItem: StatusBarItemHandle | null = null;

  private folderHide: FolderHideHandle | null = null;

  /** Genau ein Lauf gleichzeitig (Spec §6.2): jeder Start, gleich woher, geht durch diese Schlange und bekommt ein Ticket. */
  /** Wie der letzte Lauf der Schlange endete (für den Statusbefehl der CLI); nach einem Neuladen wieder leer. */
  private lastOutcome: CrewRunStatus | null = null;
  private readonly queue = createRunQueue({
    execute: (job, signal, progress) => this.executeJob(job, signal, progress),
    queueClosed: (count, errorKind) => { this.onQueueClosed(count, errorKind); },
    changed: () => { this.refreshQueueDisplay(); this.refreshWaitingDisplay(); },
    now: () => Date.now(),
  });
  /** Läufe mit `review: true`, die auf die Freigabe warten. */
  readonly waiting = new WaitingRuns({
    list: (known) => listWaitingRuns({ vault: this.vault, meta: this.meta, crewRoot: this.settings.crewRoot }, known),
    apply: (runId, accepted, abort, shown) => this.applyWaitingRun(runId, accepted, abort, shown),
    discard: (runId) => discardRun(runId, { vault: this.vault, clock: this.clock, settings: this.applySettings() }),
    hold: () => this.queue.hold(),
    notice: (text) => { new Notice(text); },
    changed: () => { this.showWaitingStatus(); this.refreshWaitingDisplay(); void this.refreshLive(); },
  });
  private markCrewsListed: () => void = () => {};
  /** Erfüllt nach dem ersten Aufbau der Crew-Liste (und beim Entladen): `api.run` wartet darauf. */
  private readonly crewsListed = new Promise<void>((resolve) => { this.markCrewsListed = resolve; });
  /** Die Plugin-API v1 für Nachbar-Plugins (docs/API.md). */
  api?: VaultCrewsPluginApi;

  async load(): Promise<void> {
    registerI18n();
    initPluginLanguage(); // Kit: Obsidian-Sprache lesen (wirft sie, bleibt die bisherige), dann setLang auf dieselbe i18n.ts wie t()

    await this.loadSettings();
    this.initPorts();
    this.api = this.buildApi();

    this.plugin.registerView(VIEW_TYPE_CREWS, (leaf) => new RunPanelView(leaf, this));
    // Ribbon öffnet NUR das Panel — kein Direktstart, kein versehentlicher Lauf (§6.1).
    this.plugin.addRibbonIcon("list-checks", t("cmd.openPanel"), () => {
      void this.activatePanel();
    });
    this.statusItem = createStatusBarItem({ plugin: this.plugin, visible: statusBarEnabled(this.settings.showStatusBar), text: null });

    const settingsTab = new SettingsTab(this.plugin, this);
    this.plugin.addSettingTab(settingsTab);
    this.settingTab = settingsTab;
    this.plugin.register(settingsTab.detachUpdateOnShow);
    this.registerStaticCommands();
    // Die Befehle am Obsidian-CLI (`vault-crews:status` und die Aktionen aus `obsidian/cli.ts`); auf einer App ohne die API geschieht nichts.
    this.queue.onFinished((summary) => { this.lastOutcome = summary.status; });
    const cli = this.cliHost();
    registerCliActions(this.plugin, crewsCliActions(cli), { state: () => crewsCliState(cli) });

    // Team-Liste (dynamische Commands + Panel-Liste) und Crash-Recovery erst nach
    // onLayoutReady, wenn der metadataCache steht (im Test synchron ausgeführt).
    this.app.workspace.onLayoutReady(() => {
      this.applyFolderHide();
      void this.initDeferred();
    });
  }

  unload(): void {
    // KEIN detachLeavesOfType hier (obsidianmd/detach-leaves): Obsidian stellt die
    // Leaf-Position beim nächsten Load selbst wieder her. Einen laufenden Lauf sicher
    // abbrechen — Abbrechen ist immer folgenlos (Spec §6.2). Wartende Übergaben verfallen, offene `wait` antworten `unloaded`.
    this.queue.unload();
    this.waiting.unload();
    this.markCrewsListed();
    this.folderHide?.remove();
    this.folderHide = null;
  }

  /** Versteckt den Crew-Ordner im Explorer oder gibt ihn frei. Kosmetisch: scheitert es,
   *  bleibt der Ordner sichtbar — nie ein Grund, das Laden abzubrechen. Welche
   *  Dokumente das Blatt braucht, weiß das Kit (`folder-hide`). */
  applyFolderHide(): void {
    // Ein spät endender Lauf speichert noch (`onRunFinished`): nach dem Entladen wird nichts mehr eingehängt.
    if (this.queue.unloaded) return;
    const { crewRoot, hideCrewFolder } = this.settings;
    if (this.folderHide !== null) {
      this.folderHide.update(crewRoot, hideCrewFolder);
      return;
    }
    this.folderHide = installFolderHide(
      this.app,
      crewRoot,
      hideCrewFolder,
      (err) => console.error("vault-crews: applyFolderHide failed — crew folder stays visible (cosmetic)", err),
    );
  }

  // ── Settings-Persistenz (SettingsHost) ─────────────────────────────────────

  async loadSettings(): Promise<void> {
    this.readSettings((await this.plugin.loadData()) as Record<string, unknown> | null);
    if (startedOver(this.plugin)) {
      this.settings.runSchedules = false;
      await this.saveSettings();
    }
  }

  /** data.json kam von außen (Sync): derselbe Prüfweg wie beim Start, ohne zu speichern. */
  reloadSettings(data: Record<string, unknown>): void {
    const own = this.lastRuns;
    const crewRoot = this.settings.crewRoot;
    this.readSettings(data);
    // Läufe dieses Geräts fallen nicht hinter einen älteren Stand zurück; je Team gilt der jüngere Lauf, ein Zurücknehmen bleibt.
    for (const [teamId, mine] of Object.entries(own)) {
      const other = this.lastRuns[teamId];
      if (other === undefined || other.when < mine.when) this.lastRuns[teamId] = mine;
      else if (other.runId === mine.runId) this.lastRuns[teamId] = { ...other, undoable: other.undoable && mine.undoable };
    }
    this.applyFolderHide();
    this.statusItem?.setVisible(statusBarEnabled(this.settings.showStatusBar));
    this.settingTab?.update();
    if (this.settings.crewRoot !== crewRoot) {
      void this.refreshTeams().then(() => {
        for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_CREWS)) {
          if (leaf.view instanceof RunPanelView) leaf.view.refreshFromVault();
        }
      }).catch(() => {});
    }
  }

  private readSettings(raw: Record<string, unknown> | null): void {
    // Kein `validateSettings`: das verwirft unbekannte Schlüssel, ein Stand einer neueren Version (Sync) verlöre sie beim nächsten Speichern. Migrationen und Feldprüfer folgen unten.
    this.settings = mergeSettings(DEFAULT_SETTINGS, raw);
    // Alte data.json: Liste roher URL-Strings plus ein globales `defaultModel`. Beides
    // wird hier einmalig hochgezogen — danach trägt jede Zeile ihr eigenes Modell.
    // Der Guard gegen ein handeditiertes, kaputtes Feld sitzt in migrateEndpointSettings.
    this.settings.endpoints = migrateEndpointSettings(
      raw ?? {},
      defaultLlmEndpoints(),
    );
    // `mergeSettings` kopiert JEDES Feld der alten data.json herüber, auch das
    // abgeschaffte `defaultModel`. Ohne diese Zeile bliebe es unbenutzt im Objekt liegen
    // und würde bei jedem Speichern wieder in die Datei geschrieben — ein Feld, dessen
    // Wegfall das CHANGELOG ankündigt, überlebte die Migration. Gefunden vom GUI-Smoke,
    // 409 grüne Tests sahen es nicht (sie prüften die Migrationsfunktion, nicht den
    // Ladepfad). Gleiches Muster wie `lastRuns` weiter unten.
    delete (this.settings as unknown as Record<string, unknown>).defaultModel;
    // Dasselbe für das gestrichene `verboseLogging` (ohne Leser, Welle 22).
    delete (this.settings as unknown as Record<string, unknown>).verboseLogging;
    this.settings.choice = sanitizeChoice(this.settings.choice);
    // Zahlenfelder wie in `setControlValue`: zu kleine Werte (auch 0 und negative aus einer handeditierten oder alten data.json)
    // werden auf die Untergrenze gehoben, Kommazahlen abgeschnitten; NaN, Text, null oder ein fehlender Wert ergeben den Standard.
    for (const key of Object.keys(NUMBER_SETTING_MIN) as NumberSettingKey[]) {
      const stored = raw?.[key];
      this.settings[key] = clampNumberSetting(key, typeof stored === "number" ? stored : undefined, DEFAULT_SETTINGS[key]);
    }
    // Ein Boolean gilt, alles andere (alte data.json ohne den Schlüssel, Müll) fällt auf „an": ein Update schaltet keine Anzeige ab.
    this.settings.showStatusBar = statusBarEnabled(raw?.showStatusBar);
    // Mitschnitt: nur ein echtes `true` schaltet ihn ein (Standard aus; er dupliziert Notiztext in den Lauf-Ordner).
    this.settings.recordCalls = raw?.recordCalls === true;
    this.settings.runSchedules = raw?.runSchedules !== false;
    // Die gespeicherten Anfrage-Einstellungen sind handeditierbar: was die Prüfung nicht besteht,
    // fällt auf das Profil zurück — und wird gemeldet, statt still zu verschwinden.
    const { settings: request, dropped } = sanitizeRequestSettings(raw?.request);
    this.settings.request = request;
    if (dropped.length > 0) {
      new Notice(t("request.dropped", String(dropped.length)));
      console.warn("vault-crews: request settings dropped", dropped);
    }
    this.lastRuns = raw && isPlainObject(raw.lastRuns) ? filterValidLastRuns(raw.lastRuns) : {};
    // lastRuns ist ein eigenes data.json-Feld, nicht Teil von PluginSettings —
    // aus dem Merge-Ergebnis wieder entfernen, damit `settings` sauber bleibt.
    delete (this.settings as unknown as Record<string, unknown>).lastRuns;
    this.normalizeCrewRoot();
  }

  /** Die eine Stelle, die den Crew-Ordner vereinheitlicht (beim Laden und beim Speichern): `_crews/`, `/_crews` und `_crews` sind derselbe
   *  Ordner, und alle Nutzer bauen ihre Pfade aus `settings.crewRoot`. Ein unbrauchbarer Wert (`..`, NUL) bleibt, wie er ist. */
  private normalizeCrewRoot(): void {
    try {
      this.settings.crewRoot = normalizeVaultPath(this.settings.crewRoot);
    } catch {
      // unverändert: ein solcher Ordner trifft keine Crew
    }
  }

  async saveSettings(): Promise<void> {
    this.normalizeCrewRoot();
    await this.plugin.saveData({ ...this.settings, lastRuns: this.lastRuns });
    this.applyFolderHide();
    this.statusItem?.setVisible(statusBarEnabled(this.settings.showStatusBar));
  }

  /** Ephemerer Client statt `this.llm` (PROF-OBS-XX): `this.llm` ist der GETEILTE,
   *  pro-Lauf neu gebaute Client, dessen `base` das Preflight-Failover per setBase()
   *  auf den gerade aktiven Endpoint eines LAUFS umbiegt — nicht auf den hier getesteten.
   *  Ein Test während/nach einem Lauf würde also Endpoint A pingen, aber Endpoint B's
   *  Modell-Liste melden. Der lokale Client bindet ping()+listModels() an DENSELBEN
   *  Endpoint und rührt `this.llm` nie an, kann also nie mit einem Lauf racen. */
  /** Probt EINEN Endpoint (Settings-Zeilen-Editor) und klassifiziert das Ergebnis in
   *  einen benannten Status (`ok`/`refused`/`unknown-host`/`timeout`/`not-an-llm-api`/`unknown`).
   *  Eine eigene Anfrage statt `this.llm` (Kit `probeModelList`): sie kann nie mit einem laufenden Run racen. Der Schlüssel geht mit, die
   *  Antwort zählt nach Status und Form der Modell-Liste. */
  async probeEndpoint(entry: EndpointConfig): Promise<EndpointStatus> {
    if (this.isDenied(entry.url)) return { reachable: false, kind: "unknown", klartext: t("settings.connection.deniedEndpoints.blocked") };
    return (await probeModelList(this.withKey(entry))).status;
  }

  /** Löst den ersten erreichbaren Endpoint auf und listet seine Modelle (Settings-Modell-
   *  Dropdown). Ephemerer Client wie `probeEndpoint`; bei keinem erreichbaren Endpoint
   *  `{ endpoint: null, models: [] }` (die UI fällt dann auf Freitext zurück). */
  /** Modelle GENAU EINES Eintrags — der Kit-Editor fragt je Zeile, nicht global.
   *  Ephemerer Client wie `probeEndpoint`: rührt `this.llm` nie an, kann also nie mit
   *  einem laufenden Run racen. */
  async listModels(entry: EndpointConfig): Promise<string[]> {
    if (this.isDenied(entry.url)) return [];
    const client = this.buildLlmClient();
    client.setEndpoint(this.withKey(entry));
    try {
      return await client.listModels();
    } catch {
      return [];
    }
  }

  /** Kontextlänge unter einer Endpunkt-Zeile (Einstellungen), über dieselbe Kit-Funktion wie der Lauf
   *  (`fetchEndpointContext`, mit dem Schlüssel der Zeile). Zwischengespeichert je (URL, Modell), damit das
   *  Neuzeichnen der Liste nicht jedes Mal fragt; `resetModelContext` leert (Neu laden, Tab schließen). */
  private readonly contextCache = new Map<string, Promise<ModelContext | null>>();

  modelContext(entry: EndpointConfig): Promise<ModelContext | null> {
    if (this.isDenied(entry.url)) return Promise.resolve(null);
    const cfg = this.withKey(entry);
    const key = this.contextKey(cfg);
    let hit = this.contextCache.get(key);
    if (hit === undefined) {
      hit = fetchEndpointContext(cfg.url, cfg.model ?? "", cfg.apiKey, { allowInsecureHttp: cfg.allowInsecureHttp });
      this.contextCache.set(key, hit);
    }
    return hit;
  }

  resetModelContext(entry?: EndpointConfig): void {
    if (entry === undefined) this.contextCache.clear();
    else this.contextCache.delete(this.contextKey(entry));
  }

  private contextKey(cfg: EndpointConfig): string {
    return `${normalizeEndpoint(cfg.url)}\n${cfg.model ?? ""}`;
  }

  /** Die normalisierte URL des ersten erreichbaren Eintrags — für die Rollenzeile im
   *  Editor („aktiv" vs. „Bereitschaft — Platz 2"). */
  async resolveActive(): Promise<string | null> {
    const client = this.buildLlmClient();
    const active = await resolveActiveEndpointConfig(await this.effectiveEndpoints(), (cfg) => client.ping(cfg));
    return active ? normalizeEndpoint(active.url) : null;
  }

  /** Die lokale Liste mit Schlüsseln aus dem Schlüsselbund (`apiKey` nur im Speicher). Migriert beim
   *  ersten Aufruf Klartext-Schlüssel aus `data.json` und speichert die bereinigte Liste. Jede Stelle, die
   *  einen Schlüssel braucht (Ping, Client, Schwärzung von run.md), liest diese Liste, nie `settings.endpoints`. */
  private localEndpoints(): EndpointConfig[] {
    return prepareLocalEndpoints({
      app: this.app, pluginId: this.plugin.manifest.id, list: this.settings.endpoints,
      persist: (list) => { this.settings.endpoints = list; return this.saveSettings(); },
    }).filter((e) => !this.isDenied(e.url));
  }

  /** „Gesperrte Endpunkte werden nie angefragt“ (README) gilt für Lauf UND Einstellungen (Ping, Modell-Liste, Kontextlänge). */
  isDenied(url: string): boolean {
    return this.settings.deniedEndpoints.some((d) => this.denyKey(d) === this.denyKey(url));
  }

  /** Vergleich nach Host, Port und Pfad: Schema, Schreibweise und die Loopback-Namen (`localhost`, `127.0.0.1`, `[::1]`, `0.0.0.0`) umgehen die Sperre nicht. */
  private denyKey(url: string): string {
    const n = normalizeEndpoint(url);
    try {
      const u = new URL(n.includes("://") ? n : `http://${n}`);
      const host = isLoopbackHost(u.hostname) || u.hostname === "0.0.0.0" ? "localhost" : u.hostname;
      return `${host}:${u.port}${u.pathname.replace(/\/+$/, "")}`.toLowerCase();
    } catch {
      return n.toLowerCase();
    }
  }

  /** Eine Zeile der Settings-Liste mit ihrem Schlüssel aus dem Schlüsselbund. */
  private withKey(entry: EndpointConfig): EndpointConfig {
    return hydrateLocalEndpoints(this.app, this.plugin.manifest.id, [entry])[0] ?? entry;
  }

  /** Die Endpunkte, auf denen ein Lauf rechnet. Ist der LLM Endpoint Manager installiert, entscheidet
   *  er (Wahl + Standardmodell, Schluessel aus dem Schluesselbund); ein Fehler dort ergibt eine
   *  LEERE Liste und damit die Verweigerung „kein Endpunkt“ — die eine Wahrheit soll auch die eine
   *  Meldung sein. Ohne Manager bleibt die lokale Liste samt Failover im Orchestrator, außer es ist ein Endpunkt des Managers gewählt:
   *  dann ist die Liste leer, bis der Manager wieder da ist oder die Wahl verworfen wird (so sagen es auch die Einstellungen). */
  async effectiveEndpoints(): Promise<EndpointConfig[]> {
    if (this.endpointsAreLocal()) { this.managerSource = null; return this.localEndpoints(); }
    const r = await this.resolveSource(() => Promise.resolve(true));
    this.managerSource = r;
    if (r.config === null || this.isDenied(r.config.url)) return [];
    return [r.model !== "" ? { ...r.config, model: r.model } : r.config];
  }

  /** Rechnet der nächste Lauf auf der lokalen Liste? Nur ohne Manager und ohne gespeicherte Wahl. */
  private endpointsAreLocal(): boolean {
    return findEndpointManager(this.app) === null && !this.settings.choice.endpointId;
  }

  /** Die Quellenwahl des Kits mit den Regeln dieses Plugins; Lauf und Abschnitt „Anfrage“ fragen dieselbe. */
  private resolveSource(ping: (cfg: EndpointConfig) => Promise<boolean>): Promise<EndpointSourceResult> {
    return resolveEndpointSource(
      {
        manager: findEndpointManager(this.app), local: this.localEndpoints(), capability: "chat", choice: this.settings.choice, caller: "vault-crews", strictChoice: true,
        // Der Manager nennt sein Backend selbst; fehlt es dort, wird der gewählte Endpunkt geprobt.
        backendOf: (cfg) => (this.isDenied(cfg.url) ? Promise.resolve(null) : cachedProbe(cfg.url, cfg.model ?? "", cfg.apiKey, cfg.allowInsecureHttp)),
      },
      ping,
    );
  }

  /** Der Grund, aus dem der Manager keinen Endpunkt liefert (`no-endpoint`, `not-found`, `disabled`, `secret-missing`,
   *  `unreachable`) — nur wenn er wirklich keinen geliefert hat. */
  private managerRefusalReason(): string | null {
    const s = this.managerSource;
    if (s !== null && s.config !== null && this.isDenied(s.config.url)) return "denied";
    return s !== null && s.config === null && s.reason !== undefined ? s.reason : null;
  }

  /** Ist die Familie bekannt, ziehen Überschreibungen unter `unknown` auf sie um und werden gespeichert (Regel: `pure/unknown-overrides`,
   *  wie `createLlmConnection`). Ein Speicherfehler stört den Lauf nicht. */
  private adoptOverrides(family: FamilyId): void {
    const next = adoptUnknownOverrides(this.settings.request, family);
    if (next === null) return;
    this.settings.request = next;
    void this.saveSettings().catch((e: unknown) => { console.warn("vault-crews: could not move request overrides to the model family", e); });
  }

  /** Was der Abschnitt „Anfrage" über Familie, Backend und gesendetes Modell sagt: was der letzte
   *  Lauf (oder `refreshRequestSource`) aufgelöst hat. Vor dem ersten Lauf ist es leer. */
  requestSectionState(): RequestSectionState {
    return this.requestPort.state();
  }

  /** Löst die Quelle auf, mit der der nächste Lauf rechnen würde (Manager, sonst die erste
   *  erreichbare Zeile der lokalen Liste), und hält Familie/Backend für den Abschnitt „Anfrage"
   *  fest — sonst bliebe er bis zum ersten Lauf leer. Wirft nie. */
  async refreshRequestSource(): Promise<void> {
    try {
      const client = this.buildLlmClient();
      const r = await this.resolveSource((cfg) => (this.isDenied(cfg.url) ? Promise.resolve(false) : client.ping(cfg)));
      this.managerSource = r.kind === "manager" ? r : null;
      if (r.config !== null) this.requestPort.seed(r);
    } catch { /* best effort: der Abschnitt zeigt dann „unbekannt" */ }
  }

  // ── Port-Verdrahtung (genau einmal) ───────────────────────────────────────

  private initPorts(): void {
    this.vault = new ObsidianVaultPort(this.app);
    this.meta = new ObsidianMetadataPort(this.app);
    this.snapshot = new RunSnapshotStore(this.app);
    this.clock = realClock;
    this.llm = this.buildLlmClient();
  }

  /** Baut den LlmClient frisch aus den AKTUELLEN Settings (Endpoint + Timeouts).
   *  initPorts() ruft dies einmalig beim Laden; executeRunFor() ruft es zusätzlich am
   *  Start JEDES Laufs, damit Endpoint-/Timeout-Änderungen aus den Settings ohne
   *  Plugin-Reload wirksam werden — sonst bleibt der zur onload-Zeit gebaute Client
   *  (mit toten Timeouts, s. RunDeps.settings.limits.callTimeoutMs/stallTimeoutMs, die
   *  nirgends mehr gelesen werden) für die gesamte Session eingefroren. */
  private buildLlmClient(callLog?: CallRecorder): LocalLlmClient {
    const first = this.localEndpoints()[0] ?? { url: DEFAULT_LLM_ENDPOINT_URL };
    // Mitschnitt: beide Chat-Transporte (Stream und Fallback ohne Stream) um den `recordingTransport` legen, nur für Läufe und nur wenn eingeschaltet.
    // ping, listModels und modelInfo laufen über den JSON-Transport und werden nicht mitgeschnitten.
    const record = (inner: SseTransport): SseTransport => (callLog === undefined ? inner : recordingTransport(inner, (x) => { callLog.accept(x); }));
    return new LocalLlmClient(
      first,
      { transport: record(xhrSseTransport), fallbackTransport: record(requestUrlTransport) },
      new RequestUrlJsonTransport(),
      fetchEndpointContext,
      this.clock,
      { callTimeoutMs: this.settings.callTimeoutS * 1000, stallTimeoutMs: this.settings.stallTimeoutS * 1000 },
    );
  }

  private buildLimits(): RunLimits {
    return {
      maxWrites: this.settings.maxWrites,
      maxLlmCalls: MAX_LLM_CALLS_CEILING,
      wallClockMs: this.settings.wallClockMinutes * 60_000,
      maxNoteBytes: MAX_NOTE_BYTES,
      callTimeoutMs: this.settings.callTimeoutS * 1000,
      stallTimeoutMs: this.settings.stallTimeoutS * 1000,
    };
  }

  // ── Commands (§6.1) ────────────────────────────────────────────────────────

  private registerStaticCommands(): void {
    this.plugin.addCommand({ id: "run-crew", name: t("cmd.runCrew"), callback: () => { this.openTeamPicker(); } });
    this.plugin.addCommand({ id: "abort-current-run", name: t("cmd.abortRun"), callback: () => { this.abortCurrentRun(); } });
    this.plugin.addCommand({ id: "undo-last-run", name: t("cmd.undoLastRun"), callback: () => { this.undoLastRun(); } });
    this.registerSnapshotBrowser();
    addOpenSidebarCommand(this.plugin, { id: "open-crews-panel", lang: getLang(), open: () => { void this.activatePanel(); } });
    this.plugin.addCommand({ id: "open-last-run-log", name: t("cmd.openLastRunLog"), callback: () => { this.openLog(); } });
    this.plugin.addCommand({ id: "show-crew-folder", name: t("cmd.showCrewFolder"), callback: () => { this.showCrewFolder(); } });
    this.plugin.addCommand({ id: "install-example-crews", name: t("cmd.installExamples"), callback: () => { void this.installExamples(); } });
  }

  private showCrewFolder(): void {
    const result = revealCrewFolder(this.app, this.settings.crewRoot, this.settings.hideCrewFolder);
    if (result === "revealed") return;
    const key = { hidden: "notice.crewFolder.hidden", missing: "notice.crewFolder.missing", "no-explorer": "notice.crewFolder.noExplorer" } as const;
    new Notice(t(key[result]));
  }

  /** Dynamische Per-Team-Commands mit stabiler ID aus dem Datei-Slug (§6.1,
   *  hotkey-fähig). Re-Registrierung derselben ID ist in Obsidian idempotent
   *  (app.commands.addCommand keyt auf die ID). */
  private registerTeamCommands(): void {
    for (const team of this.teamCache) {
      this.plugin.addCommand({
        id: `run-crew:${team.id}`,
        name: t("cmd.runCrewNamed", team.name),
        callback: () => { this.runCrew(team.id, "command"); },
      });
    }
  }

  /** Vom Aufbau der Crew-Liste bis zum Ende der Absturz-Erkennung: Klick und Befehl starten nichts (die Plugin-API wartet ohnehin auf `ready`). */
  private checkingRecovery = false;

  private async initDeferred(): Promise<void> {
    try {
      try {
        await this.refreshTeams();
      } finally {
        // Die Absturz-Erkennung läuft, BEVOR ein Lauf startet: er schriebe sonst die Sperre, die sie gerade liest. Die Belegung hält auch das Rückgängig an.
        const release = this.queue.hold();
        this.checkingRecovery = true;
        await this.checkRecovery().catch(() => undefined);
        this.checkingRecovery = false;
        release?.();
        // Vor dem Takt: eine Crew, von der ein Lauf wartet, startet nicht von selbst.
        await this.waiting.refresh().catch(() => undefined);
        this.markCrewsListed();
      }
      this.registerTeamCommands();
      this.registerCrewWatcher();
      this.registerHeartbeat();
    } catch {
      // Best-effort Hintergrund-Init: bei einem Fehler bleibt die Team-Liste leer,
      // ein Reload versucht es erneut. Kein UI-Lärm.
    }
  }

  // ── Heartbeat (`trigger: interval`) ─────────────────────────────────────────

  private heartbeatLastStart = new Map<string, number>();

  /** Minütlicher Takt. Ein fälliger Lauf geht durch denselben Startweg wie ein Klick:
   *  ist gerade etwas aktiv, fällt der Takt still aus (kein Rückstau, keine Notice). Der
   *  erste Takt zählt ab dem Plugin-Start, es läuft nie sofort beim Laden. */
  private registerHeartbeat(): void {
    this.plugin.registerInterval(window.setInterval(() => { this.heartbeatTick(Date.now()); }, 60_000));
  }

  heartbeatTick(now: number): void {
    // Ausgeschaltet zählt keine Frist weiter, sonst liefe beim Einschalten sofort alles, was inzwischen fällig war.
    if (!this.settings.runSchedules) { this.heartbeatLastStart.clear(); return; }
    const teams = this.teamCache.flatMap((tm) =>
      tm.intervalMinutes !== null && tm.problem === null ? [{ id: tm.id, intervalMinutes: tm.intervalMinutes }] : []);
    for (const id of dueByInterval(teams, this.heartbeatLastStart, now)) {
      // Auch ein übersprungener Takt setzt den Anfang neu: kein Rückstau, der nach dem Lauf nachholt.
      this.heartbeatLastStart.set(id, now);
      if (this.queue.isBusy() || this.waiting.hasFor(id)) continue;
      this.runCrew(id, "interval");
    }
  }

  // ── Run-Ausführung (ein Startweg: Schlange mit Tickets) ────────────────────

  /** PanelHost.runCrew, Befehle und Takt: startet sofort oder gar nicht (nur die Plugin-API reiht ein). Läuft schon ein Lauf, genau eine
   *  Notice. Eine Crew mit `input.notes` bekommt die offene Markdown-Notiz; ohne eine solche ein Hinweis und kein Start. */
  runCrew(teamId: string, origin: RunOrigin = "panel"): void {
    if (this.checkingRecovery) {
      new Notice(t("notice.run.checkingRecovery"));
      return;
    }
    if (this.queue.isBusy()) {
      new Notice(t("notice.run.inProgress"));
      return;
    }
    let notes: string[] = [];
    if (this.teamCache.find((tm) => tm.id === teamId)?.acceptsNotes === true) {
      const file = this.app.workspace.getActiveFile();
      if (file === null || file.extension.toLowerCase() !== "md") {
        new Notice(t("notice.run.needsActiveNote", this.teamName(teamId)));
        return;
      }
      notes = [file.path];
    }
    this.queue.startNow({ crewId: teamId, caller: `vault-crews:${origin}`, notes });
  }

  private async executeJob(job: RunJob, signal: AbortSignal, progress: (taskIndex: number, taskTotal: number) => void): Promise<JobOutcome> {
    let finished = false;
    try {
      // Frischen Client pro Lauf bauen (Endpoint + Timeouts aus den aktuellen Settings,
      // nicht dem onload-Zeitpunkt) — kombiniert mit setBase() im Preflight-Failover
      // wirken Settings-Änderungen so ohne Plugin-Reload.
      // Mitschnitt je Modellaufruf (Einstellung, Standard aus): der Puffer gehört diesem Lauf; der Orchestrator schreibt aus ihm.
      const callLog = this.settings.recordCalls ? createCallRecorder() : undefined;
      this.llm = this.buildLlmClient(callLog);
      const reporter: RunReporter = {
        emit: (e) => {
          if (e.type === "runFinished") finished = true;
          this.onRunEvent(job.crewId, e);
        },
      };
      const endpoints = await this.effectiveEndpoints();
      const hint = this.managerReasonText();
      return await runJob(job, signal, progress, {
        vault: this.vault,
        kodaFolder: () => kodaFolderOf(this.app),
        libraryFolder: () => libraryFolderOf(this.app),
        meta: this.meta,
        llm: this.llm,
        request: this.requestPort.port,
        snapshot: this.snapshot,
        clock: this.clock,
        reporter,
        settings: {
          crewRoot: this.settings.crewRoot,
          configDir: this.app.vault.configDir,
          endpoints,
          ...(hint !== null ? { endpointHint: hint } : {}),
          deniedEndpoints: this.settings.deniedEndpoints,
          limits: this.buildLimits(),
          undoHistoryDepth: this.settings.undoHistoryDepth,
          request: this.settings.request,
        },
        ...(callLog !== undefined ? { callLog } : {}),
        // Dateinamen aus Modellvorschlag (note.create) durch die Namensrichtlinie: erst die API des Plugins filename-sanitizer, sonst die Kit-Regeln.
        safeName: (segment) => safeFileName(this.app, segment, { caller: "vault-crews" }).name,
      });
    } catch {
      // executeRun fängt intern und emittiert runFinished selbst; ein hartes Throw ist
      // ein unerwarteter Programmierfehler — dann trotzdem genau EINE Notice.
      if (!finished) {
        this.statusItem?.set(null);
        new Notice(t("notice.run.failed", this.teamName(job.crewId), t("notice.errorKind.io")));
      }
      return { runId: null, status: "failed", writes: 0, planned: 0, errorKind: "io", durationS: 0 };
    }
  }

  /** Eine Verweigerung, die jeden Lauf trifft, hat die wartenden Übergaben geschlossen: eine Meldung für alle. */
  private onQueueClosed(count: number, errorKind: string): void {
    const manager = errorKind === "endpoint_unreachable" ? this.managerReasonText() : null;
    const reason = errorKind === "io" ? t("notice.queue.lock") : manager ?? t(`notice.errorKind.${errorKind}`);
    new Notice(t("notice.queue.closed", count, reason), NOTICE_WITH_LINK_MS);
  }

  private refreshQueueDisplay(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_CREWS)) {
      if (leaf.view instanceof RunPanelView) leaf.view.refreshQueue();
    }
  }

  // ── Wartende Läufe ─────────────────────────────────────────────────────────

  private applySettings(): { crewRoot: string; configDir: string; limits: RunLimits; undoHistoryDepth: number; redactKeys: (string | undefined)[] } {
    // Die Schlüssel für die Schwärzung kommen aus den lokal gespeicherten Endpunkten: das Anwenden fragt weder den Endpunkt-Manager noch das Netz.
    return {
      crewRoot: this.settings.crewRoot, configDir: this.app.vault.configDir, limits: this.buildLimits(),
      undoHistoryDepth: this.settings.undoHistoryDepth, redactKeys: this.settings.endpoints.map((e) => e.apiKey),
    };
  }

  private applyWaitingRun(runId: string, accepted: ReadonlySet<string>, abort: AbortSignal, shown: ReadonlyMap<string, string>): ReturnType<typeof applyRun> {
    const teamId = this.waiting.runs.find((r) => r.runId === runId)?.teamId ?? "";
    return applyRun(runId, accepted, {
      vault: this.vault, meta: this.meta, snapshot: this.snapshot, clock: this.clock, abort,
      reporter: { emit: (e) => { this.onRunEvent(teamId, e); } },
      settings: this.applySettings(),
      kodaFolder: () => kodaFolderOf(this.app),
        libraryFolder: () => libraryFolderOf(this.app),
      safeName: (segment) => safeFileName(this.app, segment, { caller: "vault-crews" }).name,
    }, shown);
  }

  /** Während eines Laufs zeigt die Statusleiste dessen Schritt, danach die Zahl der wartenden Läufe (ohne welche: nichts). */
  private showWaitingStatus(runEnded = false): void {
    if (!runEnded && this.queue.status().running !== null) return;
    const n = this.waiting.runs.length;
    this.statusItem?.set(n === 0 ? null : t("status.waiting", n));
  }

  private refreshWaitingDisplay(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_CREWS)) {
      if (leaf.view instanceof RunPanelView) leaf.view.refreshWaiting();
    }
  }

  /** Der Stand der Notizen, die wartende Läufe berühren; die Karten lesen ihn synchron. */
  private live: LiveNotes = new Map();
  private liveGeneration = 0;

  private async refreshLive(): Promise<void> {
    const mine = ++this.liveGeneration;
    const next = new Map<string, { text: string | null; hash: string | null; frontmatter: Record<string, unknown> | null }>();
    for (const path of new Set(this.waiting.runs.flatMap((r) => touchedNotes(r)))) {
      try {
        const text = (await this.vault.exists(path)) ? await this.vault.read(path) : null;
        next.set(path, { text, hash: text === null ? null : fnv1a(text), frontmatter: text === null ? null : await this.meta.getFrontmatter(path) });
      } catch { /* ohne Stand sperrt die Karte nichts, das Anwenden prüft selbst */ }
    }
    if (mine !== this.liveGeneration) return;
    this.live = next;
    this.refreshWaitingDisplay();
  }

  getWaitingCards(): WaitingCardVM[] {
    return waitingCards(this.waiting.runs, {
      teamName: (id) => this.teamName(id),
      crewProblem: (id) => {
        const team = this.teamCache.find((x) => x.id === id);
        if (team === undefined) return t("apply.crewMissing", id);
        return team.problem === null ? null : t("apply.crewInvalid", team.problem);
      },
      nowMs: Date.now(), busy: this.queue.isBusy(), live: this.live,
      ticked: (runId, actionId) => this.waiting.isTicked(runId, actionId),
      phase: (runId) => this.waiting.phase(runId),
    });
  }

  getUnreadableRuns(): readonly string[] { return this.waiting.unreadable; }

  tickWaiting(runId: string, actionId: string, on: boolean): void { this.waiting.tick(runId, actionId, on); }

  tickAllWaiting(runId: string, on: boolean): void {
    for (const a of this.waiting.runs.find((r) => r.runId === runId)?.actions ?? []) this.waiting.tick(runId, a.id, on);
  }

  applyWaiting(runId: string): void { void this.waiting.apply(runId); }

  discardWaiting(runId: string): void { void this.waiting.discard(runId); }

  /** Die betroffene Notiz; gibt es sie noch nicht (Anlegen), das Protokoll des Laufs. */
  openWaitingTarget(runId: string, actionId: string): void {
    const outcome = this.waiting.runs.find((r) => r.runId === runId)?.actions.find((a) => a.id === actionId)?.outcome;
    if (outcome === undefined) return;
    void openNote(this.app, normalizePath(outcome.resolved?.path ?? outcome.action.path)).then((opened) => { if (!opened.ok) this.openRunLog(runId); });
  }

  openRunLog(runId: string): void {
    void openNote(this.app, normalizePath(`${this.settings.crewRoot}/runs/${runId}/run.md`)).then((opened) => { if (!opened.ok) new Notice(t("notice.run.noLastRun")); });
  }

  getQueuedCount(): number {
    return this.queue.status().queued;
  }

  // ── Plugin-API v1 ──────────────────────────────────────────────────────────

  private buildApi(): VaultCrewsPluginApi {
    return createVaultCrewsApi({
      queue: this.queue,
      listCrews: () => this.teamCache.map((tm): CrewInfo => ({
        id: tm.id, name: tm.name, description: tm.description, acceptsNotes: tm.acceptsNotes, writeScope: [...tm.writeScope], review: tm.review, valid: tm.valid,
      })),
      ready: () => this.crewsListed,
      inspectCrew: (crewId) => inspectCrew(crewId, {
        meta: this.meta, crewRoot: this.settings.crewRoot, denylist: buildDenylist(this.app.vault.configDir, this.settings.crewRoot), maxima: this.buildLimits(),
      }),
      folders: () => ({ crewRoot: this.settings.crewRoot, configDir: this.app.vault.configDir }),
      checkCrewFile: (kind, path, content) => {
        const info = getFrontMatterInfo(content);
        let parsed: unknown = null;
        try {
          if (info.exists) parsed = parseYaml(info.frontmatter);
        } catch (e) {
          return Promise.resolve([t("crew.yaml", path, errorMessage(e))]);
        }
        return checkCrewFile(kind, path, isPlainObject(parsed) ? parsed : null, info.exists ? content.slice(info.contentStart) : content, {
          meta: this.meta, crewRoot: this.settings.crewRoot, denylist: buildDenylist(this.app.vault.configDir, this.settings.crewRoot), maxima: this.buildLimits(),
        });
      },
      crewTemplate: (kind, lang) => {
        if (kind === "agent") return lang === "de" ? EXAMPLES_DE.BRIEFING_AUTOR_AGENT : EXAMPLES_EN.BRIEFING_AUTHOR_AGENT;
        return lang === "de" ? EXAMPLES_DE.DAILY_BRIEFING_TEAM : EXAMPLES_EN.DAILY_BRIEFING_TEAM;
      },
      errorText: (errorKind, lang) => (lang === "de" ? DE : EN)[`notice.errorKind.${errorKind}`] ?? errorKind,
    });
  }

  // ── Obsidian-CLI ───────────────────────────────────────────────────────────

  private cliHost(): CrewsCliHost {
    let listed = false;
    void this.crewsListed.then(() => { listed = true; });
    return {
      settings: () => this.settings,
      crewsListed: () => listed,
      crewsReady: () => this.crewsListed,
      listCrews: () => this.api?.list() ?? [],
      strayCrewFiles: () => this.getStrayCrewCount(),
      queueStatus: () => queueStatus(this.queue),
      waitingRuns: () => this.waiting.runs.length,
      lastRun: () => {
        const recent = this.mostRecentRun();
        const summary = this.getLastRunSummary();
        return recent === null || summary === null ? null : { ...summary, crewId: recent.teamId };
      },
      fileExists: (path) => this.vault.exists(path),
      lastOutcome: () => this.lastOutcome,
      startRun: async (crewId, notes) => {
        const api = this.api;
        if (!api) return { error: "unloaded", message: "Vault Crews was unloaded." };
        return api.run(crewId, { caller: "cli", notes });
      },
      errorText: (errorKind) => EN[`notice.errorKind.${errorKind}`] ?? errorKind,
      prepareUndo: () => this.prepareUndo(),
      abortRunning: () => this.queue.abortRunning(),
      planExamples: async () => {
        const plan = await planExampleCrews(this.vault, this.settings.crewRoot, getLang());
        return { create: plan.create.map((f) => f.path), skipped: plan.skipped };
      },
      installExamples: () => this.writeExamples(),
    };
  }

  /** Reporter-Senke: jedes Event an eine offene Panel-View spiegeln, die Statusbar
   *  aus den Task-Events treiben und beim Lauf-Ende genau EINE Notice zeigen +
   *  lastRuns persistieren. */
  private onRunEvent(teamId: string, e: RunEvent): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_CREWS)) {
      if (leaf.view instanceof RunPanelView) leaf.view.handleEvent(e);
    }
    if (e.type === "taskStarted") {
      this.statusItem?.set(`⚙ ${e.index}/${e.total}`);
    } else if (e.type === "runFinished") {
      this.showWaitingStatus(true);
      this.onRunFinished(teamId, e.result);
    }
  }

  private onRunFinished(teamId: string, result: RunResult): void {
    if (result.status === "pending") {
      // Nichts ist geschrieben: `lastRuns` bleibt, der Rückgängig-Zeiger steht weiter auf dem Vorläufer.
      showNoticeWithLink(runNoticeText(this.teamName(teamId), result), t("notice.run.openPreview"), () => { void this.activatePanel(); });
      if (result.alwaysOnThinker) new Notice(t("notice.run.alwaysOnThinker"));
      void this.waiting.refresh([result.runId]).catch(() => undefined);
      return;
    }
    this.showRunNotice(teamId, result);
    if (result.alwaysOnThinker) new Notice(t("notice.run.alwaysOnThinker"));
    this.lastRuns[teamId] = {
      status: result.status,
      when: this.clock.now(),
      runId: result.runId,
      undoable: result.undoable,
      writes: result.writes,
      durationS: result.durationS,
      errorKind: result.errorKind,
      emptyCollector: result.emptyCollector ?? null,
      ...(result.inputOutsideScope !== undefined ? { inputOutsideScope: result.inputOutsideScope } : {}),
      ...(result.models !== undefined ? { models: result.models.map((m) => ({ ...m })) } : {}),
    };
    void this.saveSettings();
  }

  /** Notice nach dem Lauf, mit Klick-Weg zum Protokoll (run.md) dieses Laufs — ohne den
   *  sieht „0 Dateien“ gleich aus, egal ob die Quelle leer war oder das Modell schwieg. */
  private showRunNotice(teamId: string, result: RunResult): void {
    const text = runNoticeText(this.teamName(teamId), result, this.managerReasonText());
    showNoticeWithLink(text, t("notice.run.openLog"), () => { this.openCrewLog(teamId); });
  }

  /** Der Grund des LLM Endpoint Managers für „kein Endpunkt“ als Satz, oder null ohne Grund. */
  private managerReasonText(): string | null {
    const reason = this.managerRefusalReason();
    if (reason === "denied") return t("settings.connection.deniedEndpoints.blocked");
    // Der Kit-Text zu `unreachable` („antwortet nicht“) schickte zum Schlüsselbund; hier ist der Manager gar nicht da.
    if (reason === "unreachable" && findEndpointManager(this.app) === null) return t("run.choiceNoManager");
    const strings = resolveLlmConnectionStrings({ lang: getLang() === "de" ? "de" : "en" });
    if (reason === "unreachable" && pluginWaits(this.app, LLM_ENDPOINT_MANAGER_PLUGIN_ID)) return strings.endpointSource.managerWaits ?? null;
    return reason ? managerErrorText(strings, reason) : null;
  }

  // ── PanelHost ──────────────────────────────────────────────────────────────

  getTeams(): PanelTeam[] {
    return this.teamCache.map((tm) => {
      const info = this.lastRuns[tm.id];
      return {
        id: tm.id,
        name: tm.name,
        description: tm.description,
        lastRun: info ? { status: info.status, when: info.when, errorKind: info.errorKind ?? null, emptyCollector: info.writes === 0 ? info.emptyCollector ?? null : null, ...(info.models !== undefined ? { models: info.models } : {}) } : null,
        problem: tm.problem ?? this.missingFolder(tm.folders),
        models: describeCrewModels(tm.agents, this.panelFallbackModel(), null),
      };
    });
  }

  /** Bei jedem Zeichnen geprüft, nicht beim Lesen der Crew: der Ordner kann seither angelegt worden sein. */
  private missingFolder(folders: readonly string[] = []): string | null {
    const missing = folders.find((f) => f !== "/" && this.app.vault.getFolderByPath(f) === null);
    return missing === undefined ? null : t("crew.folderMissing", missing);
  }

  editCrew(teamId: string): void {
    const path = this.teamCache.find((tm) => tm.id === teamId)?.path;
    if (path === undefined) return;
    void openNote(this.app, path).then((opened) => { if (!opened.ok) new Notice(t("notice.file.gone", path)); });
  }

  /** Das Modell der Endpunkt-Zeile, wie die Modellanzeige es nennt. Das Panel pingt nie: welcher Endpunkt beim Start aktiv ist, steht erst dort fest.
   *  Ohne Manager ist es die Zeile, die zuerst antworten würde (die erste nicht gesperrte); mit Manager das Modell, das er beim letzten Auflösen
   *  geliefert hat, vor dem ersten Auflösen null (er entscheidet beim Start). Ein gewählter Endpunkt zählt auch ohne Manager zu diesem Fall. */
  private panelFallbackModel(): string | null {
    if (!this.endpointsAreLocal()) return this.managerSource?.model ?? null;
    return this.settings.endpoints.find((e) => !this.isDenied(e.url))?.model?.trim() ?? "";
  }

  openSettings(): void {
    if (!openPluginSettings(this.app, this.plugin.manifest.id)) new Notice(t("notice.settingsUnavailable"));
  }

  getStrayCrewCount(): number {
    return this.strayCount;
  }

  abortCurrentRun(): void {
    if (!this.queue.abortRunning() && !this.waiting.abort()) new Notice(t("notice.run.noActiveRun"));
  }

  undoLastRun(): void {
    void this.startUndo();
  }

  /** Anzeigefertiges Futter für die persistente Verlauf-Karte (Panel Verlauf-Tab): der
   *  global jüngste Lauf. Liest ausschließlich aus `lastRuns` (sync) — die Anzeige-Felder
   *  writes/durationS/errorKind wurden bei runFinished mitpersistiert. */
  getLastRunSummary(): RunSummary | null {
    const recent = this.mostRecentRun();
    if (recent === null) return null;
    return {
      teamName: this.teamName(recent.teamId),
      status: recent.info.status,
      runId: recent.info.runId,
      undoable: recent.info.undoable,
      when: recent.info.when,
      writes: recent.info.writes ?? 0,
      durationS: recent.info.durationS ?? 0,
      errorKind: recent.info.errorKind ?? null,
      emptyCollector: recent.info.emptyCollector ?? null,
      ...(recent.info.inputOutsideScope !== undefined ? { inputOutsideScope: recent.info.inputOutsideScope } : {}),
    };
  }

  /** Öffnet die run.md des letzten Laufs EINER Crew (Klick auf eine Verlauf-Zeile) —
   *  Verallgemeinerung von openLastRunLog, das implizit den global jüngsten nimmt. */
  /** Zeile der Ergebnis-Karte. Die Ansicht selbst bleibt stehen; Strg oder Cmd öffnet in einem neuen Tab. */
  openResultNote(path: string, ev: MouseEvent): void {
    // Genau diese Datei oder keine: ein Linkname fände sonst eine gleichnamige in einem anderen Ordner.
    const file = this.app.vault.getFileByPath(path);
    if (file === null) { new Notice(t("notice.file.gone", path)); return; }
    void openNote(this.app, file, { event: ev }).then((opened) => { if (!opened.ok) new Notice(t("notice.file.gone", path)); });
  }

  openCrewLog(teamId: string): void {
    void this.openCrewLogFor(teamId);
  }

  private async openCrewLogFor(teamId: string): Promise<void> {
    const info = this.lastRuns[teamId];
    if (info === undefined) {
      new Notice(t("notice.run.noLastRun"));
      return;
    }
    const path = normalizePath(`${this.settings.crewRoot}/runs/${info.runId}/run.md`);
    const opened = await openNote(this.app, path);
    if (!opened.ok) new Notice(t("notice.run.noLastRun"));
  }

  /** Ein Einstieg für „Log öffnen" (ok) UND „Fehlerstelle ansehen" (Fehler): öffnet
   *  in beiden Fällen die run.md des jüngsten Laufs (§6.2). Präzise Sprungnavigation an
   *  den fehlgeschlagenen Task ist optional und hier bewusst nicht implementiert. */
  openLog(): void {
    void this.openLastRunLog();
  }

  // ── Team-Liste + Recovery ──────────────────────────────────────────────────

  private async refreshTeams(): Promise<void> {
    this.teamCache = await this.loadTeamList();
    this.strayCount = await this.countStrayCrewFiles();
  }

  /** Markdown-Dateien mit `crew-kind:`, die DIREKT im crewRoot liegen. Das Plugin liest
   *  Crews nur aus `teams/` und `agents/`; eine flach abgelegte Datei wird ignoriert, und
   *  das Panel meldete bisher „Noch keine Crews" — dasselbe wie bei leerem Vault. */
  private async countStrayCrewFiles(): Promise<number> {
    const root = normalizeVaultDir(this.settings.crewRoot.trim());
    if (root === "") return 0;
    let paths: string[] = [];
    try {
      paths = await this.meta.listMarkdownFiles(root);
    } catch {
      return 0;
    }
    // Direkt darunter heisst: nach dem Praefix folgt kein weiterer Schraegstrich.
    const flat = paths.filter((p) => !p.slice(root.length + 1).includes("/"));
    let n = 0;
    for (const path of flat) {
      try {
        const fm = await this.meta.getFrontmatter(path);
        if (fm !== null && typeof fm["crew-kind"] === "string") n += 1;
      } catch {
        // unlesbare Datei zaehlt nicht — ein Hinweis auf etwas Ungewisses hilft niemandem
      }
    }
    return n;
  }

  /** Haelt das Panel aktuell, wenn eine Crew-Datei dazukommt, umbenannt oder geloescht wird.
   *  Vorher baute das Panel seine Liste nur beim Oeffnen: wer eine Crew anlegte und
   *  hinsah, musste es schliessen und wieder oeffnen, um sie zu sehen. Kit `watchFolder`: der Ordner wird je Ereignis
   *  aus der Einstellung gelesen, ein leerer Crew-Ordner enthält nichts (kein Wurzel-Watcher aus einem Tippfehler), eine
   *  Salve (`modify` feuert bei jedem Speichern) gibt einen Neuaufbau, und beim Entladen fällt ein wartender weg. */
  private registerCrewWatcher(): void {
    watchFolder(this.app, this.plugin, { folder: "", root: true, events: ["create", "modify", "delete", "rename", "changed"], delayMs: CREW_REFRESH_DELAY_MS }, (changes) => {
      const touched = new Set(this.waiting.runs.flatMap((r) => touchedNotes(r)));
      if (changes.some((c) => touched.has(c.path) || (c.oldPath !== undefined && touched.has(c.oldPath)))) void this.refreshLive();
    });
    watchFolder(this.app, this.plugin, { folder: () => this.settings.crewRoot.trim(), delayMs: CREW_REFRESH_DELAY_MS }, (changes) => {
      const runs = `${normalizeVaultDir(this.settings.crewRoot.trim())}/runs/`;
      if (changes.some((c) => c.path.startsWith(runs) || c.oldPath?.startsWith(runs) === true)) void this.waiting.refresh().catch(() => undefined);
      void this.refreshTeams().then(() => {
        for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_CREWS)) {
          if (leaf.view instanceof RunPanelView) leaf.view.refreshFromVault();
        }
      }).catch(() => {
        // Best-effort wie initDeferred: die Liste bleibt stehen, kein UI-Laerm.
      });
    });
  }

  private async loadTeamList(): Promise<TeamListEntry[]> {
    const root = this.settings.crewRoot;
    let agentIds: string[] = [];
    try {
      agentIds = crewFileIds("agent", await this.meta.listMarkdownFiles(`${root}/agents`), root);
    } catch {
      agentIds = [];
    }
    const denylist = buildDenylist(this.app.vault.configDir, root);
    const limits = this.buildLimits();

    let paths: string[] = [];
    try {
      paths = await this.meta.listMarkdownFiles(`${root}/teams`);
    } catch {
      return [];
    }

    const out: TeamListEntry[] = [];
    for (const path of paths) {
      out.push(await this.parseTeamEntry(path, agentIds, limits, denylist));
    }
    return out;
  }

  /** Vollständige parseTeamDef-Validierung für Name/Beschreibung; scheitert sie (z. B.
   *  Agent noch nicht geladen), fällt es auf die rohen Frontmatter-Felder und zuletzt
   *  auf den Slug zurück — die Team-Zeile erscheint immer, damit der Nutzer sie starten
   *  (und den echten Fehler im Preflight sehen) kann. */
  private async parseTeamEntry(
    path: string,
    agentIds: string[],
    limits: RunLimits,
    denylist: string[],
  ): Promise<TeamListEntry> {
    const id = noteName(path);
    try {
      const fm = await this.meta.getFrontmatter(path);
      const parsed = parseTeamDef(path, fm, { knownAgents: agentIds, maxima: limits, denylist });
      const folder = misplacedCrewFile("team", path, this.settings.crewRoot);
      if (parsed.ok && folder === null) {
        const team = parsed.value;
        const agents = await this.readTeamAgents(team.tasks.filter((t): t is LlmTaskDef => t.kind === "llm"));
        const folders = team.tasks.flatMap((task) => (task.kind === "collector" && typeof task.params.folder === "string" && task.params.folder.trim() !== "" ? [normalizePath(task.params.folder)] : []));
        return {
          id, path, folders, name: team.name, description: team.description, problem: null, intervalMinutes: team.intervalMinutes ?? null, agents,
          valid: true, acceptsNotes: acceptsNotes(team), writeScope: [...team.writeScope], review: team.review,
        };
      }
      // Genau die erste Meldung: der Tooltip soll den Einstieg geben, nicht das ganze
      // Protokoll — das steht im Preflight.
      const problem = folder !== null ? t("crew.misplaced", path, folder) : parsed.ok ? null : parsed.errors[0] ?? null;
      if (fm !== null) {
        const name = typeof fm.name === "string" && fm.name.trim() !== "" ? fm.name.trim() : id;
        const description = typeof fm.description === "string" ? fm.description : "";
        return { id, path, folders: [], name, description, problem, intervalMinutes: null, agents: [], ...unparsed() };
      }
      return { id, path, folders: [], name: id, description: "", problem, intervalMinutes: null, agents: [], ...unparsed() };
    } catch {
      // rohes Lesen fehlgeschlagen → Slug-Fallback
    }
    return { id, path, folders: [], name: id, description: "", problem: null, intervalMinutes: null, agents: [], ...unparsed() };
  }

  /** Die Agenten der `llm`-Tasks (eine Zeile je Task), mit derselben `parseAgentDef` wie der Lauf. Ein Agent, der nicht lesbar ist oder nicht parst, fehlt
   *  in der Anzeige; der Preflight des Laufs zeigt den echten Fehler. */
  private async readTeamAgents(tasks: LlmTaskDef[]): Promise<Array<{ taskId: string; agent: AgentDef }>> {
    const folder = `${this.settings.crewRoot}/agents`;
    const byId = new Map<string, AgentDef | null>();
    for (const agentId of new Set(tasks.map((t) => t.agent))) {
      const path = `${folder}/${agentId}.md`;
      try {
        const res = parseAgentDef(path, await this.meta.getFrontmatter(path), await this.meta.getBody(path));
        byId.set(agentId, res.ok ? res.value : null);
      } catch {
        byId.set(agentId, null);
      }
    }
    return tasks.flatMap((t) => { const agent = byId.get(t.agent) ?? null; return agent === null ? [] : [{ taskId: t.id, agent }]; });
  }

  private async checkRecovery(): Promise<void> {
    const check = await checkOrphanedRun(this.vault, this.settings.crewRoot);
    if (check.kind === "release") {
      await releaseWaitingLock(this.vault, this.settings.crewRoot, check.runId);
      return;
    }
    if (check.kind !== "orphan") return;
    const { state } = check.run;
    new RecoveryModal(this.app, check.run, {
      vault: this.vault,
      savedPaths: async (runId) => (await findCrewRun(this.app, runId))?.manifest.entries.map((e) => e.path) ?? [],
      onFinished: (result) => { this.rememberRecovered(state.teamId, state.decidedAt ?? state.startedAt, result); },
    }).open();
  }

  /** Ein abgestürzter Lauf mit Snapshot wird Ziel des Rückgängig, sofern für die Crew kein jüngerer Lauf eingetragen ist. */
  private rememberRecovered(teamId: string, when: number, result: RunResult): void {
    if ((this.lastRuns[teamId]?.when ?? 0) > when) return;
    this.lastRuns[teamId] = {
      status: result.status, when, runId: result.runId, undoable: result.undoable, writes: result.writes,
      durationS: result.durationS, errorKind: result.errorKind, emptyCollector: null,
    };
    void this.saveSettings();
  }

  // ── Command-Implementierungen ──────────────────────────────────────────────

  private openTeamPicker(): void {
    const teams = this.getTeams();
    if (teams.length === 0) {
      new Notice(t("notice.run.noTeams"));
      return;
    }
    void pickItem<PanelTeam>(this.app, {
      items: teams,
      itemText: (team) => `${team.name} — ${team.lastRun !== null ? t(`panel.status.${team.lastRun.status}`) : t("panel.idle.never")}`,
      placeholder: t("cmd.runCrew"),
    }).then((team) => { if (team !== null) this.runCrew(team.id, "command"); });
  }

  private async activatePanel(): Promise<void> {
    await openSidebarView(this.app.workspace, VIEW_TYPE_CREWS);
  }

  // PanelHost.installExamples — synchroner void-Wrapper (auch der Empty-State-Button im
  // Crews-Tab ruft dies), der die async-Installation feuert.
  installExamples(): void {
    void this.runInstallExamples();
  }

  private async runInstallExamples(): Promise<void> {
    try {
      const { created } = await this.writeExamples();
      new Notice(created.length > 0 ? t("notice.install.ok", created.length) : t("notice.install.exists"));
    } catch {
      new Notice(t("notice.errorKind.io"));
    }
  }

  /** Schreiben und Crew-Liste nachziehen: der Befehl und `vault-crews:install-examples` rufen dasselbe. */
  private async writeExamples(): Promise<{ created: string[]; skipped: string[] }> {
    const done = await installExampleCrews(this.vault, this.settings.crewRoot, getLang());
    // Die Dateien liegen schon da: ein Fehler beim Neuladen der Liste macht den Aufruf nicht zum Fehlschlag (der Vault-Wächter lädt nach).
    await this.refreshTeams().then(() => { this.registerTeamCommands(); }, (e: unknown) => { console.error("vault-crews: crew list not reloaded", e); });
    return done;
  }

  private async openLastRunLog(): Promise<void> {
    const recent = this.mostRecentRun();
    if (recent === null) {
      new Notice(t("notice.run.noLastRun"));
      return;
    }
    const path = normalizePath(`${this.settings.crewRoot}/runs/${recent.info.runId}/run.md`);
    const opened = await openNote(this.app, path);
    if (!opened.ok) new Notice(t("notice.run.noLastRun"));
  }

  /** Lesen und planen, ohne zu schreiben: der Dialog (`startUndo`) und die CLI-Vorschau (`vault-crews:undo`) bauen auf demselben Plan auf. */
  private async prepareUndo(): Promise<UndoPreparation> {
    if (this.queue.isBusy()) return { kind: "busy" };
    const recent = this.mostRecentRun();
    if (recent === null || !recent.info.undoable) return { kind: "nothing" };
    const runId = recent.info.runId;
    const run = await findCrewRun(this.app, runId);
    if (run === null || run.manifest.entries.length === 0) return { kind: "nothing" };
    const plan = await this.planUndo(run.id);
    return { kind: "ready", runId, id: run.id, teamId: recent.teamId, when: recent.info.when, files: run.manifest.entries.map((e) => e.path), plan };
  }

  /** Der Rückhol-Plan eines Laufs (`id` aus `listRuns`) nach dem heutigen Stand. Gesperrte Pfade (Pfadregel des Kits) werden nicht gelesen. */
  private async planUndo(id: string): Promise<UndoPlan> {
    const allow = restorePathRule(this.app, { pluginId: CREW_RUNS.pluginId, id });
    const checked = await readCheckedRun(this.app, { ...CREW_RUNS, id, allow });
    const { steps } = await restoreRun(this.app, { ...CREW_RUNS, id, checked, dryRun: true });
    const io = vaultRunIo(this.app);
    const current = new Map<string, string | null>();
    for (const e of checked.manifest.entries) {
      for (const path of e.movedFrom !== undefined ? [e.path, e.movedFrom] : [e.path]) if (allow(path)) current.set(path, await io.read(path));
    }
    return buildUndoPlan(checked.manifest, steps, { current, saved: checked.saved });
  }

  private undoStrings(teamId: string, when: number): RunRestoreStringsOverride {
    return { lang: getLang() === "de" ? "de" : "en", title: `${t("undo.title")} · ${this.teamName(teamId)}, ${new Date(when).toLocaleString()}` };
  }

  /** Während des Zurückschreibens belegt das Rückgängig die Schlange, API-Läufe warten. Der Plan stammt aus der Zeit vor dem Dialog: läuft inzwischen etwas oder gibt es
   *  einen neueren Lauf, wird nichts zurückgeschrieben (`null`, mit Meldung). */
  private claimUndo(runId: string): (() => void) | null {
    const release = this.queue.hold();
    if (release === null) {
      new Notice(t("notice.run.inProgress"));
      return null;
    }
    const latest = this.mostRecentRun();
    if (latest === null || latest.info.runId !== runId || !latest.info.undoable) {
      release();
      new Notice(t("notice.undo.outdated"));
      return null;
    }
    return release;
  }

  /** Der Kit-Dialog „Lauf zurückholen“: je Datei ein Haken, seit dem Lauf Geändertes nicht angehakt; davor sichert der Baustein den heutigen Stand als eigenen Lauf. */
  private async startUndo(): Promise<void> {
    const held: { release: (() => void) | null } = { release: null };
    try {
      const prepared = await this.prepareUndo();
      if (prepared.kind !== "ready") {
        new Notice(t(prepared.kind === "busy" ? "notice.run.inProgress" : "notice.run.noLastRun"));
        return;
      }
      const { runId, id, teamId, when, plan } = prepared;
      // Nichts, was der Dialog zurückholen könnte: dann bleibt nur die Frage „Lauf verwerfen“ oder der Abschluss.
      if (plan.pending.length === 0) {
        held.release = this.claimUndo(runId);
        if (held.release !== null) await this.settleUndo(runId, id, teamId, plan, null);
        return;
      }
      const strings = this.undoStrings(teamId, when);
      const outcome = await restoreRunInteractive(this.app, {
        ...CREW_RUNS, id, strings, notify: false,
        confirm: async (rows) => {
          const chosen = await openRunRestoreModal(this.app, rows, { strings });
          if (chosen === null || chosen.size === 0) return chosen;
          held.release = this.claimUndo(runId);
          return held.release === null ? null : chosen;
        },
      });
      if (outcome.status === "restored") await this.settleUndo(runId, id, teamId, plan, outcome.restored.length);
      else if (outcome.status === "nothing") await this.settleUndo(runId, id, teamId, plan, null);
    } catch {
      new Notice(t("notice.undo.failed"));
    } finally {
      held.release?.();
    }
  }

  /** Nach dem Zurückholen (`restored`: Zahl der geholten Dateien; `null`: der Dialog lief nicht): Bleibt etwas, das sich noch holen lässt, bleibt der Lauf rückgängig-fähig.
   *  Bleibt nur ein Vorab-Stand, der sich nicht zurückschreiben lässt, fragt der zweite (zerstörende) Dialog, ob der Lauf verworfen werden soll. */
  private async settleUndo(runId: string, id: string, teamId: string, before: UndoPlan, restored: number | null): Promise<void> {
    const rest = await this.planUndo(id);
    const count = restored ?? 0;
    if (rest.pending.length > 0) {
      new Notice(t("notice.undo.partial", count, rest.pending.length + rest.unrestored.length));
      return;
    }
    if (rest.unrestored.length > 0) {
      const lines = [
        t("undo.discard.intro", rest.unrestored.length),
        ...rest.unrestored.map((path) => t("undo.discard.entry", path, t(`undo.discard.reason.${rest.unrestoredWhy[path] ?? "changed"}`))),
        t("undo.discard.warn"),
      ];
      const discard = await confirmAction(this.app, {
        title: t("undo.discard.title"),
        message: lines,
        confirmLabel: t("undo.discard.confirmButton"),
        cancelLabel: t("common.cancel"),
        warning: true,
      });
      if (!discard) {
        new Notice(t("notice.undo.partial", count, rest.unrestored.length));
        return;
      }
      const kept = await discardCrewRun(this.app, id);
      await this.finishUndo(runId, teamId);
      new Notice(kept.length === 0 ? t("notice.undo.discarded", count, rest.unrestored.length) : t("notice.undo.discardedKept", count, rest.unrestored.length, kept.join(", ")));
      return;
    }
    await this.finishUndo(runId, teamId);
    // Übersprungen laut dem Plan VOR dem Zurückholen: ein zurückgeschobener reiner Zug sieht danach selbst wie belegt aus.
    if (before.skipped.length > 0) new Notice(t("notice.undo.okSkipped", count, before.skipped.length));
    else new Notice(t("notice.undo.ok", count));
  }

  /** Lauf abschließen: nicht mehr rückgängig-fähig, run.md markieren. Der Stand bleibt liegen (Stände dieser Datei) und dünnt mit den anderen aus. */
  private async finishUndo(runId: string, teamId: string): Promise<void> {
    const info = this.lastRuns[teamId];
    if (info !== undefined && info.runId === runId) { info.undoable = false; void this.saveSettings(); }
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_CREWS)) {
      if (leaf.view instanceof RunPanelView) leaf.view.markUndone(runId);
    }
    await this.markRunUndone(runId);
  }

  /** „Stände dieser Datei“ (Kit): die Läufe, die die aktive Datei berührt haben, mit „Ganzen Lauf zurückholen“. */
  private registerSnapshotBrowser(): void {
    addSnapshotBrowserCommand(this.plugin, {
      ...CREW_RUNS,
      strings: { lang: getLang() === "de" ? "de" : "en" },
      io: this.guardedRunIo(),
      runLabel: (run: RunInfo) => {
        const teamId = run.manifest.meta?.teamId;
        return typeof teamId === "string" ? this.teamName(teamId) : run.manifest.origin;
      },
      onRestored: (id) => { if (id !== undefined) void this.runRestored(id); },
    });
  }

  /** Schreibwege für das Zurückholen aus „Stände dieser Datei“: solange eine Crew läuft, schreibt es nicht. */
  private guardedRunIo(): RunSnapshotIo {
    const io = (): RunSnapshotIo => vaultRunIo(this.app);
    const idle = (): void => { if (this.queue.isBusy()) throw new Error(t("notice.run.inProgress")); };
    return {
      read: (path) => io().read(path),
      write: async (path, text) => { idle(); await io().write(path, text); },
      // Ohne `create` fiele das Zurückholen auf `write` zurück und überschriebe eine inzwischen entstandene Datei. `!`, nicht `?.`: sonst schriebe es still nichts.
      create: async (path, text) => { idle(); await io().create!(path, text); },
      remove: async (path) => { idle(); await io().remove(path); },
      rename: async (from, to) => { idle(); await io().rename(from, to); },
    };
  }

  /** Wurde der rückgängig-fähige Lauf aus „Stände dieser Datei“ vollständig zurückgeholt, gilt er als rückgängig gemacht. */
  private async runRestored(id: string): Promise<void> {
    try {
      const run = (await listRuns(this.app, CREW_RUNS)).runs.find((r) => r.id === id);
      const runId = run?.manifest.meta?.runId;
      const last = Object.entries(this.lastRuns).find(([, info]) => info.runId === runId && info.undoable);
      if (typeof runId !== "string" || last === undefined) return;
      const rest = await this.planUndo(id);
      if (rest.pending.length === 0 && rest.unrestored.length === 0) await this.finishUndo(runId, last[0]);
    } catch { /* der Lauf bleibt rückgängig-fähig */ }
  }

  /** run.md des rückgängig gemachten Laufs mit einem Hinweis versehen (best effort). */
  private async markRunUndone(runId: string): Promise<void> {
    const path = `${this.settings.crewRoot}/runs/${runId}/run.md`;
    try {
      if (await this.vault.exists(path)) {
        await this.vault.process(path, (cur) => ([EN, DE].some((d) => cur.includes(d["undo.logMarker"] ?? "")) ? cur : `${cur}\n${t("undo.logMarker")}\n`));
      }
    } catch { /* best effort */ }
  }

  private mostRecentRun(): { teamId: string; info: LastRunInfo } | null {
    let best: { teamId: string; info: LastRunInfo } | null = null;
    for (const [teamId, info] of Object.entries(this.lastRuns)) {
      if (best === null || info.when > best.info.when) best = { teamId, info };
    }
    return best;
  }

  private teamName(teamId: string): string {
    return this.teamCache.find((tm) => tm.id === teamId)?.name ?? teamId;
  }
}

// ── freie Helfer ─────────────────────────────────────────────────────────────


/** Wirft korrupte lastRuns-Einträge weg (z. B. fehlendes/NaN `when`), damit sie nicht
 *  mostRecentRun() vergiften — data.json wird nicht von Obsidian selbst geschrieben,
 *  ein manueller/fehlerhafter Edit darf den Undo-/Panel-Pfad nicht crashen lassen. */
function isValidLastRunInfo(v: unknown): v is Record<string, unknown> {
  return (
    isPlainObject(v)
    && typeof v.when === "number" && Number.isFinite(v.when)
    && typeof v.status === "string"
    && typeof v.runId === "string"
  );
}

function filterValidLastRuns(raw: Record<string, unknown>): LastRuns {
  const out: LastRuns = {};
  for (const [teamId, info] of Object.entries(raw)) {
    if (!isValidLastRunInfo(info)) continue;
    // Migration: Alt-Einträge tragen `commitSha` statt `undoable` — ableiten.
    const undoable = typeof info.undoable === "boolean"
      ? info.undoable
      : typeof info.commitSha === "string";
    const models = validTaskModels(info.models);
    const { models: _roh, ...rest } = info;
    out[teamId] = { ...(rest as unknown as LastRunInfo), undoable, ...(models !== undefined ? { models } : {}) };
  }
  return out;
}

/** data.json ist handeditierbar: aus `models` bleiben nur Einträge mit `taskId` und nichtleerem `model` (beides Text); ohne Liste oder ohne gültigen Eintrag `undefined`. */
function validTaskModels(raw: unknown): TaskModel[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: TaskModel[] = [];
  for (const m of raw) {
    if (isPlainObject(m) && typeof m.taskId === "string" && typeof m.model === "string" && m.model.trim() !== "") out.push({ taskId: m.taskId, model: m.model });
  }
  return out.length > 0 ? out : undefined;
}
