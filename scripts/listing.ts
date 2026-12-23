/**
 * Aufnahmen für die Store-Bilder und den README-Clip (clipwerk). Die README-Bilder bleiben bei `shots.ts`. Vertrag:
 * `docs/images/README.md` § Store listing. Gemeinsame Schritte (dunkel, Fenstermaß, Herkunft, Bild samt JSON): `tools/obsidian-cdp/listing.ts`.
 *
 * ## Die Antworten sind echt
 *
 * Kein Stub: die Crew rechnet auf einem Modell in LM Studio. Der Treiber lädt es, wenn keines geladen ist (und entlädt nur, was
 * er selbst geladen hat); ist ein anderes Sprachmodell geladen, bricht er ab. Dazwischen steht nur ein Durchreicher auf
 * localhost, der CORS-Kopfzeilen ergänzt (ohne sie zeigt das Panel keinen Live-Text); an LM Studio wird nichts umgestellt.
 * Kein Text wird bearbeitet: trifft eine Antwort die Prüfung (`listing-pruefung.ts`) nicht, gibt es kein Bild.
 *
 * ```bash
 * npm run build && npm run shots -- --setup
 * # Zweitinstanz mit eigenem Profil und Port, Lock, Arbeitsbaum committet (Dach: tools/obsidian-cdp/messlauf.sh, RUNNER=listing)
 * npm run listing -- --port <port> --only messung        # 3 Läufe samt Undo, Maße, kein Bild
 * npm run listing -- --port <port> [--only <namen>]      # Aufnahmen; --list nennt die Namen
 * ```
 *
 * `CREWS_MODELL` wählt ein anderes Modell.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { argv, cwd, env, exit } from "node:process";

import { type Cdp, attachTo, bereiteInstanzVor, closeExtraLeaves, pollUntil, requireVisible, setPluginSetting } from "../../../tools/obsidian-cdp/cdp.js";
import { bereichSetzen, dunkelBereit, herkunftAus, nimmMotiv, schriftAn, sequenzSchrift, type Herkunft, type Motiv } from "../../../tools/obsidian-cdp/listing.js";
import type { Schritt } from "../../../tools/obsidian-cdp/sequenz.js";
import { aufnehmen, ergebnisSchreiben } from "../../../tools/obsidian-cdp/sequenz-aufnahme.js";
import { capture, type Rect } from "../../../tools/obsidian-cdp/shot.js";
import { buildHerkunft, stagingVaultDir } from "../../../tools/obsidian-cdp/vault.js";
import { abschnitt, PLATZHALTER, pruefeDigest, punkte, TEAM_ID, ZIEL } from "./listing-pruefung.js";

const PLUGIN_ID = "vault-crews";
const REPO_NAME = "vault-crews";
const VIEW = "vault-crews-panel";
const OUT_DIR = "out/listing";
const FIXTURE = "docs/images/fixture/notes";
const LISTING = "docs/images/fixture/listing/notes";
const CREW_NOTIZ = `_crews/teams/${TEAM_ID}.md`;
const DICHTE = 4;
/** Standbilder: Notiz und Panel nebeneinander, hoch genug für den gedimmten Hintergrund der Bilder 1 und 3 (Höhe ≥ 1,227 × Breite). */
const BILD = { breite: 600, hoehe: 740, leiste: 300 };
/**
 * Clip: breit, Notiz links, Panel rechts. Die Karte schreibt 12 px, für 26 px im Clip darf der Ausschnitt höchstens 797 × 317 sein.
 * Gemessen an 830 × 340: die Karte braucht 281 px, das Panel schneidet 32 px über der Unterkante ab, die erste Listenzeile der Notiz beginnt bei 315,5 px.
 */
const SEQUENZ = { name: "digest-undo", breite: 790, hoehe: 314, leiste: 320 };
/** Fenster des Clips im Video (clipwerk, Kasten für breite Sequenzen) und kleinste Schrift darin. */
const CLIP_KASTEN = { breite: 1728, hoehe: 688, schrift: 26 };
const MESSLAEUFE = 3;
const MODELL = env.CREWS_MODELL ?? "qwen/qwen4-35b-a3b";
const KONTEXTLAENGE = 16384;
const FRIST_LAUF_MS = 150_000;
const KONFIG = ["theme", "cssTheme", "showRibbon", "readableLineLength", "showInlineTitle", "showViewHeader", "livePreview", "propertiesInDocument"];
/** Der Schließen-Knopf eines Dialogs: Obsidian 1.15.1 nennt ihn `.modal-header-button`. */
const SCHLIESSEN = ".modal-header-button, .modal-close-button";

const P = `app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}]`;
const HAUPT = `app.workspace.getMostRecentLeaf(app.workspace.rootSplit)`;
const sichtbar = (selektor: string): string => `[...document.querySelectorAll(${JSON.stringify(selektor)})].find((e) => e.getBoundingClientRect().width > 1)`;
const RUN = sichtbar(".vault-crews-run");
const UNDO = sichtbar(".vault-crews-undo");
const KARTE = sichtbar(".vault-crews-summary");
const DIALOG = sichtbar(".modal-container .modal");
const RESTORE = `[...document.querySelectorAll(".modal-container .modal-button-container button")].find((b) => /^Restore/.test(b.textContent.trim()))`;
/** Überschrift „Digest“ samt Inhalt in der Leseansicht: bis zur nächsten Überschrift gleicher Ebene. */
const ABSCHNITT_JS = `(() => {
  const h = [...document.querySelectorAll(".workspace-split.mod-root .markdown-preview-view h2")].find((e) => e.textContent.trim() === "Digest" && e.getBoundingClientRect().width > 1);
  if (!h) return null;
  const teile = [h];
  for (let e = (h.closest(".el-h2") ?? h).nextElementSibling; e && !e.querySelector("h2") && e.tagName !== "H2"; e = e.nextElementSibling) teile.push(e);
  const r = teile.map((e) => e.getBoundingClientRect()).filter((x) => x.height > 0);
  const x = Math.min(...r.map((a) => a.left)), y = Math.min(...r.map((a) => a.top));
  return { x, y, width: Math.max(...r.map((a) => a.right)) - x, height: Math.max(...r.map((a) => a.bottom)) - y, text: teile.slice(1).map((e) => e.textContent).join(" ").trim() };
})()`;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const flag = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const erwarte: (ok: unknown, was: string) => asserts ok = (ok, was) => { if (!ok) throw new Error(was); };
const ablage = (): string => env.LISTING_DIAGNOSE ?? join(cwd(), OUT_DIR);

let endpunkt = "";
/** Was das Modell je Lauf geliefert hat; geht nach `out/listing/modell.json`. */
const protokoll: Record<string, unknown> = {};

// --- Modell und Durchreicher ---------------------------------------------------

const lms = (...a: string[]): string => execFileSync(join(homedir(), ".lmstudio", "bin", "lms"), a, { encoding: "utf-8", timeout: 300_000 });

/** Lädt das Modell, wenn keines geladen ist; liefert, was am Ende zurückzunehmen ist. */
function modellBereit(id: string): () => void {
  const geladen = (JSON.parse(lms("ps", "--json")) as { identifier: string; type?: string }[]).filter((m) => m.type !== "embedding");
  if (geladen.some((m) => m.identifier === id)) { console.log(`Modell ${id} war schon geladen`); return () => undefined; }
  erwarte(geladen.length === 0, `LM Studio hat ein anderes Modell geladen (${geladen.map((m) => m.identifier).join(", ")}): nichts entladen, nichts aufgenommen`);
  const t0 = Date.now();
  lms("load", id, "--identifier", id, "--context-length", String(KONTEXTLAENGE), "--ttl", "1200", "-y");
  console.log(`Modell ${id} geladen in ${Math.round((Date.now() - t0) / 1000)} s`);
  return () => { lms("unload", id); console.log(`Modell ${id} entladen`); };
}

async function durchreicher(): Promise<{ url: string; close: () => void }> {
  const server = createServer((ein, aus) => {
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET, POST, OPTIONS" };
    if (ein.method === "OPTIONS") { aus.writeHead(204, cors); aus.end(); return; }
    const weiter = request({ host: "127.0.0.1", port: 1234, path: ein.url, method: ein.method, headers: { ...ein.headers, host: "127.0.0.1:1234" } }, (antwort) => {
      aus.writeHead(antwort.statusCode ?? 502, { ...antwort.headers, ...cors });
      antwort.pipe(aus);
    });
    weiter.on("error", () => { if (!aus.headersSent) aus.writeHead(502, cors); aus.end(); });
    aus.on("close", () => weiter.destroy());
    ein.pipe(weiter);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const adresse = server.address();
  erwarte(adresse && typeof adresse === "object", "Durchreicher ohne Port");
  return { url: `http://127.0.0.1:${adresse.port}`, close: () => { server.closeAllConnections(); server.close(); } };
}

// --- Vault und Szene -------------------------------------------------------------

const vaultDir = (): string => stagingVaultDir(REPO_NAME);
const pluginDatei = (name: string): string => join(vaultDir(), ".obsidian", "plugins", PLUGIN_ID, name);
const zielAufPlatte = (): string => readFileSync(join(vaultDir(), ZIEL), "utf-8");

/** Alle Notizen des Staging-Vaults durch die aus `quelle` ersetzen. */
function notizenAus(quelle: string): void {
  for (const e of readdirSync(vaultDir())) if (e !== ".obsidian") rmSync(join(vaultDir(), e), { recursive: true, force: true });
  cpSync(join(cwd(), quelle), vaultDir(), { recursive: true });
}

const zeigerWeg = (cdp: Cdp): Promise<unknown> => cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1, buttons: 0 });

interface Fenster { breite: number; hoehe: number; leiste: number }

/**
 * Ausgangszustand jedes Motivs: Fixture frisch, Plugin neu geladen (kein letzter Lauf, Panel liest die Crew neu),
 * `datei` im Hauptbereich, Panel rechts; liefert den Ausschnitt über beide.
 */
async function szene(cdp: Cdp, fenster: Fenster, datei: string, modus: "preview" | "source"): Promise<Rect> {
  await zeigerWeg(cdp);
  await cdp.evaluate(`
    for (const b of document.querySelectorAll(".modal-container .modal-header-button, .modal-container .modal-close-button")) b.click();
    app.workspace.detachLeavesOfType(${JSON.stringify(VIEW)});
    await app.plugins.disablePlugin(${JSON.stringify(PLUGIN_ID)});
    return true;
  `);
  notizenAus(LISTING);
  rmSync(pluginDatei("data.json"), { force: true });
  rmSync(pluginDatei("snapshots"), { recursive: true, force: true });
  const soll = readFileSync(join(cwd(), LISTING, ZIEL), "utf-8");
  erwarte(await pollUntil<boolean>(cdp, `
    const f = app.vault.getAbstractFileByPath(${JSON.stringify(ZIEL)});
    return !!f && (await app.vault.read(f)) === ${JSON.stringify(soll)} && !!app.vault.getAbstractFileByPath(${JSON.stringify(CREW_NOTIZ)});
  `, 20_000, 500), "Vault zeigt die Listing-Fixture nicht");
  await sleep(800);
  await cdp.evaluate(`await app.plugins.enablePlugin(${JSON.stringify(PLUGIN_ID)}); await new Promise((r) => setTimeout(r, 1500)); return true;`);
  await setPluginSetting(cdp, PLUGIN_ID, "endpoints", [{ url: endpunkt, model: MODELL }]);
  await cdp.evaluate(`
    app.vault.setConfig("livePreview", false);
    app.vault.setConfig("propertiesInDocument", ${JSON.stringify(modus === "source" ? "source" : "hidden")});
    let leaf = ${HAUPT}; if (!leaf || !leaf.parent) leaf = app.workspace.getLeaf(true);
    await leaf.openFile(app.vault.getAbstractFileByPath(${JSON.stringify(datei)}), { state: { mode: ${JSON.stringify(modus)}, source: true } });
    app.workspace.setActiveLeaf(leaf, { focus: true });
    return true;
  `);
  await closeExtraLeaves(cdp).catch(() => undefined);
  await cdp.evaluate(`
    app.workspace.leftSplit.collapse();
    const rs = app.workspace.rightSplit;
    rs.expand();
    const blatt = app.workspace.getRightLeaf(false);
    await blatt.setViewState({ type: ${JSON.stringify(VIEW)}, active: true });
    app.workspace.revealLeaf(blatt);
    await new Promise((r) => setTimeout(r, 800));
    for (let i = 0; i < 3; i++) { rs.setSize(${fenster.leiste}); await new Promise((r) => setTimeout(r, 300)); }
    app.workspace.setActiveLeaf(${HAUPT}, { focus: true });
    return true;
  `);
  erwarte(await pollUntil<boolean>(cdp, `return !!${RUN} && !!${sichtbar(".vault-crews-panel")}?.textContent.includes("Reading digest");`, 15_000, 300), "Panel zeigt die Crew nicht");
  const box = await bereichSetzen(cdp, fenster.breite, fenster.hoehe, { umfang: "mit-leiste" });
  await sleep(600);
  return box;
}

// --- Bedienung -------------------------------------------------------------------

/** Rechteck eines Elements oder eines schon gemessenen Bereichs (`finde` liefert eines von beiden). */
async function lage(cdp: Cdp, was: string, finde: string): Promise<Rect> {
  const r = await cdp.evaluate<Rect | null>(`const e = ${finde}; if (!e) return null; const r = e.getBoundingClientRect ? e.getBoundingClientRect() : e; return { x: r.x, y: r.y, width: r.width, height: r.height };`);
  erwarte(r, `${was}: Stelle fehlt`);
  return r;
}

/** Echter Mausklick auf die Mitte; liefert den Punkt. */
async function klick(cdp: Cdp, was: string, finde: string): Promise<{ x: number; y: number }> {
  const r = await lage(cdp, was, finde);
  const p = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  const m = { ...p, button: "left", clickCount: 1 };
  await cdp.send("Input.dispatchMouseEvent", { ...m, type: "mouseMoved", button: "none" });
  await cdp.send("Input.dispatchMouseEvent", { ...m, type: "mousePressed" });
  await cdp.send("Input.dispatchMouseEvent", { ...m, type: "mouseReleased" });
  return p;
}

const beschaeftigt = `${P}.queue.isBusy()`;

/** Bis der Lauf zu Ende ist und die Karte steht; wirft, wenn er nicht `ok` endet. */
async function laufEnde(cdp: Cdp): Promise<void> {
  erwarte(await pollUntil<boolean>(cdp, `return ${beschaeftigt} === false && Object.keys(${P}.lastRuns ?? {}).length > 0 && !!${KARTE};`, FRIST_LAUF_MS, 100), "der Lauf endet nicht");
  const lauf = await cdp.evaluate<{ status: string; errorKind: string | null }>(`const l = Object.values(${P}.lastRuns)[0]; return { status: l.status, errorKind: l.errorKind ?? null };`);
  erwarte(lauf.status === "ok", `der Lauf endet mit ${lauf.status} (${lauf.errorKind ?? "ohne Fehlerklasse"})`);
}

/** Der Abschnitt auf der Platte ist gefüllt und englisch, und die Leseansicht zeigt ihn. */
async function ergebnisPruefen(cdp: Cdp, vorher: string): Promise<string> {
  const digest = pruefeDigest(vorher, zielAufPlatte());
  // Die Leseansicht zeigt die Punkte ohne Zeichen: gesucht wird der Anfang des ersten Punkts.
  const wort = (punkte(digest)?.[0] ?? "").split(/\s+/).slice(0, 3).join(" ");
  erwarte(await pollUntil<boolean>(cdp, `return (${ABSCHNITT_JS})?.text.includes(${JSON.stringify(wort)}) ?? false;`, 8_000, 200), "die Leseansicht zeigt den neuen Abschnitt nicht");
  return digest;
}

/** Der Dialog steht im Ausschnitt, nennt genau die eine Datei, und sein Titel läuft nicht unter den Schließen-Knopf. */
async function dialogPruefen(cdp: Cdp, box: Rect): Promise<void> {
  const d = await cdp.evaluate<{ r: Rect; unterKreuz: number; text: string }>(`
    const d = ${DIALOG};
    const r = d.getBoundingClientRect();
    const x = d.querySelector(${JSON.stringify(SCHLIESSEN)})?.getBoundingClientRect();
    const bereich = document.createRange();
    bereich.selectNodeContents(d.querySelector(".modal-title"));
    const unterKreuz = x ? Math.max(0, ...[...bereich.getClientRects()].filter((z) => z.bottom > x.top && z.top < x.bottom).map((z) => Math.min(z.right, x.right) - Math.max(z.left, x.left))) : 0;
    return { r: { x: r.x, y: r.y, width: r.width, height: r.height }, unterKreuz: Math.round(unterKreuz), text: d.textContent };
  `);
  erwarte(d.text.includes(ZIEL) && d.text.includes("Restore 1 file"), `Dialog zeigt nicht die eine Datei: ${d.text}`);
  erwarte(d.unterKreuz === 0, `Dialogtitel läuft ${d.unterKreuz} px unter den Schließen-Knopf`);
  erwarte(d.r.x >= box.x && d.r.y >= box.y && d.r.x + d.r.width <= box.x + box.width + 1 && d.r.y + d.r.height <= box.y + box.height + 1,
    `Dialog ragt aus dem Ausschnitt: ${JSON.stringify(d.r)} in ${JSON.stringify(box)}`);
}

/** Nach *Restore*: Dialog zu, Datei bytegleich zum Stand vor dem Lauf, Leseansicht zeigt wieder den Platzhalter. */
async function zurueckPruefen(cdp: Cdp, vorher: string): Promise<void> {
  erwarte(await pollUntil<boolean>(cdp, `return !${DIALOG} && ${beschaeftigt} === false;`, 15_000, 100), "Klick auf Restore ohne Wirkung");
  let jetzt = "";
  for (let i = 0; i < 50 && jetzt !== vorher; i++) { await sleep(100); jetzt = zielAufPlatte(); }
  erwarte(jetzt === vorher, "nach Undo ist die Datei nicht bytegleich zum Stand vor dem Lauf");
  const platzhalter = PLATZHALTER.replaceAll("_", "");
  erwarte(await pollUntil<boolean>(cdp, `return (${ABSCHNITT_JS})?.text === ${JSON.stringify(platzhalter)};`, 8_000, 200), "die Leseansicht zeigt nach Undo nicht den alten Abschnitt");
}

/** Ausschnitt in Aufnahmepixeln, als Vorschlag für `stueck.json`. */
const pixel = (r: Rect, box: Rect): number[] => [r.x - box.x, r.y - box.y, r.width, r.height].map((n) => Math.round(n * DICHTE));

// --- Standbilder -----------------------------------------------------------------

const MOTIVE: Motiv<Cdp>[] = [
  {
    name: "vorher", mobil: false, hauptstelle: ".workspace-split.mod-root .markdown-preview-view p",
    async run(cdp) {
      const box = await szene(cdp, BILD, ZIEL, "preview");
      console.log(`      · Ausschnitt Abschnitt ${JSON.stringify(pixel(await lage(cdp, "Abschnitt", ABSCHNITT_JS), box))}`);
      return box;
    },
  },
  {
    name: "bedienung", mobil: false, hauptstelle: ".workspace-split.mod-root .cm-line",
    async run(cdp) {
      const box = await szene(cdp, BILD, CREW_NOTIZ, "source");
      const stelle = await lage(cdp, "write_scope bis Auftrag", `(() => {
        const z = [...document.querySelectorAll(".workspace-split.mod-root .cm-line")];
        const a = z.find((e) => e.textContent.startsWith("write_scope")), b = z.find((e) => e.textContent.includes("Two bullets in English"));
        if (!a || !b) return null;
        const p = a.getBoundingClientRect(), q = b.getBoundingClientRect();
        return { x: p.x, y: p.y, width: p.width, height: q.bottom - p.y };
      })()`);
      console.log(`      · Ausschnitt write_scope bis Auftrag ${JSON.stringify(pixel(stelle, box))}`);
      console.log(`      · Run ${JSON.stringify(pixel(await lage(cdp, "Run", RUN), box))}`);
      return box;
    },
  },
  {
    name: "ergebnis", mobil: false, hauptstelle: ".workspace-split.mod-root .markdown-preview-view li",
    async run(cdp) {
      const box = await szene(cdp, BILD, ZIEL, "preview");
      const vorher = zielAufPlatte();
      await klick(cdp, "Run", RUN);
      await laufEnde(cdp);
      const digest = await ergebnisPruefen(cdp, vorher);
      await zeigerWeg(cdp);
      await sleep(600);
      protokoll.ergebnis = { modell: MODELL, antwort: digest };
      console.log(`      · Antwort: ${digest}`);
      console.log(`      · Ausschnitt Abschnitt ${JSON.stringify(pixel(await lage(cdp, "Abschnitt", ABSCHNITT_JS), box))}`);
      console.log(`      · Ausschnitt Karte ${JSON.stringify(pixel(await lage(cdp, "Karte", KARTE), box))}`);
      return box;
    },
  },
];

// --- Sequenz für den Clip --------------------------------------------------------

async function sequenz(cdp: Cdp, herkunft: Herkunft): Promise<string> {
  const box = await szene(cdp, SEQUENZ, ZIEL, "preview");
  const vorher = zielAufPlatte();
  const stellen: { key: string; stelle: number[] }[] = [];
  const klicks: { key: string; x: number; y: number }[] = [];
  const merke = async (key: string, finde: string): Promise<void> => { stellen.push({ key, stelle: pixel(await lage(cdp, key, finde), box) }); };
  const klickMit = async (key: string, finde: string): Promise<void> => {
    await merke(key, finde);
    const p = await klick(cdp, key, finde);
    klicks.push({ key, x: Number(((p.x - box.x) / box.width).toFixed(4)), y: Number(((p.y - box.y) / box.height).toFixed(4)) });
  };
  await merke("Abschnitt", ABSCHNITT_JS);
  let gestartet = 0;
  let fertig = 0;
  let laufbildSicher = false;
  let digest = "";
  let kartePx = 0;
  const schritte: Schritt[] = [
    {
      key: "Run", kind: "key", target: "Run", halt: 0,
      aktion: async () => {
        gestartet = Date.now();
        await klickMit("Run", RUN);
        await zeigerWeg(cdp);
        erwarte(await pollUntil<boolean>(cdp, `return !!${sichtbar(".vault-crews-task-row")};`, 10_000, 30), "kein Bild vom laufenden Lauf (Panel zeigt keine Schritte)");
      },
    },
    {
      key: "Ok", kind: "key", target: "Abschnitt", halt: 1,
      aktion: async () => {
        // Läuft die Crew hier noch, ist das vorige Bild sicher während des Laufs entstanden.
        laufbildSicher = await cdp.evaluate<boolean>(`return ${beschaeftigt};`);
        await laufEnde(cdp);
        fertig = await cdp.evaluate<number>(`return Object.values(${P}.lastRuns)[0].when;`);
        digest = await ergebnisPruefen(cdp, vorher);
        await sleep(400);
        await merke("Abschnitt-gefuellt", ABSCHNITT_JS);
        await merke("Karte", KARTE);
        const a = await lage(cdp, "Abschnitt", ABSCHNITT_JS);
        erwarte(a.y + a.height <= box.y + box.height, `der gefüllte Abschnitt ragt ${Math.ceil(a.y + a.height - box.y - box.height)} px unter den Ausschnitt`);
        // Nicht die Box, sondern das Bild zählt: das Panel schneidet vor der Unterkante ab.
        const karteGanz = await cdp.evaluate<boolean>(`const k = ${KARTE}; const r = k.getBoundingClientRect(); const t = document.elementFromPoint(r.x + r.width / 2, r.bottom - 2); return !!t && (t === k || k.contains(t));`);
        erwarte(karteGanz, "die Ergebniskarte ist unten abgeschnitten");
        kartePx = await schriftAn(cdp, ".vault-crews-summary-files");
      },
    },
    {
      key: "Undo", kind: "key", target: "Undo", halt: 0.6,
      aktion: async () => {
        await klickMit("Undo", UNDO);
        erwarte(await pollUntil<boolean>(cdp, `return !!${RESTORE};`, 10_000, 100), "Undo öffnet keinen Dialog");
        await zeigerWeg(cdp);
        await sleep(500);
        await dialogPruefen(cdp, box);
        await merke("Dialog", DIALOG);
      },
    },
    {
      key: "Restore", kind: "key", target: "Restore", halt: 1,
      aktion: async () => {
        await klickMit("Restore", RESTORE);
        await zeigerWeg(cdp);
        await zurueckPruefen(cdp, vorher);
        await sleep(500);
        await merke("Abschnitt-zurueck", ABSCHNITT_JS);
      },
    },
  ];
  const dpr = await cdp.evaluate<number>("return window.devicePixelRatio;");
  const herk: Record<string, unknown> = {
    ...herkunft, license: "AGPL-3.0-or-later", theme: "Standard dunkel (Obsidian)", zoom: 1, inhalt: LISTING,
    modell: MODELL, endpunkt: "LM Studio, lokal (Durchreicher nur für CORS)", modell_vorgeladen: true, klicks, stellen,
  };
  const ergebnis = await aufnehmen(cdp, SEQUENZ.name, schritte, { outDir: join(OUT_DIR, SEQUENZ.name), modus: "schritt", clip: box, scale: DICHTE / dpr, anschlag: 0.1, vorhalt: 0.8, herkunft: herk });
  herk.wartezeit_ms = fertig - gestartet;
  herk.antwort = digest;
  herk.laufbild_waehrend_lauf = laufbildSicher;
  protokoll[SEQUENZ.name] = { modell: MODELL, antwort: digest, wartezeit_ms: herk.wartezeit_ms };
  // Die kleinste Schrift, die man im Clip lesen muss: die Ergebniskarte im Panel.
  const schrift = await sequenzSchrift(cdp, async () => kartePx, ergebnis.pixel_je_css);
  erwarte(Math.abs(schrift.dichte - DICHTE) < 0.05, `Sequenz: Dichte ${schrift.dichte} statt ${DICHTE}`);
  const imClip = schrift.schrift_px * Math.min(CLIP_KASTEN.breite / box.width, CLIP_KASTEN.hoehe / box.height);
  erwarte(imClip >= CLIP_KASTEN.schrift - 0.05, `Panel-Schrift im Clip ${imClip.toFixed(1)} px, mindestens ${CLIP_KASTEN.schrift}`);
  console.log(`      · Wartezeit Run bis Ok ${String(herk.wartezeit_ms)} ms, Schrift im Clip ${imClip.toFixed(1)} px, Laufbild ${laufbildSicher ? "während des Laufs" : "nicht sicher während des Laufs (ansehen)"}, Antwort: ${digest}`);
  for (const s of stellen) console.log(`      · Stelle ${s.key} ${JSON.stringify(s.stelle)}`);
  return ergebnisSchreiben(join(OUT_DIR, SEQUENZ.name), { ...ergebnis, ...schrift });
}

// --- Messlauf --------------------------------------------------------------------

/** Maße im Clipfenster nach dem Lauf: passt die Ergebniskarte samt Knöpfen, und welche Zeile in Panel oder Notiz schneidet eine Kante? */
const masse = (cdp: Cdp, box: Rect): Promise<Record<string, unknown>> => cdp.evaluate(`
  const unten = ${box.y + box.height}, oben = ${box.y};
  const panel = ${sichtbar(".vault-crews-panel")};
  const karte = ${KARTE};
  const undo = ${UNDO};
  const geschnitten = [];
  for (const wurzel of [panel, ${sichtbar(".workspace-split.mod-root .markdown-preview-view")}]) {
    const gang = document.createTreeWalker(wurzel, NodeFilter.SHOW_TEXT);
    for (let n = gang.nextNode(); n; n = gang.nextNode()) {
      if (!n.textContent.trim()) continue;
      const b = document.createRange(); b.selectNodeContents(n);
      for (const z of b.getClientRects()) if (z.height > 0 && ((z.top < unten - 1 && z.bottom > unten + 1) || (z.top < oben - 1 && z.bottom > oben + 1))) { geschnitten.push(n.textContent.trim()); break; }
    }
  }
  const abschnitt = ${ABSCHNITT_JS};
  return {
    karte_hoehe_noetig: Math.ceil(karte.getBoundingClientRect().bottom - oben),
    undo_unterkante: Math.ceil(undo.getBoundingClientRect().bottom - oben),
    abschnitt_unterkante: abschnitt ? Math.ceil(abschnitt.y + abschnitt.height - oben) : null,
    fenster_hoehe: ${box.height},
    panel_oberkante: Math.round(panel.getBoundingClientRect().top - oben),
    geschnittene_zeilen: geschnitten,
    schrift_karte_px: parseFloat(getComputedStyle(karte.querySelector(".vault-crews-summary-files")).fontSize),
  };
`);

async function messung(cdp: Cdp): Promise<void> {
  mkdirSync(ablage(), { recursive: true });
  const ergebnisse: Record<string, unknown>[] = [];
  let rot = 0;
  for (let n = 1; n <= MESSLAEUFE; n++) {
    const m: Record<string, unknown> = { n };
    try {
      const box = await szene(cdp, SEQUENZ, ZIEL, "preview");
      const vorher = zielAufPlatte();
      const t0 = Date.now();
      await klick(cdp, "Run", RUN);
      m.schritte_sichtbar = (await pollUntil<boolean>(cdp, `return !!${sichtbar(".vault-crews-task-row")};`, 10_000, 30)) === true;
      let ersterText: number | null = null;
      while (Date.now() - t0 < FRIST_LAUF_MS) {
        const s = await cdp.evaluate<{ text: boolean; busy: boolean }>(`
          const t = ${sichtbar(".okit-stream-tail")}?.textContent.trim() ?? "";
          return { text: t !== "" && !t.startsWith("Waiting"), busy: ${beschaeftigt} };
        `);
        if (s.text && ersterText === null) ersterText = Date.now() - t0;
        if (!s.busy) break;
        await sleep(50);
      }
      await laufEnde(cdp);
      m.run_bis_ok_ms = Date.now() - t0;
      m.erster_text_ms = ersterText;
      m.gedankenblock = await cdp.evaluate<boolean>(`return !!document.querySelector(".okit-stream-reasoning");`);
      await sleep(800);
      m.antwort = abschnitt(zielAufPlatte()).inhalt;
      if (n === 1) {
        m.masse = await masse(cdp, box);
        writeFileSync(join(ablage(), "messung-karte.png"), await capture(cdp, box, 2));
      }
      await ergebnisPruefen(cdp, vorher);
      await klick(cdp, "Undo", UNDO);
      erwarte(await pollUntil<boolean>(cdp, `return !!${RESTORE};`, 10_000, 100), "Undo öffnet keinen Dialog");
      await sleep(500);
      if (n === 1) writeFileSync(join(ablage(), "messung-dialog.png"), await capture(cdp, box, 2));
      await dialogPruefen(cdp, box);
      await klick(cdp, "Restore", RESTORE);
      await zurueckPruefen(cdp, vorher);
      if (n === 1) writeFileSync(join(ablage(), "messung-zurueck.png"), await capture(cdp, box, 2));
      m.ok = true;
    } catch (e) {
      rot++;
      m.ok = false;
      m.grund = (e as Error).message;
      await capture(cdp).then((b) => writeFileSync(join(ablage(), `messung-fehler-${n}.png`), b)).catch(() => undefined);
    }
    ergebnisse.push(m);
    console.log(`  ${m.ok ? "✓" : "✗"} ${n}: ${JSON.stringify(m)}`);
    writeFileSync(join(ablage(), "messung.json"), `${JSON.stringify({ modell: MODELL, fenster: SEQUENZ, ergebnisse }, null, 2)}\n`);
  }
  console.log(`  Einzelwerte und Bilder: ${ablage()}`);
  erwarte(rot === 0, `${rot} von ${MESSLAEUFE} Messläufen rot`);
}

// --- Lauf ------------------------------------------------------------------------

async function main(): Promise<void> {
  const aufnahmen = [SEQUENZ.name, ...MOTIVE.map((m) => m.name)];
  const namen = ["messung", ...aufnahmen];
  if (argv.includes("--list")) { console.log(namen.join("\n")); return; }
  const port = Number(flag("--port"));
  erwarte(Number.isInteger(port) && port >= 1024 && port <= 65535, "--port <1024-65535> ist Pflicht (Port der eigenen Zweitinstanz), es gibt keinen Standardport.");
  const nur = flag("--only")?.split(",");
  const unbekannt = (nur ?? []).filter((n) => !namen.includes(n));
  erwarte(unbekannt.length === 0, `Unbekanntes Motiv ${unbekannt.join(", ")}; bekannt: ${namen.join(", ")}`);
  // Der Messlauf läuft nur, wenn er genannt ist.
  const dran = namen.filter((n) => (nur ? nur.includes(n) : aufnahmen.includes(n)));
  const bilder = dran.filter((n) => n !== "messung");
  // Ein liegengebliebenes Bild eines früheren Laufs sähe nach Erfolg aus.
  for (const n of bilder) for (const f of [`${n}.png`, `${n}.json`, ...(n === SEQUENZ.name ? [n] : [])]) rmSync(join(cwd(), OUT_DIR, f), { recursive: true, force: true });
  const build = buildHerkunft(pluginDatei("main.js"), join(cwd(), "main.js"));
  erwarte(build.art === "deployt", `Der Vault trägt nicht den gebauten Stand (${build.art}): npm run build && npm run shots -- --setup`);

  const cdp = await attachTo("workspace", port, REPO_NAME);
  erwarte(cdp, `Kein Obsidian-Fenster mit dem Vault "${REPO_NAME}" auf Port ${port}.`);
  let entladen = (): void => undefined;
  let reicher: { url: string; close: () => void } | null = null;
  let fehler = 0;
  try {
    await requireVisible(cdp);
    console.log(`Instanz: ${(await bereiteInstanzVor(cdp, { pluginIds: [PLUGIN_ID], nurVault: REPO_NAME, sprache: "en" })).hinweis}`);
    erwarte(await cdp.evaluate<string>("return app.vault.adapter.basePath;") === vaultDir(), `Die Instanz auf Port ${port} hat nicht den Staging-Vault geöffnet`);
    // Der Messlauf schreibt keine Bilder; er braucht keine Herkunft.
    const herkunft = bilder.length === 0 ? null : await herkunftAus(cdp, cwd(), PLUGIN_ID);
    entladen = modellBereit(MODELL);
    reicher = await durchreicher();
    endpunkt = reicher.url;
    const daten = existsSync(pluginDatei("data.json")) ? readFileSync(pluginDatei("data.json")) : null;
    const konfig = await cdp.evaluate<unknown[]>(`return ${JSON.stringify(KONFIG)}.map((k) => app.vault.getConfig(k) ?? null);`);
    try {
      await cdp.evaluate(`for (const k of ["showRibbon", "readableLineLength", "showInlineTitle", "showViewHeader"]) app.vault.setConfig(k, false); return true;`);
      await dunkelBereit(cdp, { zoom: 1 });
      for (const name of dran) {
        try {
          if (name === "messung") await messung(cdp);
          else if (name === SEQUENZ.name) console.log(`  ✓ ${await sequenz(cdp, herkunft as Herkunft)}`);
          else console.log(`  ✓ ${await nimmMotiv(cdp, MOTIVE.find((m) => m.name === name) as Motiv<Cdp>, { outDir: OUT_DIR, dichte: DICHTE, herkunft: herkunft as Herkunft })}`);
        } catch (e) {
          fehler++;
          console.log(`  ✗ ${name}: ${(e as Error).message}`);
          if (env.LISTING_DIAGNOSE) await capture(cdp).then((b) => writeFileSync(join(env.LISTING_DIAGNOSE as string, `${name}.png`), b)).catch(() => undefined);
        }
      }
    } finally {
      // Der Vault steht danach wieder so da wie nach `shots --setup`.
      await cdp.evaluate(`app.workspace.detachLeavesOfType(${JSON.stringify(VIEW)}); await app.plugins.disablePlugin(${JSON.stringify(PLUGIN_ID)}); return true;`);
      notizenAus(FIXTURE);
      rmSync(pluginDatei("snapshots"), { recursive: true, force: true });
      if (daten) writeFileSync(pluginDatei("data.json"), daten);
      else rmSync(pluginDatei("data.json"), { force: true });
      await cdp.evaluate(`
        const werte = ${JSON.stringify(konfig)};
        ${JSON.stringify(KONFIG)}.forEach((k, i) => app.vault.setConfig(k, werte[i] ?? undefined));
        app.updateTheme();
        await app.plugins.enablePlugin(${JSON.stringify(PLUGIN_ID)});
        return true;
      `);
    }
  } finally {
    if (Object.keys(protokoll).length > 0) {
      mkdirSync(join(cwd(), OUT_DIR), { recursive: true });
      writeFileSync(join(cwd(), OUT_DIR, "modell.json"), `${JSON.stringify(protokoll, null, 2)}\n`);
    }
    reicher?.close();
    entladen();
    cdp.close();
  }
  if (fehler > 0) throw new Error(`${fehler} Motiv(e) offen`);
  if (bilder.length > 0) console.log("\nJetzt die Bilder ANSEHEN.");
}

main().then(() => exit(0), (e: Error) => { console.error(e.message); exit(1); });
