// Smoke-Tests der SettingsTab (Mock-Grenze = Port-Grenze, Spec §8): kein Deep-Mocking
// von `app`, nur „richtige Setting-API-Aufrufe + SettingsHost-Vertrag erfüllt".
// SettingsHost entkoppelt SettingsTab bewusst von main.ts — der Fake-Host hier steht
// stellvertretend für das Plugin-Objekt.
//
// Seit 2026-08-14 kommt der Endpunkt-Zeilen-Editor vollständig aus dem Kit
// (`buildEndpointList`). Sein INNENLEBEN — blur-Commit, Adder-Zeile, Trash, Presets,
// Modell-Dropdown — ist dort getestet und wird hier bewusst NICHT nachgetestet; doppelte
// Tests über eine Vendor-Kopie erzeugen nur den Eindruck von Abdeckung. Hier steht, was
// dieses Repo beisteuert: die Verdrahtung, die Sperrliste und die Fähigkeiten-Zeile.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ButtonComponent,
  Setting,
  DropdownComponent,
  ExtraButtonComponent,
  TextAreaComponent,
  TextComponent,
  ToggleComponent,
  makeFakeApp,
  Notice,
} from "../__mocks__/obsidian";
import type { Plugin } from "obsidian";
import { registerI18n } from "../../src/i18n/strings";
import { setLang, t } from "../../src/vendor/kit/i18n";
import {
  DEFAULT_SETTINGS,
  endpointStrings,
  NUMBER_SETTING_MIN,
  clampNumberSetting,
  SettingsTab,
  type NumberSettingKey,
  type PluginSettings,
  type SettingsHost,
} from "../../src/obsidian/settings";
import type { EndpointStatus } from "../../src/vendor/kit/endpoint_diagnostics";
import { sanitizeChoice } from "../../src/vendor/kit/endpoint-source";
import { renderSettingDefinitions } from "../../src/vendor/kit-obsidian/settings_walker";
import { createRequestSession } from "../../src/vendor/kit-obsidian/request-session";
import { LLM_CONNECTION_STRINGS_DE, LLM_CONNECTION_STRINGS_EN } from "../../src/vendor/kit-obsidian/llm-connection-strings";

/** Zeichnet die Seite wie der Host aus `getSettingDefinitions()` (Kit-Zeichner); ein `display()` gibt es nicht mehr. */
const cleanups = new WeakMap<SettingsTab, () => void>();
function draw(tab: SettingsTab): void {
  cleanups.get(tab)?.();
  tab.containerEl.empty();
  cleanups.set(tab, renderSettingDefinitions(tab.containerEl, tab.getSettingDefinitions(), tab, tab.app));
}

const OK_STATUS: EndpointStatus = { reachable: true, kind: "ok", klartext: "Connected" };

beforeEach(() => {
  registerI18n();
  setLang("en");
  Notice.instances.length = 0;
});
afterEach(() => {
  setLang("en");
  vi.restoreAllMocks();
});

function makeFakeHost(overrides: Partial<SettingsHost> = {}): SettingsHost {
  const settings: PluginSettings = { ...DEFAULT_SETTINGS };
  return {
    settings,
    saveSettings: vi.fn().mockResolvedValue(undefined),
    probeEndpoint: vi.fn().mockResolvedValue(OK_STATUS),
    listModels: vi.fn().mockResolvedValue(["m1", "m2"]),
    resolveActive: vi.fn().mockResolvedValue(null),
    modelContext: vi.fn().mockResolvedValue(null),
    resetModelContext: vi.fn(),
    installExamples: vi.fn(),
    requestSession: createRequestSession({ message: (d) => d.kind, notice: () => {} }),
    requestSectionState: () => ({ family: null, familySource: "none", backend: "unknown", backendSource: "none", model: "", sentModel: "" }),
    refreshRequestSource: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

/** Minimaler Plugin-Fake: SettingsTab liest nach `super(plugin.app, plugin)` nie wieder
 *  von `plugin` selbst (nur `this.app`, gesetzt von PluginSettingTab, und `this.host`). */
function makeFakePlugin(): Plugin {
  const app = makeFakeApp();
  // Das Kit-Mock traegt `secretStorage` im Default; die Hand-Kopie hatte keins. Mit Schluesselbund
  // migriert das Plugin `apiKey` nach `secretId` — diese Tests messen die Verdrahtung des Editors
  // ohne Schluesselbund, also fehlt er hier wie vorher.
  delete (app as { secretStorage?: unknown }).secretStorage;
  return { app } as unknown as Plugin;
}

/** Fängt jeden addButton()-Klick-Handler in Erstellungsreihenfolge ab. */
function captureButtonClicks(): Array<() => unknown> {
  const handlers: Array<() => unknown> = [];
  vi.spyOn(ButtonComponent.prototype, "onClick").mockImplementation(function (
    this: InstanceType<typeof ButtonComponent>,
    cb: () => unknown,
  ) {
    this.clickCB = cb;
    handlers.push(cb);
    return this;
  });
  return handlers;
}

/** Fängt jeden addExtraButton()-Klick-Handler (Mülleimer) in Erstellungsreihenfolge ab. */
function captureExtraButtonClicks(): Array<() => unknown> {
  const handlers: Array<() => unknown> = [];
  vi.spyOn(ExtraButtonComponent.prototype, "onClick").mockImplementation(function (
    this: InstanceType<typeof ExtraButtonComponent>,
    cb: () => unknown,
  ) {
    this.clickCB = cb;
    handlers.push(cb);
    return this;
  });
  return handlers;
}

/** Fängt jeden addText()-onChange-Handler ab (crewRoot/maxWrites/… — NICHT die
 *  blur-basierten Endpoint-Zeilen, die editieren über inputEl-blur). */
function captureTextChanges(): Array<(v: string) => unknown> {
  const handlers: Array<(v: string) => unknown> = [];
  vi.spyOn(TextComponent.prototype, "onChange").mockImplementation(function (
    this: InstanceType<typeof TextComponent>,
    cb: (v: string) => unknown,
  ) {
    this.onChangeCB = cb;
    handlers.push(cb);
    return this;
  });
  return handlers;
}

/** Sammelt jede erzeugte TextComponent in Erstellungsreihenfolge (via setValue-Spy),
 *  um ihre `inputEl` für blur-getriebene Endpoint-Edits zu erreichen. */
function captureTexts(): TextComponent[] {
  const items: TextComponent[] = [];
  vi.spyOn(TextComponent.prototype, "setValue").mockImplementation(function (
    this: TextComponent & { _value: string },
    v: string,
  ) {
    this._value = String(v ?? "");
    if (!items.includes(this)) items.push(this);
    return this;
  });
  return items;
}

/** Sammelt Name und Beschreibung jeder erzeugten Setting-Zeile. Der Mock haelt beides in
 *  Feldern statt im DOM — ueber das Element ist der Text also nicht zu finden. */
function captureSettingTexts(): string[] {
  const seen: string[] = [];
  vi.spyOn(Setting.prototype, "setName").mockImplementation(function (this: any, name: any) {
    seen.push(String(name ?? ""));
    this.nameValue = String(name ?? "");
    return this;
  });
  vi.spyOn(Setting.prototype, "setDesc").mockImplementation(function (this: any, desc: any) {
    seen.push(String(desc ?? ""));
    this.descValue = String(desc ?? "");
    return this;
  });
  return seen;
}

/** Sammelt jede erzeugte TextAreaComponent (Sperrliste) in Erstellungsreihenfolge. */
function captureTextAreas(): TextAreaComponent[] {
  const items: TextAreaComponent[] = [];
  vi.spyOn(TextAreaComponent.prototype, "setValue").mockImplementation(function (
    this: TextAreaComponent & { _value: string },
    v: string,
  ) {
    this._value = String(v ?? "");
    if (!items.includes(this)) items.push(this);
    return this;
  });
  return items;
}

describe("DEFAULT_SETTINGS", () => {
  it("matches the exact spec'd defaults (guards against value drift)", () => {
    expect(DEFAULT_SETTINGS).toEqual({
      endpoints: [{ url: "http://localhost:1234/v1" }],
      deniedEndpoints: ["http://localhost:8080", "http://127.0.0.1:8080"],
      choice: {},
      request: { overrides: {}, thinking: {}, lastOnLevel: {}, levelPickerInChat: false },
      crewRoot: "_crews",
      hideCrewFolder: false,
      showStatusBar: true,
      recordCalls: false,
      maxWrites: 10,
      wallClockMinutes: 10,
      callTimeoutS: 300,
      stallTimeoutS: 60,
      undoHistoryDepth: 15,
    });
  });
});

describe("SettingsTab — Zeichnen aus den Definitionen", () => {
  it("renders all four groups without throwing and creates Setting elements", () => {
    const plugin = makeFakePlugin();
    const host = makeFakeHost();
    const tab = new SettingsTab(plugin, host);

    expect(() => draw(tab)).not.toThrow();

    // Jede `new Setting(containerEl)` legt über containerEl.createDiv(...) ein Kind an.
    // Connection: 1 Heading + 1 Endpunkt-Block + 1 Sperrliste = 3 · Crews 4 · Safety 4 ·
    // Advanced 3 = 13 (seit Welle 22 ohne „Verbose logging“). Die Fähigkeiten-Zeile fehlt hier, weil ohne aufgelösten Endpunkt
    // nichts zu sagen ist.
    //
    // Seit dem Umbau auf `getSettingDefinitions()` (2026-08-17) ist der Kit-Endpunkt-Editor
    // EIN Kind statt sechs: er sitzt jetzt in einer eigenen Zeile, die `settingBodyHost`
    // zum leeren Block gemacht hat, statt direkt in den Container zu zeichnen.
    // +1 seit 0.11.0: die Hilfe-Zeile steht als erstes Element vor den Gruppen.
    // +1 seit 0.13.0: die Zeile „Request" (Kit-Abschnitt Anfrage) sitzt in der Gruppe Connection.
    // −1 seit Welle 22: der Schalter „Verbose logging“ ist gestrichen.
    // +1 seit Welle 34: die Zeile „Status bar“ (Kit-Baustein status-bar-item) in der Gruppe Crews.
    // +1 seit Welle 36: die Zeile „Mitschnitt je Modellaufruf“ in der Gruppe Advanced.
    expect(tab.containerEl.children.length).toBe(18);
  });

  it("gibt dem Kit-Endpunkt-Editor eine Zeile, die er auch füllt", () => {
    // Eine Hatch, die nichts zeichnet, fiele in der reinen Zählung oben nicht auf — die
    // leere Wirtszeile zählt mit.
    const tab = new SettingsTab(makeFakePlugin(), makeFakeHost());

    draw(tab);

    // `settingBodyHost` leert die Zeile und nimmt ihr die Zwei-Spalten-Klasse; der Editor
    // füllt sie danach mit mehreren eigenen Zeilen. Eine gewöhnliche Setting-Zeile trägt
    // genau ein Kind (ihr controlEl) — der Block ist also der mit mehreren.
    const gefuellteBloecke = ([...tab.containerEl.children] as unknown[]).filter(
      (el) =>
        (el as { className?: string }).className?.includes("setting-item") === false &&
        ((el as { children?: unknown[] }).children?.length ?? 0) > 1,
    );
    // Zwei gefüllte Blöcke: der Endpunkt-Editor und (seit 0.13.0) der Kit-Abschnitt „Request".
    expect(gefuellteBloecke).toHaveLength(2);
  });

  it("re-rendering clears the previous content first", () => {
    const plugin = makeFakePlugin();
    const host = makeFakeHost();
    const tab = new SettingsTab(plugin, host);

    draw(tab);
    const firstCount = tab.containerEl.children.length;
    draw(tab);

    expect(tab.containerEl.children.length).toBe(firstCount);
  });
});

describe("SettingsTab — Verdrahtung des Kit-Editors", () => {
  it("reicht die eigenen Endpunkte hinein und Aenderungen zurueck", () => {
    const plugin = makeFakePlugin();
    const host = makeFakeHost();
    host.settings.endpoints = [{ url: "http://a:1", apiKey: "k", model: "m" }];
    const tab = new SettingsTab(plugin, host);

    expect(() => draw(tab)).not.toThrow();
    // Der Editor fragt seine Liste ueber get() ab — sie muss unveraendert ankommen,
    // insbesondere MIT Schluessel und Modell (das war vor dem Umbau nicht speicherbar).
    expect(host.settings.endpoints).toEqual([{ url: "http://a:1", apiKey: "k", model: "m" }]);
  });

  it("probt jede Zeile mit ihrem eigenen Eintrag, nicht mit einer blanken URL", async () => {
    const plugin = makeFakePlugin();
    const host = makeFakeHost();
    host.settings.endpoints = [{ url: "http://a:1", apiKey: "geheim" }];
    const tab = new SettingsTab(plugin, host);

    draw(tab);
    await Promise.resolve();

    // Der Schluessel MUSS mitgehen: ein Gateway, das unauthentifiziert 401 antwortet,
    // gaelte sonst als tot und die Zeile bliebe dauerhaft rot.
    expect(host.probeEndpoint).toHaveBeenCalledWith(
      expect.objectContaining({ url: "http://a:1", apiKey: "geheim" }),
    );
  });
});

describe("endpointStrings — Rollentext der Endpunkt-Zeile", () => {
  // vault-crews setzt `searchOnly` nie; der Zweig ist Typschutz gegen das Kit (code-kit 0.36.0 kennt die Rolle).
  // Das Innenleben der Liste gehört dem Kit — geprüft wird nur, dass die Rolle hier nicht im Standby-Text landet.
  it.each([["en"], ["de"]] as const)("search-only liefert den Kit-Text, nicht den Standby-Text (%s)", (lang) => {
    setLang(lang);
    const text = endpointStrings().role({ kind: "search-only" });
    const standby = endpointStrings().role({ kind: "standby", position: 2 });
    const aktiv = endpointStrings().role({ kind: "active" });

    expect(text).not.toBe("");
    expect(text).not.toContain("undefined");
    expect(text).not.toBe(standby);
    expect(text).not.toBe(aktiv);
    expect(text).toBe(
      (lang === "de" ? LLM_CONNECTION_STRINGS_DE : LLM_CONNECTION_STRINGS_EN).endpointList.role({ kind: "search-only" }),
    );
  });

  it("die Standby-Rolle nennt weiterhin ihren Platz (Gegenprobe)", () => {
    expect(endpointStrings().role({ kind: "standby", position: 2 })).toContain("2");
  });
});

describe("SettingsTab — Sperrliste", () => {
  it("uebernimmt die Textarea zeilenweise beim Verlassen des Feldes", () => {
    const plugin = makeFakePlugin();
    const host = makeFakeHost();
    host.settings.deniedEndpoints = ["http://alt:1"];
    const areas = captureTextAreas();
    const tab = new SettingsTab(plugin, host);

    draw(tab);
    const area = areas[areas.length - 1];
    expect(area).toBeTruthy();
    (area as unknown as { _value: string })._value = "http://x:1\nhttp://y:2\n\n  http://z:3  ";
    area!.inputEl.dispatchEvent(new Event("blur"));

    // parseEndpointList trimmt, verwirft Leerzeilen und haelt die Reihenfolge.
    expect(host.settings.deniedEndpoints).toEqual(["http://x:1", "http://y:2", "http://z:3"]);
    expect(host.saveSettings).toHaveBeenCalledTimes(1);
  });

  it("speichert nicht, wenn sich nichts geaendert hat", () => {
    const plugin = makeFakePlugin();
    const host = makeFakeHost();
    host.settings.deniedEndpoints = ["http://alt:1"];
    const areas = captureTextAreas();
    const tab = new SettingsTab(plugin, host);

    draw(tab);
    const area = areas[areas.length - 1];
    (area as unknown as { _value: string })._value = "http://alt:1";
    area!.inputEl.dispatchEvent(new Event("blur"));

    expect(host.saveSettings).not.toHaveBeenCalled();
  });
});

describe("SettingsTab — Faehigkeiten des aktiven Modells", () => {
  it("zeigt nichts, solange kein Endpunkt aufgeloest ist", () => {
    const plugin = makeFakePlugin();
    const host = makeFakeHost();
    host.settings.endpoints = [{ url: "http://a:1", model: "qwen3-8b" }];
    const texts = captureSettingTexts();
    const tab = new SettingsTab(plugin, host);

    draw(tab);

    expect(texts.join(" | ")).not.toContain("Reasoning");
  });

  it("beschreibt das Modell der aktiven Zeile, sobald sie aufgeloest ist", async () => {
    const plugin = makeFakePlugin();
    const host = makeFakeHost({ resolveActive: vi.fn().mockResolvedValue("http://a:1") });
    host.settings.endpoints = [{ url: "http://a:1", model: "qwen3-8b" }];
    const texts = captureSettingTexts();
    const tab = new SettingsTab(plugin, host);
    // Der Host zeichnet nach `update()` neu; der Mock liest nur die Definitionen, deshalb hier nachgestellt.
    vi.spyOn(tab, "update").mockImplementation(() => draw(tab));

    draw(tab);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    const joined = texts.join(" | ");
    expect(joined).toContain("qwen3-8b");
    // Und zwar als Vermutung beschriftet — die Namens-Heuristik behauptet nie mehr,
    // als der Name hergibt.
    expect(joined).toContain("Reasoning");
  });
});

describe("SettingsTab.hide()", () => {
  // Consumer-Pflicht, die das Kit ausdruecklich beschreibt: der Modell-Cache haelt Promises
  // und ueberlebt jeden Tab-Neuaufbau. Wird er beim Schliessen nicht geleert, bleibt ein
  // einmal als „nicht erreichbar" gemessener Endpunkt fuer die restliche Sitzung so stehen —
  // wer seinen LLM-Server startet und die Einstellungen erneut oeffnet, saehe dauerhaft den
  // alten Zustand.
  it("verwirft die gecachten Modell-Listen, damit ein spaeter gestarteter Server sichtbar wird", async () => {
    const plugin = makeFakePlugin();
    const host = makeFakeHost();
    host.settings.endpoints = [{ url: "http://a:1" }];
    const tab = new SettingsTab(plugin, host);

    draw(tab);
    await Promise.resolve();
    const ersteAbfragen = (host.listModels as ReturnType<typeof vi.fn>).mock.calls.length;

    tab.hide();
    draw(tab);
    await Promise.resolve();

    expect((host.listModels as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(ersteAbfragen);
  });
});

describe("Beispiel-Crews installieren (Settings-Knopf)", () => {
  it("ruft denselben Host-Pfad wie der Panel-Knopf und zeigt keinen Befehlspaletten-Hinweis", () => {
    const installExamples = vi.fn();
    const host = makeFakeHost({ installExamples });
    const klicks = new Map<string, () => unknown>();
    vi.spyOn(ButtonComponent.prototype, "onClick").mockImplementation(function (
      this: InstanceType<typeof ButtonComponent>,
      cb: () => unknown,
    ) {
      this.clickCB = cb;
      klicks.set(this.textValue, cb);
      return this;
    });
    draw(new SettingsTab(makeFakePlugin(), host));

    const klick = klicks.get("Install example crews");
    expect(klick, "Knopf „Install example crews“ fehlt").toBeDefined();
    klick?.();

    expect(installExamples).toHaveBeenCalledTimes(1);
    expect(Notice.instances).toHaveLength(0);
  });
});

describe("Crew-Ordner im Datei-Explorer ausblenden", () => {
  it("ist standardmaessig aus und spiegelt die Einstellung", () => {
    const host = makeFakeHost();
    const tab = new SettingsTab(makeFakePlugin(), host);
    expect(DEFAULT_SETTINGS.hideCrewFolder).toBe(false);
    expect(tab.getControlValue("hideCrewFolder")).toBe(false);
    tab.setControlValue("hideCrewFolder", true);
    expect(host.settings.hideCrewFolder).toBe(true);
    expect(tab.getControlValue("hideCrewFolder")).toBe(true);
    expect(host.saveSettings).toHaveBeenCalled();
  });
});

describe("Zahlenfelder — Untergrenzen in setControlValue (Welle 36)", () => {
  // Grenze je Feld. maxWrites = 0 ist ein gewollter Schreibstopp (Parser und Executor kennen ihn), alle anderen
  // Felder verlieren mit 0 ihren Sinn (Zeitlimit 0 beendete jeden Lauf vor dem ersten Schritt).
  const FELDER: Array<{ key: NumberSettingKey; min: number; standard: number }> = [
    { key: "wallClockMinutes", min: 1, standard: 10 },
    { key: "callTimeoutS", min: 10, standard: 300 },
    { key: "stallTimeoutS", min: 5, standard: 60 },
    { key: "maxWrites", min: 0, standard: 10 },
    { key: "undoHistoryDepth", min: 1, standard: 15 },
  ];
  const setze = (key: NumberSettingKey, value: unknown): { wert: unknown; host: SettingsHost } => {
    const host = makeFakeHost();
    const tab = new SettingsTab(makeFakePlugin(), host);
    tab.setControlValue(key, value);
    return { wert: host.settings[key], host };
  };

  for (const { key, min, standard } of FELDER) {
    it(`${key}: 0 ergibt ${min}`, () => {
      expect(setze(key, 0).wert).toBe(min);
    });
    it(`${key}: -5 ergibt ${min}`, () => {
      expect(setze(key, -5).wert).toBe(min);
    });
    it(`${key}: ein Wert unter der Grenze (${min - 1}) ergibt ${min}, die Grenze selbst bleibt`, () => {
      expect(setze(key, min).wert).toBe(min);
      if (min > 0) expect(setze(key, min - 1).wert).toBe(min);
    });
    it(`${key}: ein Wert über der Grenze bleibt stehen, Kommazahl und Text wie bisher (abschneiden, bisherigen Wert behalten)`, () => {
      expect(setze(key, min + 7).wert).toBe(min + 7);
      expect(setze(key, min + 7.9).wert).toBe(min + 7);
      expect(setze(key, Number.NaN).wert).toBe(standard);
      expect(setze(key, "abc").wert).toBe(standard);
      expect(setze(key, "").wert).toBe(standard);
    });
    it(`${key}: ein geklemmter Wert wird gespeichert`, () => {
      const { host } = setze(key, -5);
      expect(host.saveSettings).toHaveBeenCalled();
    });
  }

  // Über rund 24,8 Tagen (2^31 ms) feuert setTimeout sofort: die Fristen haben eine Obergrenze.
  for (const key of ["callTimeoutS", "stallTimeoutS"] as const) {
    it(`${key}: Obergrenze 86400 beim Setzen`, () => {
      expect(setze(key, 86400).wert).toBe(86400);
      expect(setze(key, 86401).wert).toBe(86400);
      expect(setze(key, 10 ** 9).wert).toBe(86400);
    });
  }
  it("Felder ohne Obergrenze bleiben ohne (wallClockMinutes, maxWrites, undoHistoryDepth)", () => {
    expect(setze("wallClockMinutes", 100000).wert).toBe(100000);
    expect(clampNumberSetting("maxWrites", 10 ** 6, 10)).toBe(10 ** 6);
  });

  it("Standardwerte liegen auf oder über ihrer Grenze", () => {
    for (const { key, min, standard } of FELDER) {
      expect(DEFAULT_SETTINGS[key], key).toBe(standard);
      expect(standard).toBeGreaterThanOrEqual(min);
      expect(NUMBER_SETTING_MIN[key]).toBe(min);
    }
  });
});

describe("Schreibgrenze: Beschreibung nennt den Schreibstopp bei 0 (Welle 36)", () => {
  it("steht in Englisch und Deutsch in der Beschreibung", () => {
    setLang("en");
    expect(t("settings.safety.maxWrites.desc")).toMatch(/0 .*(stops|blocks).*all crews/i);
    setLang("de");
    expect(t("settings.safety.maxWrites.desc")).toMatch(/0 .*(stoppt|sperrt).*alle(r)? Crews/i);
  });
});

describe("Endpunkte vom LLM Endpoint Manager (Settings)", () => {
  it("speichert die Wahl gegenueber dem Manager im Feld choice und hat sie standardmaessig leer", () => {
    expect(DEFAULT_SETTINGS.choice).toEqual({});
  });

  it("zeigt bei installiertem Manager den Manager-Baustein statt der lokalen Liste", () => {
    const plugin = makeFakePlugin();
    const app = plugin.app as unknown as { plugins?: unknown };
    app.plugins = { plugins: { "llm-endpoint-manager": { api: {
      version: 1, list: () => [], get: () => null, resolve: async () => ({ error: "no-endpoint" }),
      materialize: async () => ({ error: "not-found" }), models: async () => [], importEndpoints: async () => ({ error: "no-endpoint" }),
      on: () => () => {},
    } } } };
    const names: string[] = [];
    vi.spyOn(Setting.prototype, "setName").mockImplementation(function (this: InstanceType<typeof Setting>, n: string) {
      names.push(String(n));
      return this;
    });
    draw(new SettingsTab(plugin, makeFakeHost()));
    expect(names).toContain("Endpoints come from the LLM Endpoint Manager");
  });
});

describe("sanitizeChoice", () => {
  it("laesst nur nichtleere Textfelder durch", () => {
    expect(sanitizeChoice({ endpointId: "e1", model: "m", extra: 1 })).toEqual({ endpointId: "e1", model: "m" });
    expect(sanitizeChoice({ endpointId: 5, model: "" })).toEqual({});
  });
  it("macht aus Nicht-Objekten eine leere Wahl", () => {
    expect(sanitizeChoice(null)).toEqual({});
    expect(sanitizeChoice("x")).toEqual({});
    expect(sanitizeChoice(undefined)).toEqual({});
  });
});

describe("SettingsTab — Abschnitt „Request“ (Modus structured)", () => {
  it("zeichnet Modus, Felder und letzte Anfrage aus dem Kit-Abschnitt; ohne bekannte Familie gibt es keine Denkstufen-Zeile (Kit 0.76.0: sie zeigte etwas, das nie gesendet wird)", () => {
    const host = makeFakeHost();
    const texts = captureSettingTexts();
    const tab = new SettingsTab(makeFakePlugin(), host);

    draw(tab);

    const joined = texts.join(" | ");
    expect(joined).toContain("Structured");
    expect(joined).toContain("Temperature (temperature)");
    expect(joined).not.toContain("Thinking level");
    expect(joined).toContain("Last request");
  });

  it("zeigt die Zeile „Zufallsstartwert (seed)“ des Kits (obsidian-kit 0.97.0), in Englisch und Deutsch", () => {
    const texts = captureSettingTexts();
    draw(new SettingsTab(makeFakePlugin(), makeFakeHost()));
    expect(texts.join(" | ")).toContain("Random seed (seed)");
    setLang("de");
    const de = captureSettingTexts();
    draw(new SettingsTab(makeFakePlugin(), makeFakeHost()));
    expect(de.join(" | ")).toContain("Zufallsstartwert (seed)");
  });

  it("zeigt die Denkstufe, wenn Familie und Backend Stufen kennen (Qwen auf LM Studio: aus, niedrig, mittel, hoch)", () => {
    const host = makeFakeHost({
      requestSectionState: () => ({
        family: "qwen3.8", familySource: "name", backend: "lmstudio", backendSource: "probe", model: "qwen/qwen3.8-27b", sentModel: "qwen/qwen3.8-27b",
      }),
    });
    const texts = captureSettingTexts();
    const dropdowns: DropdownComponent[] = [];
    vi.spyOn(DropdownComponent.prototype, "setValue").mockImplementation(function (this: DropdownComponent & { _value: string }, v: string) {
      this._value = String(v ?? "");
      if (!dropdowns.includes(this)) dropdowns.push(this);
      return this;
    });
    draw(new SettingsTab(makeFakePlugin(), host));

    expect(texts.join(" | ")).toContain("Thinking level");
    const stufen = dropdowns.find((d) => "medium" in d.options && "off" in d.options);
    expect(stufen, "Dropdown mit der Stufenliste").toBeDefined();
    expect(Object.keys(stufen?.options ?? {})).toEqual(["off", "low", "medium", "high"]);
  });

  it("löst die Quelle für den Abschnitt je Öffnen genau einmal auf und beim nächsten Öffnen wieder", () => {
    const host = makeFakeHost();
    const tab = new SettingsTab(makeFakePlugin(), host);

    draw(tab);
    draw(tab); // ein Rebuild im selben Öffnen — keine zweite Auflösung
    expect(host.refreshRequestSource).toHaveBeenCalledTimes(1);

    tab.hide();
    draw(tab); // neues Öffnen
    expect(host.refreshRequestSource).toHaveBeenCalledTimes(2);
  });

  it("liest Familie und Backend vom Host (letzter Lauf), nicht aus den Einstellungen", () => {
    const host = makeFakeHost({
      requestSectionState: vi.fn().mockReturnValue({
        family: "qwen3.8", familySource: "name", backend: "lmstudio", backendSource: "probe", model: "qwen/qwen3.8-27b", sentModel: "qwen/qwen3.8-27b",
      }),
    });
    const texts = captureSettingTexts();
    const tab = new SettingsTab(makeFakePlugin(), host);

    draw(tab);

    expect(host.requestSectionState).toHaveBeenCalled();
    expect(texts.join(" | ")).toContain("Family: Qwen 3.8 (estimated from the name) · Backend: LM Studio (detected)");
  });
});

