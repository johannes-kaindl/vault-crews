// vendored from obsidian-kit@0.172.0, src/apps/vault-crews/obsidian/settings.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { PluginSettingTab, Setting, type Plugin, type SettingDefinitionItem, type SettingDefinitionRender } from "obsidian";
import { getLang, t } from "../../../kit/i18n";
import { clampInt } from "../../../kit/num";
import { ENDPOINT_PRESETS, urlCarriesCredentials, type EndpointStatus } from "../../../kit/endpoint_diagnostics";
import { parseEndpointList } from "../../../kit/endpoint";
import type { EndpointConfig } from "../../../kit/endpoint_config";
import type { EndpointChoice } from "../../../kit/endpoint-source";
import { defaultLlmEndpoints } from "../../../kit/llm-settings";
import { DEFAULT_REQUEST_SETTINGS, type RequestSettings } from "../../../kit/sampling-profiles";
import { buildRequestSection, type RequestSectionState } from "../../../kit-obsidian/request-section";
import type { RequestSession } from "../../../kit-obsidian/request-session";
import type { ModelContext } from "../../../kit/model-context";
import { createModelListCache, type ModelListCache } from "../../../kit/model-list-cache";
import { guessFromName, type Capabilities } from "../../../kit/capabilities";
import { buildEndpointSourceSection } from "../../../kit-obsidian/endpoint-source";
import { buildEndpointList, type EndpointListStrings } from "../../../kit-obsidian/endpoint-list";
import { statusBarEnabled, statusBarSettingDefinition } from "../../../kit-obsidian/status-bar-item";
import { folderHideSettingDefinition } from "../../../kit-obsidian/folder-hide";
import { lineListSettingDefinition } from "../../../kit-obsidian/line-list-setting";
import { installSettingsOverviewRefresh, settingsOverviewDefinitions, type SettingsArea } from "../../../kit-obsidian/settings-overview";
import { installUpdateOnShow, refreshSettingsTab, settingBodyHost } from "../../../kit-obsidian/settings_walker";
import { LLM_CONNECTION_STRINGS_DE, LLM_CONNECTION_STRINGS_EN } from "../../../kit-obsidian/llm-connection-strings";

/**
 * User-facing Plugin-Settings (Sekunden/Minuten, nicht ms). Die Umrechnung in
 * RunLimits (ms-Felder) passiert erst beim Wiring in main.ts — hier bleibt es bei den
 * Rohwerten, die die Settings-UI zeigt/editiert.
 */
export interface PluginSettings {
  /** Geordnete Fallback-Liste. Jeder Eintrag trägt URL, API-Schlüssel und Modell
   *  zusammen — ein Modellname existiert nur auf dem Endpunkt, der ihn meldet, deshalb
   *  gibt es KEIN globales Modellfeld (Design 2026-08-14, E1). */
  endpoints: EndpointConfig[];
  /** Sperrliste. Bewusst weiterhin rohe URLs: eine Sperre ist keine Verbindung — dort
   *  hat weder ein Schlüssel noch ein Modell etwas zu suchen. */
  deniedEndpoints: string[];
  /** Wahl gegenueber dem LLM Endpoint Manager (optionales Nachbar-Plugin); leer = automatisch.
   *  Die lokale Liste oben bleibt Rueckfall, solange der Manager fehlt. */
  choice: EndpointChoice;
  /** Was die Läufe mit dem Modell schicken: Überschreibungen der Sampling-Werte je Modus × Modellfamilie
   *  und die Denkstufe (Abschnitt „Anfrage"). Die Persona kann darüber noch einmal entscheiden. */
  request: RequestSettings;
  crewRoot: string;
  /** Crew-Ordner im Datei-Explorer verstecken (rein kosmetisch, Muster aus vault-rag/slide-deck). */
  hideCrewFolder: boolean;
  /** Laufanzeige (⚙ n/m) in der Statusleiste. Standard an: ein Update lässt keine genutzte Anzeige verschwinden. */
  showStatusBar: boolean;
  /** Aufbau der Einstellungsseite (`jump` | `pages` | `single`). */
  settingsLayout: string;
  /** Mitschnitt je Modellaufruf (`calls.jsonl.gz` im Lauf-Ordner). Standard aus: Lauf-Ordner werden nie aufgeräumt, und der Mitschnitt enthält den vollen Text der gesendeten Notizen. */
  recordCalls: boolean;
  /** Crews mit `trigger: interval` starten von selbst. Nach einem Neubeginn mit Standardwerten aus: Mit den Vorgaben ist auch die Liste der gesperrten Endpunkte weg. */
  runSchedules: boolean;
  maxWrites: number;
  wallClockMinutes: number;
  callTimeoutS: number;
  stallTimeoutS: number;
  undoHistoryDepth: number;
}

export const DEFAULT_SETTINGS: PluginSettings = {
  endpoints: defaultLlmEndpoints(),
  deniedEndpoints: ["http://localhost:8080", "http://127.0.0.1:8080"],
  choice: {},
  request: DEFAULT_REQUEST_SETTINGS,
  crewRoot: "_crews",
  hideCrewFolder: false,
  showStatusBar: true, // = STATUS_BAR_DEFAULT des Kit-Bausteins (Test hält beide gleich)
  recordCalls: false,
  runSchedules: true,
  settingsLayout: "jump",
  maxWrites: 10,
  wallClockMinutes: 10,
  callTimeoutS: 300,
  stallTimeoutS: 60,
  undoHistoryDepth: 15,
};

/** Untergrenze je Zahlenfeld. `maxWrites` darf 0 sein: der Parser lässt `max_writes ≥ 0` zu und der Executor weist bei 0 jeden
 *  Schreibvorgang ab, also ein gewollter globaler Schreibstopp. Bei den anderen Feldern machte 0 (oder darunter) den Lauf unbrauchbar:
 *  ein Zeitlimit von 0 beendete jeden Lauf vor dem ersten Schritt. */
export const NUMBER_SETTING_MIN = {
  maxWrites: 0,
  wallClockMinutes: 1,
  callTimeoutS: 10,
  stallTimeoutS: 5,
  undoHistoryDepth: 1,
} as const;

export type NumberSettingKey = keyof typeof NUMBER_SETTING_MIN;

/** Obergrenze der Fristen: `setTimeout` feuert ab 2^31 ms (rund 24,8 Tage) sofort, eine größere Frist wäre keine. 86400 s = ein Tag. Die anderen Felder haben keine. */
export const NUMBER_SETTING_MAX: Partial<Record<NumberSettingKey, number>> = {
  callTimeoutS: 86400,
  stallTimeoutS: 86400,
};

/** Das `number`-Control eines Feldes mit seinen Grenzen: der Walker (Fallback) und der native Renderer zeigen sie im Feld und klemmen danach. */
function numberControl(key: NumberSettingKey): { type: "number"; key: NumberSettingKey; min: number; max?: number; defaultValue: number } {
  const max = NUMBER_SETTING_MAX[key];
  // `defaultValue`: ein geleertes Feld speichert der Host sonst als 0 (Zeitlimit 0 bricht jeden Lauf ab).
  const base = { type: "number" as const, key, min: NUMBER_SETTING_MIN[key], defaultValue: DEFAULT_SETTINGS[key] };
  return max === undefined ? base : { ...base, max };
}

/** Ganzzahl für ein Zahlenfeld: Kommazahlen werden abgeschnitten, zu kleine Werte auf die Untergrenze gehoben, zu große (nur die Fristen) auf die Obergrenze gesenkt; NaN, Text ohne Zahl und
 *  alles, was keine Zahl oder Zeichenkette ist, ergibt `fallback`. Die Kit-Funktion `clampInt` trägt die Semantik; hier steht nur die Grenze je Feld. */
export function clampNumberSetting(key: NumberSettingKey, value: unknown, fallback: number): number {
  if (typeof value !== "number" && typeof value !== "string") return fallback;
  return clampInt(value, NUMBER_SETTING_MIN[key], NUMBER_SETTING_MAX[key] ?? Number.MAX_SAFE_INTEGER, fallback);
}

/**
 * Schmaler Vertrag statt eines main.ts-Imports (Entkopplung PROF-OBS: SettingsTab
 * kennt nie die konkrete Plugin-Klasse).
 */
export interface SettingsHost {
  settings: PluginSettings;
  saveSettings(): Promise<void>;
  /** Probt GENAU EINEN Eintrag — mitsamt seinem Schlüssel, sonst gilt ein Gateway, das
   *  unauthentifiziert 401 antwortet, fälschlich als tot. */
  probeEndpoint(cfg: EndpointConfig): Promise<EndpointStatus>;
  /** Steht die Adresse auf der Sperrliste? Solche Endpunkte spricht Vault Crews nie an. */
  isDenied(url: string): boolean;
  /** Modelle GENAU DIESES Eintrags (Dropdown je Zeile). */
  listModels(cfg: EndpointConfig): Promise<string[]>;
  /** Kontextlänge des Modells GENAU DIESES Eintrags (Kit `fetchModelContext`, mit Schlüssel und Frist);
   *  `null`, wenn der Server keine Zahl nennt. Zwischengespeichert je (URL, Modell). */
  modelContext(cfg: EndpointConfig): Promise<ModelContext | null>;
  /** Verwirft den Zwischenspeicher der Kontextlängen — eine Zeile oder, ohne Argument, alle. */
  resetModelContext(cfg?: EndpointConfig): void;
  /** Normalisierte URL des ersten erreichbaren Eintrags, oder null. */
  resolveActive(): Promise<string | null>;
  /** Anfragen und Abweichungen dieser Sitzung (Abschnitt „Anfrage"). */
  requestSession: RequestSession;
  /** Familie, Backend und gesendetes Modell des zuletzt aufgelösten Endpunkts. */
  requestSectionState(): RequestSectionState;
  /** Löst die Quelle des nächsten Laufs auf und hält sie für `requestSectionState()` fest. */
  refreshRequestSource(): Promise<void>;
  /** Installiert die Beispiel-Crews — derselbe Pfad wie der Empty-State-Knopf im Panel
   *  (`PanelHost.installExamples`), damit zwei gleich beschriftete Knöpfe dasselbe tun. */
  installExamples(): void;
}

/** Der Textbaustein-Satz, den der Kit-Editor bekommt. Statustexte, Eingabe-Hinweise, die Leer-Option
 *  „Server wählt“ und die Kontextlänge formuliert das Kit (obsidian-kit 0.56.0, EN/DE); der Rest ist
 *  plugin-eigener Wortlaut. */
export function endpointStrings(): EndpointListStrings {
  const kit = (getLang() === "de" ? LLM_CONNECTION_STRINGS_DE : LLM_CONNECTION_STRINGS_EN).endpointList;
  return {
    addPlaceholder: t("settings.connection.endpoints.add"),
    apiKeyPlaceholder: t("settings.connection.apiKey.placeholder"),
    modelPlaceholder: t("settings.connection.model.placeholder"),
    ariaUrl: t("settings.connection.aria.url"),
    ariaAdd: t("settings.connection.aria.add"),
    ariaApiKey: (url) => t("settings.connection.aria.apiKey", url),
    ariaModel: (url) => t("settings.connection.aria.model", url),
    insecureHttp: kit.insecureHttp,
    insecureHttpDesc: kit.insecureHttpDesc,
    insecureHttpBlocked: kit.insecureHttpBlocked,
    secretHeld: kit.secretHeld,
    secretHeldDesc: kit.secretHeldDesc,
    secretAllowHere: kit.secretAllowHere,
    secretMissing: kit.secretMissing,
    secretMissingDesc: kit.secretMissingDesc,
    emptyModel: kit.emptyModel,
    contextText: (ctx) => kit.contextText?.(ctx) ?? "",
    modelHint: (key) =>
      key === "unreachable"
        ? t("settings.connection.model.hint.unreachable")
        : key === "no-list"
          ? t("settings.connection.model.hint.noList")
          : "",
    savedSuffix: t("settings.connection.model.saved"),
    refreshModels: t("settings.connection.model.refresh"),
    moveToFront: t("settings.connection.moveToFront"),
    remove: t("settings.connection.remove"),
    thirdParty: t("settings.connection.thirdParty"),
    probing: t("settings.connection.probing"),
    statusTooltip: (status) => kit.statusTooltip(status),
    role: (role) =>
      role.kind === "active"
        ? t("settings.connection.role.active")
        : role.kind === "unreachable"
          ? t("settings.connection.role.unreachable")
          : role.kind === "skipped-model"
            ? t("settings.connection.role.modelMismatch")
            : role.kind === "search-only"
              ? kit.role(role)
              : t("settings.connection.role.standby", String(role.position)),
    warnings: (ws) => kit.warnings(ws),
    presetTooltip: (preset) => t("settings.connection.presetAdd", preset.url),
    presetLabel: (preset) => t("settings.connection.presetAdd", preset.label),
    checkConnection: t("settings.connection.probe"),
    saveFailed: t("settings.connection.saveFailed"),
  };
}

/** Was von einem Modellnamen über seine Fähigkeiten ableitbar ist — und wie sicher.
 *  Bewusst als Vermutung beschriftet, wenn es eine ist: die Namens-Heuristik behauptet
 *  nie mehr, als der Name hergibt. */
function capabilityLines(caps: Capabilities): string[] {
  const out: string[] = [];
  if (caps.thinking.confidence === "confirmed") out.push(t("settings.connection.capabilities.thinking.confirmed"));
  else if (caps.thinking.support !== "none") out.push(t("settings.connection.capabilities.thinking.likely"));
  else out.push(t("settings.connection.capabilities.thinking.no"));
  if (caps.vision === "confirmed") out.push(t("settings.connection.capabilities.vision.confirmed"));
  else if (caps.vision === "likely") out.push(t("settings.connection.capabilities.vision.likely"));
  return out;
}

/** Eine Zeile der deklarativen Struktur: entweder ein generischer Regler (`control`) oder
 *  ein eigener Renderer (`render`). Beides zusammen gibt es nicht — und keins von beidem
 *  auch nicht: eine Zeile ohne Regler überspringt der native ≥1.13-Renderer stillschweigend,
 *  während der Fallback-Walker sie zeichnet (Fund yijing-oracle, REGISTRY). Der Wächter dazu
 *  steht in `tests/obsidian/settings-definitions.test.ts`. */
type ControlDef = { type: "text" | "number" | "toggle" | "folder"; key: keyof PluginSettings; placeholder?: string };
type ItemDef = { name?: string; desc?: string | DocumentFragment; control?: ControlDef; render?: SettingDefinitionRender["render"] };

/**
 * Die Seite besteht aus Bereichen der Kit-Übersicht (Einstellungs-Angleichung Runde 2): die Fachbereiche **Sicherheit** (Grenzen eines Laufs)
 * und **Anfrage** (was ein Lauf an das Modell sendet), dann fest Ablage, Darstellung, Verbindung und Erweitert. Unter 20 Zeilen bleibt es
 * eine Seite mit Abschnitten, ab 20 bekäme jeder Bereich eine Unterseite (das entscheidet der Kit-Baustein).
 *
 * **Nur deklarativ.** `getSettingDefinitions()` ist die ganze Seite; der Host (Floor 1.15.1) zeichnet sie
 * und ruft `display()` nie, deshalb gibt es keine `display()`-Methode. Ohne die Definitionen erschiene **keine**
 * Einstellung dieses Plugins in Obsidians Einstellungs-Suche (gemessen an yijing-oracle, 0 → 7 Zeilen).
 *
 * Was nicht deklarativ geht, läuft über `render`-Hatches: der Kit-Endpunkt-Editor bringt
 * sein eigenes DOM mit, und der Beispiel-Knopf ist ein Knopf. `settingBodyHost` macht die Zeile dafür zum leeren Block.
 * Die Sperrliste ist die Kit-Zeilenliste (`lineListSettingDefinition`).
 */
export class SettingsTab extends PluginSettingTab {
  /** Modell-Listen je Endpunkt. Gehört der Lebensdauer DIESES Tabs, nicht der eines
   *  Renderdurchlaufs — sonst würde jeder Rebuild neu über das Netz gehen. */
  private readonly modelCache: ModelListCache = createModelListCache();
  /** Normalisierte URL des zuletzt aufgelösten aktiven Endpunkts (für die Rollenzeile). */
  private activeUrl: string | null = null;
  /** Verhindert, dass jeder Rebuild eine weitere Auflösung nachschiebt. */
  private resolving = false;
  /** Einmal je Öffnen des Tabs die Quelle für den Abschnitt „Anfrage" auflösen (in hide() zurückgesetzt). */
  private requestSourceAsked = false;
  /** Nimmt die Haken aus dem Konstruktor zurück; gehört in `onunload`, nicht in `hide()`. */
  readonly detachUpdateOnShow: () => void;

  constructor(
    plugin: Plugin,
    private readonly host: SettingsHost,
  ) {
    // Echtes Plugin-Objekt statt Cast — main.ts ruft `new SettingsTab(this, this)`.
    // Alle Settings-Zugriffe laufen ausschließlich über `host`, nie über `this.plugin`.
    super(plugin.app, plugin);
    // Die Zeilenliste hängt an Zustand außerhalb des Tabs (aktiver Endpunkt und damit die Fähigkeiten-Zeile,
    // nach hide() verworfen): beim erneuten Zeigen laufen nur die Hatches neu, nicht die Definitionen.
    const detachShow = installUpdateOnShow(this);
    const detachOverview = installSettingsOverviewRefresh(this, () => this.areas(), plugin);
    this.detachUpdateOnShow = () => { detachOverview(); detachShow(); };
  }

  /** Die Bereiche der Seite. Die Anfrage-Zeile ist ein Fachbereich, weil sie bestimmt, was ein Crew-Lauf an das Modell sendet; die Endpunkte gehören zur Verbindung. Reine Lesefunktion: die Übersicht ruft sie auch je Speichern. */
  private areas(): SettingsArea[] {
    const lang = getLang() === "de" ? "de" : "en";
    const s = this.host.settings;
    return [
      { kind: "fach", name: t("settings.area.safety"), desc: t("settings.area.safetyDesc"), items: [
        { name: t("settings.safety.runSchedules.name"), desc: t("settings.safety.runSchedules.desc"), control: { type: "toggle", key: "runSchedules" } },
        { name: t("settings.safety.maxWrites.name"), desc: t("settings.safety.maxWrites.desc"), control: numberControl("maxWrites") },
        { name: t("settings.safety.wallClockMinutes.name"), desc: t("settings.safety.wallClockMinutes.desc"), control: numberControl("wallClockMinutes") },
        { name: t("settings.safety.undoHistoryDepth.name"), desc: t("settings.safety.undoHistoryDepth.desc"), control: numberControl("undoHistoryDepth") },
      ] },
      { kind: "fach", name: t("settings.area.request"), desc: t("settings.area.requestDesc"), items: [
        { name: t("request.title"), desc: t("request.desc"), render: (setting: Setting) => this.renderRequest(setting) },
      ] },
      { kind: "storage", items: [
        { name: t("settings.crews.crewRoot.name"), desc: t("settings.crews.crewRoot.desc"), control: { type: "folder", key: "crewRoot", placeholder: DEFAULT_SETTINGS.crewRoot } },
        // Vorgabe „sichtbar“ bleibt; der Pfad steht nicht in der Beschreibung, weil die Zeile darüber ihn ändert und die Beschreibung bis zum nächsten Öffnen veraltet wäre.
        folderHideSettingDefinition({ key: "hideCrewFolder", defaultValue: DEFAULT_SETTINGS.hideCrewFolder, folder: lang === "de" ? "Crew-Ordner" : "crew folder", lang }),
        { name: t("settings.crews.installExamples.name"), desc: t("settings.crews.installExamples.desc"), render: (setting: Setting) => this.renderInstallExamples(setting) },
      ] },
      { kind: "appearance", items: [
        statusBarSettingDefinition({
          value: statusBarEnabled(s.showStatusBar),
          onChange: (v) => this.setControlValue("showStatusBar", v),
          strings: { lang },
        }),
      ] },
      { kind: "connection", items: [
        { name: t("settings.connection.endpoints.name"), desc: t("settings.connection.endpoints.desc"), render: (setting: Setting) => this.renderEndpoints(setting) },
        // Bedingte Zeile: WEGGELASSEN statt per `visible` versteckt. Der native
        // Renderer wertet `visible: false` nicht aus, die Zeile bliebe stehen
        // (Fund obsidian-paperize, REGISTRY); die Liste wird bei jedem `update()` neu gelesen.
        ...this.capabilityItems(),
        // Eine Sperre ist keine Verbindung (kein Schlüssel, kein Modell), deshalb die schlichte Zeilenliste statt des Endpunkt-Editors.
        lineListSettingDefinition({
          name: t("settings.connection.deniedEndpoints.name"),
          desc: t("settings.connection.deniedEndpoints.desc"),
          value: () => s.deniedEndpoints.join("\n"),
          onChange: (text) => this.setDeniedEndpoints(text),
          placeholder: "http://localhost:8080",
          lang,
        }),
        // Zeitlimits einer Anfrage gehören zur Verbindung (Spec: feste Bereiche).
        { name: t("settings.advanced.callTimeoutS.name"), desc: t("settings.advanced.callTimeoutS.desc"), control: numberControl("callTimeoutS") },
        { name: t("settings.advanced.stallTimeoutS.name"), desc: t("settings.advanced.stallTimeoutS.desc"), control: numberControl("stallTimeoutS") },
      ] },
      { kind: "advanced", items: [
        { name: t("settings.advanced.recordCalls.name"), desc: t("settings.advanced.recordCalls.desc"), control: { type: "toggle", key: "recordCalls" } },
      ] },
    ] as unknown as SettingsArea[];
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    // Die Auflösung des aktiven Endpunkts hängt hier: der Host ruft nur diese Methode, ohne sie bliebe die
    // Rollen- und Fähigkeiten-Anzeige für immer leer.
    this.ensureActiveResolved();
    return settingsOverviewDefinitions({
      help: { repo: "vault-crews" }, areas: this.areas(), lang: getLang() === "de" ? "de" : "en",
      // Zeile „Aufbau der Einstellungen“ in der Darstellung; ein Wert des Settings Assistant geht vor.
      layout: {
        tab: this,
        value: () => this.host.settings.settingsLayout,
        onChange: async (value) => {
          const before = this.host.settings.settingsLayout;
          this.host.settings.settingsLayout = value;
          // Scheitert das Speichern, gilt weiter der gespeicherte Stand (der Baustein meldet den Fehler und zeichnet neu).
          try { await this.host.saveSettings(); } catch (e) { this.host.settings.settingsLayout = before; throw e; }
        },
      },
    });
  }

  /** Beim Schließen des Tabs die gecachten Modell-Listen verwerfen — Pflicht des
   *  Consumers, das Kit-Modul kennt keinen Tab. Ohne das bliebe ein einmal als „nicht
   *  erreichbar" gemessener Endpunkt für die restliche Sitzung so stehen: wer seinen
   *  LLM-Server erst danach startet und die Einstellungen erneut öffnet, sähe dauerhaft
   *  den alten Zustand. */
  hide(): void {
    this.modelCache.clear();
    this.host.resetModelContext();
    this.activeUrl = null;
    this.requestSourceAsked = false;
    super.hide();
  }

  getControlValue(key: string): string | number | boolean | undefined {
    const s = this.host.settings;
    switch (key) {
      case "crewRoot":
        return s.crewRoot;
      case "hideCrewFolder":
        return s.hideCrewFolder;
      case "showStatusBar":
        return s.showStatusBar;
      case "recordCalls":
        return s.recordCalls;
      case "runSchedules":
        return s.runSchedules;
      case "maxWrites":
        return s.maxWrites;
      case "wallClockMinutes":
        return s.wallClockMinutes;
      case "undoHistoryDepth":
        return s.undoHistoryDepth;
      case "callTimeoutS":
        return s.callTimeoutS;
      case "stallTimeoutS":
        return s.stallTimeoutS;
      default:
        return undefined;
    }
  }

  setControlValue(key: string, value: unknown): void {
    const s = this.host.settings;
    // Ein Zahlenfeld kann `NaN` melden (leer oder unfertig). Auf den bisherigen Wert zurückfallen, sonst
    // überschreibt jeder Zwischenzustand beim Tippen die Einstellung.
    const asInt = (key: NumberSettingKey): number => clampNumberSetting(key, typeof value === "number" ? value : String(value), s[key]);
    switch (key) {
      case "crewRoot":
        s.crewRoot = String(value);
        break;
      case "hideCrewFolder":
        s.hideCrewFolder = Boolean(value);
        break;
      case "showStatusBar":
        s.showStatusBar = Boolean(value);
        break;
      case "recordCalls":
        s.recordCalls = Boolean(value);
        break;
      case "runSchedules":
        s.runSchedules = Boolean(value);
        break;
      case "maxWrites":
        s.maxWrites = asInt("maxWrites");
        break;
      case "wallClockMinutes":
        s.wallClockMinutes = asInt("wallClockMinutes");
        break;
      case "undoHistoryDepth":
        // Mindestens 1 aufheben (0 würde jeden Snapshot sofort wegprunen).
        s.undoHistoryDepth = asInt("undoHistoryDepth");
        break;
      case "callTimeoutS":
        s.callTimeoutS = asInt("callTimeoutS");
        break;
      case "stallTimeoutS":
        s.stallTimeoutS = asInt("stallTimeoutS");
        break;
      default:
        return;
    }
    void this.host.saveSettings();
  }

  /** Nach einer Zustandsänderung die Zeilenliste neu lesen und zeichnen lassen. */
  private refreshUi(): void {
    refreshSettingsTab(this);
  }

  /** Der Kit-Abschnitt „Anfrage" (Modus structured): was ein Lauf sendet, je Modellfamilie
   *  überschreibbar, Denkstufe, letzte Anfrage, Abweichungen. Die Persona-Werte stehen darüber —
   *  der Hinweis sagt es dazu, weil der Abschnitt sie sonst nicht kennt. */
  private renderRequest(setting: Setting): void {
    const host = settingBodyHost(setting);
    if (!this.requestSourceAsked) {
      this.requestSourceAsked = true;
      void this.host.refreshRequestSource().then(() => { this.refreshUi(); });
    }
    host.createEl("p", { text: t("request.personaHint"), cls: "setting-item-description" });
    buildRequestSection({
      containerEl: host,
      modes: ["structured"],
      state: () => this.host.requestSectionState(),
      settings: () => this.host.settings.request,
      save: async (next) => { this.host.settings.request = next; await this.host.saveSettings(); },
      // Das Token-Budget ist das der Persona (`max_tokens`, Default 2048), kein Feld dieses Abschnitts.
      maxTokens: () => 2048,
      session: this.host.requestSession,
      rerender: () => this.refreshUi(),
      strings: (getLang() === "de" ? LLM_CONNECTION_STRINGS_DE : LLM_CONNECTION_STRINGS_EN).request,
    });
  }

  /** Die aktive Zeile steht erst fest, wenn die Proben zurück sind. Einmal je Zustand
   *  auflösen und dann nachziehen — nicht bei jedem Rebuild erneut, sonst dreht sich
   *  Auflösung und Neuzeichnen im Kreis. */
  private ensureActiveResolved(): void {
    if (this.resolving) return;
    this.resolving = true;
    void this.host.resolveActive().then((url) => {
      this.resolving = false;
      if (url === this.activeUrl) return;
      this.activeUrl = url;
      this.refreshUi();
    });
  }

  /** Manager da → Kit-Baustein (Wahl + Modell + Import), sonst der lokale Listen-Editor. */
  private renderEndpoints(setting: Setting): void {
    const host = settingBodyHost(setting);
    const kit = getLang() === "de" ? LLM_CONNECTION_STRINGS_DE : LLM_CONNECTION_STRINGS_EN;
    const { choiceGone, choiceNoManager, discardChoice, managerWaits } = kit.endpointSource;
    buildEndpointSourceSection({
      app: this.app,
      containerEl: host,
      capability: "chat",
      caller: "vault-crews",
      pluginId: "vault-crews",
      strictChoice: true,
      isDenied: (url) => this.host.isDenied(url),
      choice: () => this.host.settings.choice,
      setChoice: async (c) => {
        this.host.settings.choice = c;
        await this.host.saveSettings();
      },
      local: () => this.host.settings.endpoints,
      strings: {
        managed: t("settings.connection.source.managed"),
        managedDesc: kit.managedDescStrict ?? kit.endpointSource.managedDesc,
        openManager: t("settings.connection.source.openManager"),
        pickEndpoint: t("settings.connection.source.pickEndpoint"),
        automatic: t("settings.connection.source.automatic"),
        choiceGone,
        choiceNoManager,
        discardChoice,
        managerWaits,
        model: t("settings.connection.source.model"),
        importLocal: t("settings.connection.source.importLocal"),
        imported: (r) => t("settings.connection.source.imported", String(r.added.length), String(r.merged.length)),
        importFailed: t("settings.connection.source.importFailed"),
        modelHint: (key) => endpointStrings().modelHint(key),
        savedSuffix: t("settings.connection.model.saved"),
        refreshModels: t("settings.connection.model.refresh"),
        saveFailed: t("settings.connection.saveFailed"),
      },
      renderLocalList: () => { this.renderLocalEndpointList(host); },
      rerender: () => this.refreshUi(),
    });
  }

  private renderLocalEndpointList(host: HTMLElement): void {
    buildEndpointList({
      app: this.app,
      pluginId: "vault-crews",
      containerEl: host,
      label: t("settings.connection.endpoints.name"),
      desc: t("settings.connection.endpoints.desc"),
      placeholder: t("settings.connection.endpoints.add"),
      strings: endpointStrings(),
      cache: this.modelCache,
      get: () => this.host.settings.endpoints,
      set: (eps) => {
        this.host.settings.endpoints = eps;
      },
      active: () => this.activeUrl,
      // EIN Client je Zeile für Status-Icon UND Modell-Liste: liefen sie über zwei
      // getrennte Konstruktionen, könnten sie für dieselbe Zeile auseinanderlaufen.
      // Die Rückgabetypen stehen ausgeschrieben, weil `clientFor` eine Intersection
      // zweier `probe()`-Signaturen ist — ein Objekt-Literal ohne Annotation lässt TS
      // die Union inferieren, die dann keine der beiden Seiten erfüllt (Fund vim-dojo).
      clientFor: (cfg: EndpointConfig) => ({
        probe: (): Promise<EndpointStatus> => this.host.probeEndpoint(cfg),
        listModels: (): Promise<string[]> => this.host.listModels(cfg),
      }),
      // Kontextlänge unter der Zeile (obsidian-kit 0.56.0). `buildEndpointList` wird hier direkt benutzt,
      // darum verdrahten wir den Rückruf selbst; er läuft nach der Statusprobe und nur für erreichbare Zeilen.
      modelContext: {
        load: (cfg: EndpointConfig) => this.host.modelContext(cfg),
        invalidate: (cfg: EndpointConfig) => this.host.resetModelContext(cfg),
      },
      save: () => this.host.saveSettings(),
      reconnect: async () => {
        this.activeUrl = await this.host.resolveActive();
      },
      rerender: () => this.refreshUi(),
      presets: ENDPOINT_PRESETS,
    });
  }

  /** Was das Modell kann, mit dem der nächste Lauf tatsächlich rechnet — also das der
   *  aktiven Zeile. Ohne erreichbaren Endpunkt gibt es nichts zu sagen, dann entfällt die
   *  Zeile ganz, statt zu raten. */
  private capabilityItems(): ItemDef[] {
    const active = this.host.settings.endpoints.find((cfg) => cfg.url === this.activeUrl)
      ?? this.host.settings.endpoints.find((cfg) => cfg.url.replace(/\/+$/, "").replace(/\/v1$/, "") === this.activeUrl);
    const model = active?.model?.trim() ?? "";
    if (model === "") return [];
    const desc = capabilityLines(guessFromName(model)).join(" · ");
    // Als Hatch, nicht als reine name/desc-Zeile: eine Zeile ohne Regler überspringt der
    // native ≥1.13-Renderer stillschweigend (Fund yijing-oracle, REGISTRY).
    return [{ name: model, desc, render: (setting) => { setting.setName(model).setDesc(desc); } }];
  }

  /** Speichert die Sperrliste in der bisherigen Form (`string[]`, eine URL je Eintrag): `parseEndpointList` trimmt, verwirft Leerzeilen und Doppelte. Die Kit-Zeile ruft das nur beim Verlassen
   *  des Feldes und nur, wenn sich der Text geändert hat; ändert sich die Liste dabei nicht (nur Leerzeilen), wird nicht gespeichert.
   *  Eine neue Adresse mit Zugangsdaten lehnt die ganze Eingabe ab (der Text steht unter dem Feld), wie bei den Endpunkt-Zeilen. Ein Bestandseintrag bleibt: ihn zu verwerfen höbe die Sperre auf. */
  private setDeniedEndpoints(text: string): string | undefined {
    const next = parseEndpointList(text);
    const cur = this.host.settings.deniedEndpoints;
    if (next.length === cur.length && next.every((e, i) => e === cur[i])) return undefined;
    if (next.some((e) => urlCarriesCredentials(e) && !cur.includes(e))) return t("settings.connection.deniedEndpoints.credentials");
    this.host.settings.deniedEndpoints = next;
    void this.host.saveSettings();
    return undefined;
  }

  private renderInstallExamples(setting: Setting): void {
    setting
      .setName(t("settings.crews.installExamples.name"))
      .setDesc(t("settings.crews.installExamples.desc"))
      .addButton((btn) =>
        btn.setButtonText(t("settings.crews.installExamples.button")).onClick(() => {
          this.host.installExamples();
        }),
      );
  }
}
