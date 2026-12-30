/**
 * GUI-Smoke-Treiber — fährt die mechanisch entscheidbaren Punkte aus `docs/SMOKE.md`
 * gegen ein **laufendes** Obsidian statt von Hand (CORE-TEST-02 b).
 *
 * Warum gerade jetzt getrackt: 0.9.0 baut den Einstellungs-Tab komplett um (Endpunkte
 * tragen Schlüssel und Modell, der Zeilen-Editor kommt aus dem Kit) und **migriert dabei
 * die `data.json` des Nutzers**. Beides ist gegen Mocks geprüft — und genau das ist der
 * Punkt: der Obsidian-Mock beweist DOM-Struktur, nie Sichtbarkeit, und eine Migration
 * beweist er schon gar nicht. Der teuerste Fehler dieses Releases wäre eine Einstellung,
 * die beim ersten Start still verschwindet.
 *
 * Der Treiber kommt **ohne Crew-Lauf aus**: er misst die Einstellungen und die Migration,
 * nicht das Modell. Ein Smoke, der an einem LLM hängt, misst das LLM mit.
 *
 * ## Voraussetzung
 *
 * Zweitinstanz mit eigenem Profil und eigenem Port, nie die regulaere Instanz (kein `quit`,
 * kein Neustart fremder Fenster). `--port` ist Pflicht.
 *
 * Lauf: `tools/obsidian-cdp/messlauf.sh` (Dach, README § Messlauf in einem Aufruf) startet die Zweitinstanz, hält den Lock (`--exclusive focus`, davor, mit `export`)
 * und räumt auf; das Rezept steht nur dort. Für diesen Treiber (gemessen 2026-11-19, Port 9782):
 *   export REPO=vault-crews PORT=<port> UD=/tmp/obs-test-vault-crews SETUP_BEFEHL='npm run shots -- --setup' SMOKE_ARGS="--vault vault-crews [--keep] [--ohne-modell]"
 * Das Setup liegt in einem anderen Skript (`npm run shots -- --setup` baut den Staging-Vault aus docs/images/fixture/). Ohne `SMOKE_SHOT_DIR` nimmt
 * der Lauf keine Bilder auf und kommt mit `--exclusive all` aus; mit `SMOKE_SHOT_DIR=<ordner>` (Bilder der Einstellungen, Dialoge und wartender Übergaben) `--exclusive focus`.
 *
 * `--folge-gegenprobe` hängt einen Beobachter an den Strombereich, der nach jeder Änderung ans Ende scrollt (ein Plugin, das das
 * Hochscrollen überschreibt): erwartet ist genau der Punkt „Hochscrollen wird respektiert“ rot, alle anderen unverändert.
 * `--ohne-modell` lässt den Punkt „echtes Modell“ (w11, POST an :1234) aus und führt ihn als nichts gemessen (Wellen-Regel:
 * kein Lauf schickt eine Anfrage an LM Studio/Ollama). `--keep` lässt `data.json.smoke-rettung` liegen — vor dem nächsten Lauf löschen,
 * sonst meldet „Keine liegen gebliebene Rettungskopie“ rot.
 * `--nur-api` fährt nur den Abschnitt „Plugin-API“ (`app.plugins.plugins["vault-crews"].api` aus dem Renderer, gegen den zentralen LLM-Stub, kein Modell); die Soll-Liste ist dann nur dieser Abschnitt.
 * `--nur-w50` fährt nur die zwei Punkte zu Ergebnis-Karte und Crew-Karte (gegen den zentralen LLM-Stub, kein Modell).
 * `--nur-schreiben` fährt nur den Abschnitt „Schreiben“ (Verschieben mit Linknachzug, Rückgängig, `notes.create`, `text.append`, `per_note` mit Tags, Statusleiste, Beispiel-Crew
 * mit lokalem Modell; Wegwerf-Klon mit `scripts/clone-vault.sh`, `--modell` Standard `google/gemma-4-e4b`, vorher in LM Studio laden, danach entladen); `--nur-messung --messung <n>`
 * fährt nur die Messreihe der Beispiel-Crew (`--messung 0` lässt sie im Gesamtlauf aus), `SMOKE_MESS_DIR=<Ordner>` legt Protokolle und `messung-eingang.json` dort ab.
 * Je Messlauf ein frischer Prozess; der erste Lauf nach einer Profilanlage ist ein Aufwaermlauf.
 * Exit 0 gruen/uebersprungen, 1 bei Rot oder „nichts gemessen", 2 bei Abbruch.
 */

import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cwd } from "node:process";
import { AbbruchAusnahme, attachTo, beimAbbruch, bereiteInstanzVor, Cdp, entferneFakeManager, installFakeManager, clearNotices, istAbgebrochen, ladePluginNeu, notices, pollUntil, requireVisible, schliesseEinstellungen } from "../../../tools/obsidian-cdp/cdp.js";
import { createBilanz, parseArgs, runDriver, Vorbedingung } from "../../../tools/obsidian-cdp/bilanz.js";
import { messeFolge, zeichneFolge } from "../../../tools/obsidian-cdp/folge.js";
import { istZerstoerendJs } from "../../../tools/obsidian-cdp/knoepfe.js";
import { startLlmStub, type LlmStub } from "../../../tools/obsidian-cdp/llm-stub.js";
import { capture } from "../../../tools/obsidian-cdp/shot.js";
import { gegenprobeErreichbarkeit, messeDenkblockKopierbar, messeErreichbarkeit, optOutPflicht, zeichneDenkblock, zeichnePflicht } from "../../../tools/obsidian-cdp/pflichtpunkte.js";
import { isToolProviderApi } from "../src/vendor/kit/tool-provider";
import { isVaultCrewsApi } from "../src/vendor/kit/vault-crews-source";

const PLUGIN_ID = "vault-crews";

const args = parseArgs(process.argv.slice(2));
const PORT = Number(args.value("port") ?? "");
const VAULT = args.has("vault") ? (args.value("vault") ?? "") : undefined;
const KEEP = args.has("keep");
const OHNE_MODELL = args.has("ohne-modell");
/** Gegenprobe der Folge-Messung (README der Brücke § Folge-Messung): ein Beobachter setzt nach jeder Änderung `scrollTop = scrollHeight`,
 *  wie ein Plugin, das ein Hochscrollen überschreibt. Erwartet: genau der Punkt „Hochscrollen wird respektiert“ wird rot. */
const FOLGE_GEGENPROBE = args.has("folge-gegenprobe");
/** Nur den Abschnitt „Schreiben“ fahren (Verschieben, Neuanlage, Anhängen, per_note, Statusleiste, Beispiel-Crew mit Modell); die Soll-Liste ist dann nur dieser Abschnitt. */
const NUR_SCHREIBEN = args.has("nur-schreiben");
/** Nur den Abschnitt „Plugin-API“ fahren (Stub, kein Modell); die Soll-Liste ist dann nur dieser Abschnitt. */
const NUR_API = args.has("nur-api");
const NUR_VORSCHAU = args.has("nur-vorschau");
/** Nur die Punkte zu Ergebnis-Karte und Crew-Karte (Welle 50), gegen den zentralen Stub. */
const NUR_W50 = args.has("nur-w50");
/** Nur den Abschnitt „Offene Notiz“ fahren (Stub, kein Modell): was ein Lauf mit ungesichert Getipptem macht; die Soll-Liste ist dann nur dieser Abschnitt. */
const NUR_OFFEN = args.has("nur-offen");
const SHOT_VS = process.env.SMOKE_SHOT_DIR;
/** Nur die Messung (Beispiel-Crew, `--messung <n>` Läufe) — langer Lauf ohne Einstellungen und ohne Stub-Punkte, eigene Soll-Liste. */
const NUR_MESSUNG = args.has("nur-messung");
/** Zahl der Läufe der Messung „Eingangsordner einsortieren“ (Standard 10); `SMOKE_MESS_DIR` legt das Ergebnis als JSON ab. */
const MESS_N = Number(args.value("messung") ?? "10");
const MESS_DIR = process.env.SMOKE_MESS_DIR;

// --- Prüfpunkte --------------------------------------------------------------

// Bilanz in vier Zuständen (grün · rot · übersprungen · nichts gemessen), Exit 1 bei Rot ODER
// nichts gemessen (Modul `tools/obsidian-cdp/bilanz.ts`, CORE-TEST-19). Die Aufrufstellen behalten
// ihre Form: `record(name, passed, detail)`, `skipped(name, grund)` und neu `unmeasured(name, grund)`.
// Soll-Liste (der Nenner): ein Punkt, der nie aufgezeichnet wird, zählt als „nichts gemessen“. Sie wird
// statisch gegen alle `record`/`unmeasured`/`skipped`-Namen dieser Datei geprüft: ein Name außerhalb der Liste
// bricht den Typecheck (Union), ein Name in der Liste ohne Aufrufstelle fiele als „nichts gemessen“ auf.
const P_STREAM = "Welle 11 — echtes Modell: die Antwort kommt gestreamt und vollständig";
const P_FALLBACK = "Welle 11 — Server ohne CORS: der Lauf bekommt seine Antwort über den Fallback ohne Stream";
const P_TIMEOUT = "Welle 11 — Server schweigt von Anfang an: harter Gesamt-Timer meldet timeout";
const P_STALL = "Welle 11 — Server bricht nach dem ersten Chunk ab: Stall-Detektor meldet stalled";
const P_FOLGE = "Welle 20 — Folge-Regel: Hochscrollen mitten im Strom wird respektiert";
const P_KONTROLLE = "Welle 20 — Folge-Regel (Kontrolle): ohne Störung folgt der Strom dem Ende";
const P_WIEDERAUFNAHME = "Welle 20 — Folge-Regel (Wiederaufnahme): steht der Nutzer wieder unten, folgt der Strom wieder";
const P_DENKBLOCK = "Welle 20 — Denkblock live: der Denktext wächst während des Stroms, die Zusammenfassung zählt mit";
const P_STATUSSYMBOLE = "Welle 23 — Aufgabenzeilen: Status-Symbol mit Zustandsklasse, Textalternative und bewegtem Lauf-Symbol";
const P_KOPIE = "Welle 24 — Denkblock kopierbar: der Knopf schreibt den Denktext in die Zwischenablage und quittiert erst danach";
const P_KOPIE_GEGEN = "Welle 24 — Denkblock kopierbar (Gegenprobe): lehnt die Zwischenablage ab, bleibt die Quittung aus";
const P_FOKUS = "Welle 24 — Pflichtpunkt Fokus-Erhalt (Skill gui-smoke-setup § 3a)";
const P_ERREICHBAR = "Welle 24 — Pflichtpunkt Erreichbarkeit der Bedienelemente bei wachsendem Ausgabebereich (Skill gui-smoke-setup § 3a)";
const P_GEMMA = "Welle 23 — Gemma 4 ohne Öffner: der Denktext steht im Denkblock, nicht im Anzeigetext der Antwort";
const P_KONTROLLE_ABSATZ = "Welle 20 — Folge-Regel (Kontrolle, absatzgroße Stücke): der Strom folgt auch bei Stücken über der Schwelle";
const P_ZAHL = "Welle 36 — Zahlenfeld Zeitlimit: Eingabe 0 (unter der Grenze 1) wird nicht gespeichert, wie im nativen Feld; Speicher und data.json behalten den Ausgangswert";
const P_MS_AN = "Welle 36 — Mitschnitt an: calls.jsonl.gz im Lauf-Ordner, gunzip ergibt so viele Zeilen wie der Stub Chat-Anfragen zählte, kein Authorization und kein Schlüssel im Text, .jsonl weg";
const P_MS_AUS = "Welle 36 — Mitschnitt aus (Gegenprobe): im Lauf-Ordner liegt keine calls.jsonl und keine calls.jsonl.gz";
const P_SEED_OWUI = "Welle 36 — seed: 42 in der Persona, Backend Open WebUI: der Body am Draht trägt \"seed\":42, run.md führt Seed 42";
const P_SEED_LMS = "Welle 36 — seed: 42 in der Persona, Backend LM Studio: kein seed am Draht, run.md sagt „not sent“";
const P_ZAHL_GRENZEN = "Welle 36 — Zahlenfelder tragen ihre Grenzen: Zeitlimit min=1, Aufruf-Frist min=10 und max=86400";
const P_BILD_MS = "Welle 36 — Bilder der Einstellungen (Anfrage mit seed-Zeile, Mitschnitt in Erweitert) aufgenommen; Zeilen im Text vorhanden";
const P_VERWERFEN = "Welle 36 — Lauf verwerfen: zweiter Dialog nennt je Pfad den Grund, Knopf „Discard run“ zerstörend (ab Obsidian 1.13 mod-destructive, davor mod-warning); Abbrechen lässt die Notice „stays undoable“, kein Verwerfen";
const N1_PUNKT = "N1 Abschnitt Request ist vorhanden, klappt auf und zeigt die Felder";
// Welle 27: die nur lesende Modellanzeige je Crew im Lauf-Panel (V-a bis V-f); Welle 28: das Modell des letzten Laufs (V-g, V-h).
const P_V_ENDE = "Modelle — Abschnitt lief bis zum Ende";
const P_BEISPIEL_NEUTRAL = "Welle 32 — Beispiel-Crews: englische Oberfläche bekommt englische Beispiele ohne Namen aus einem privaten Vault";
const P_V_A = "Modelle V-a — Beispiel-Crews: je Agent Modell und Denkstufe, thinking off aus der mitgelieferten Persona";
const P_V_B = "Modelle V-b — Persona mit eigenem model: zeigt Wunsch und Rückfall, eine ohne nur das Modell der Zeile";
const P_V_C = "Modelle V-c — die Anzeige ist nur lesend: kein Dropdown, kein Schalter, nur ein Link";
const P_V_D = "Modelle V-d — bei schmaler Panelbreite läuft die Anzeige nicht über";
const P_V_E = "Modelle V-e — der Aufklapp-Zustand übersteht ein Neuzeichnen (Gegenprobe: eine andere Crew bleibt zu)";
const P_V_F = "Modelle V-f — der Link führt in die Einstellungen dieses Plugins";
const P_V_G = "Modelle V-g — nach einem Lauf nennt die Anzeige das Modell, das am Draht ankam (nicht den Wunsch der Zeile), auch bei schmaler Panelbreite";
const P_V_H = "Modelle V-h — vor dem ersten Lauf fehlt die Zeile „zuletzt benutzt“ (Gegenprobe zu V-g: danach steht sie)";

// Schritt 1 „Crew schreibt“ (Task 11): die Punkte stehen in `SCHREIB_PUNKTE`, damit `--nur-schreiben` sie als eigene Soll-Liste führen kann.
const P_SW_LINKS_STUB = "Schreiben — Verschieben zieht Links nach (deterministische Antwort): beide Links lösen auf Ziel/a.md auf, Rückgängig stellt sie her";
const P_SW_LINKS = "Schreiben — Verschieben zieht Links nach (lokales Modell): beide Links lösen auf Ziel/a.md auf, Rückgängig stellt sie her";
const P_SW_LINKS_AUS = "Schreiben — Gegenprobe: bei ausgeschaltetem „Automatically update internal links“ wird die Crew mit note.move vorab verweigert (refused, kein Dialog „Update links“, kein hängender Lauf); mit der Einstellung an läuft sie durch";
const P_SW_LINKS_NIE = "Schreiben — Gegenprobe: Einstellung „Automatically update internal links“ nie berührt (Schlüssel fehlt, Obsidian fällt auf seinen Standard zurück) wird die Crew mit note.move vorab verweigert";
const P_SW_UNDO_ORDNER = "Schreiben — Rückgängig bei gelöschtem alten Ordner: keine Notiz geht verloren, der Lauf bleibt rückgängig-fähig oder die Rücknahme gelingt";
const P_SW_TITEL_PUNKT = "Schreiben — notes.create: Titel mit führendem Punkt und Sonderzeichen gehen durch die Namensrichtlinie, nichts bleibt unsichtbar liegen";
const P_SW_TITEL_EMOJI = "Schreiben — notes.create: ein Titel nur aus Emoji wird abgelehnt (invalid_output), es entsteht keine Notiz";
const P_SW_APPEND_HEADING = "Schreiben — text.append mit heading: der Text steht unter der Überschrift, Rückgängig stellt das Original her";
const P_SW_MARKE = "Schreiben — text.append unter offener Änderungsmarke: Überschrift nur im Vorschlag oder Einfügestelle in einer Marke, die Notiz bleibt byte-gleich";
const P_SW_FREMD = "Schreiben — fremde Änderung während des Laufs: im Rückgängig-Dialog ohne Haken, nach dem Zurückholen steht sie noch da";
const P_SW_NACHZUG = "Schreiben — Verschieben nach dem Schreiben verlinkender Notizen (auch einer mitverschobenen): alle Zeilen angehakt, Rückgängig stellt alle Originale her und fragt danach nichts mehr";
const P_SW_PERNOTE_TAGS = "Schreiben — per_note mit values/add_to: bestehende Tags bleiben, die Tags stehen im MetadataCache";
const P_SW_STATUS_AN = "Schreiben — Statusleiste an: der Lauf-Zähler erscheint während eines Laufs";
const P_SW_STATUS_AUS = "Schreiben — Statusleiste aus: der Eintrag ist abgehängt und erscheint auch im Lauf nicht, an: wieder da";
const P_SW_EINGANG = "Schreiben — Beispiel-Crew „Eingangsordner einsortieren“ mit acht Notizen und lokalem Modell";
const P_SW_MESSUNG = "Schreiben — Messung: dieselbe Crew mehrfach auf acht Notizen mit bekanntem Soll-Ziel (Zahlen in docs/internal/decisions.md)";
const P_SW_KODA = "Schreiben — Kodas Skills und die Rollen im gemeinsamen Ordner sind gesperrt: abgelehnt mit Grund, keine Notiz entsteht; daneben im selben Schreibbereich darf die Crew schreiben";
const P_SW_ENDE = "Schreiben — Abschnitt lief bis zum Ende";
const SCHREIB_PUNKTE = [P_SW_LINKS_STUB, P_SW_LINKS, P_SW_LINKS_AUS, P_SW_LINKS_NIE, P_SW_UNDO_ORDNER, P_SW_TITEL_PUNKT, P_SW_TITEL_EMOJI, P_SW_APPEND_HEADING, P_SW_MARKE, P_SW_FREMD, P_SW_NACHZUG, P_SW_PERNOTE_TAGS, P_SW_STATUS_AN, P_SW_STATUS_AUS, P_SW_EINGANG, P_SW_MESSUNG, P_SW_KODA, P_SW_ENDE] as const;

// Offene Notiz (Welle 50): die Punkte stehen in `OFFEN_PUNKTE`, damit `--nur-offen` sie als eigene Soll-Liste führen kann.
const P_ON_APPEND = "Offene Notiz — Anhängen: eben Getipptes und die angehängte Zeile stehen beide auf der Platte";
const P_ON_FELD = "Offene Notiz — Eigenschaft setzen: eben Getipptes und die Eigenschaft stehen beide auf der Platte";
const P_ON_WECHSEL = "Offene Notiz — Notizwechsel genau beim Anhängen: Getipptes und Angehängtes bleiben";
const P_ON_WECHSEL_FELD = "Offene Notiz — Notizwechsel genau beim Setzen der Eigenschaft: Getipptes und Eigenschaft bleiben";
const P_ON_WERT = "Offene Notiz — eine eben getippte Eigenschaft zählt sofort: der Lauf meldet nichts als geschrieben, was nicht dasteht";
const P_ON_LISTE = "Eigenschaft ändert sich, während der Lauf einsammelt: der neue Wert wird nicht überschrieben";
const P_ON_UNDO = "Offene Notiz — Rückgängig stellt den Text samt eben Getipptem her";
const P_ON_LATIN1 = "Notiz in Latin-1: der Lauf schreibt nicht hinein, die Bytes bleiben gleich";
const P_ON_GESPERRT = "Offene Notiz lässt sich nicht sichern: der Grund sagt, dass der Text schon in der offenen Notiz steht, Rückgängig nimmt ihn heraus";
const P_ON_ENDE = "Offene Notiz — Abschnitt lief bis zum Ende";
const OFFEN_PUNKTE = [P_ON_APPEND, P_ON_FELD, P_ON_WECHSEL, P_ON_WECHSEL_FELD, P_ON_WERT, P_ON_LISTE, P_ON_UNDO, P_ON_LATIN1, P_ON_GESPERRT, P_ON_ENDE] as const;

// Plugin-API v1 (Welle 40): die Punkte stehen in `API_PUNKTE`, damit `--nur-api` sie als eigene Soll-Liste führen kann.
const P_API_FLAECHE = "API — Fläche: genau die dreizehn Schlüssel, apiVersion 1 und version 1, beide Kit-Verträge erfüllt";
const P_API_LIST = "API — list: Übergabe-Crew mit acceptsNotes und write_scope, eine Crew ohne input.notes ohne, eine kaputte als valid false";
const P_API_FEHLER = "API — Fehlerwerte: invalid-input, unknown-crew, crew-invalid, notes-not-accepted, notes-required, unknown-ticket als Werte, nichts startet";
const P_API_LAUF = "API — run mit Übergabe: wait liefert ok, die Notiz trägt Art, Tag und Zusammenfassung, run.md nennt Aufrufer und Pfad, finished und progress kommen trotz werfendem Abonnenten an";
const P_API_ABLAGE = "API — Beispiel-Crew „Classify transcript“: das Transkript liegt danach im Ablageordner, die Aufgabe ist eine eigene Notiz, ihr Link zeigt nach dem Verschieben auf das Transkript (von der Platte gelesen)";
const P_API_SPERRE = "API — Verschieben an einer gesperrten Koda-Datei vorbei: nennt sie die Notiz in Kurzform, wird verschoben; müsste Obsidian ihren Link umschreiben, bleibt die Notiz liegen, der Grund steht im Protokoll; die gesperrte Datei bleibt byte-gleich";
const P_API_OHNE = "API — run ohne Notizen: eine Crew ohne input.notes läuft über die API bis zum Ende";
const P_API_AUSSERHALB = "API — übergebene Notiz außerhalb des write_scope: failed/consistency, Notiz unverändert, die Notice nennt den Schreibbereich";
const P_API_SCHLANGE = "API — Schlange und Abbruch: wartende Übergaben mit Position und Anzeige im Panel, gleicher Auftrag gleiches Ticket, Abbruch wartend (runId null) und laufend";
const P_API_VOLL = "API — Schlange voll: 20 warten, die 21. Übergabe bekommt queue-full";
const P_API_ZU = "API — Endpunkt weg: der nächste Lauf wird verweigert, die Schlange schließt mit demselben Grund und genau einer zusammengefassten Notice";
const P_API_TOOL = "API — Werkzeugvertrag: run_crew ohne Ja bleibt needs-confirm ohne Lauf, mit Ja läuft die Crew, die Vorschau nennt die Pfade";
const P_API_ENTLADEN = "API — Entladen: offenes wait und neue Aufrufe antworten unloaded, nach dem Aktivieren steht ein neues, leeres API-Objekt da";
const P_API_ENDE = "API — Abschnitt lief bis zum Ende";
const API_PUNKTE = [P_API_FLAECHE, P_API_LIST, P_API_FEHLER, P_API_LAUF, P_API_ABLAGE, P_API_SPERRE, P_API_OHNE, P_API_AUSSERHALB, P_API_SCHLANGE, P_API_VOLL, P_API_ZU, P_API_TOOL, P_API_ENTLADEN, P_API_ENDE] as const;

// Vorschau vor dem Schreiben und CLI (Welle 50).
const P_VS_WARTET = "Vorschau — Crew mit review: true endet wartend, die Notiz bleibt byte-gleich, die Seitenleiste zeigt zwei Karten und „Apply (2)“";
const P_VS_NEUSTART = "Vorschau — nach dem Neuladen des Plugins wartet der Lauf noch";
const P_VS_TEIL = "Vorschau — eine Aktion abgewählt und angewandt: nur das Gewählte steht in der Notiz, Rückgängig stellt sie byte-gleich her";
const P_VS_VERALTET = "Vorschau — Notiz nach dem Lauf geändert: Karten gesperrt, „Apply“ aus, Verwerfen ändert nichts";
const P_CLI_BEISPIELE = "CLI (echte, fremdes HOME) — install-examples: dry-run nennt die fehlende Datei, der Lauf legt genau sie an";
const P_CLI_RUN = "CLI (echte, fremdes HOME) — vault-crews:run startet die Crew, der Status nennt danach last_run_outcome";
const P_VS_ENDE = "Vorschau — Abschnitt lief bis zum Ende";
const P_VS_KNOPF = "Ergebniskarte — nach dem Zurücknehmen bietet sie „Undo“ nicht mehr an";
const VS_PUNKTE = [P_VS_KNOPF, P_VS_WARTET, P_VS_NEUSTART, P_VS_TEIL, P_VS_VERALTET, P_CLI_BEISPIELE, P_CLI_RUN, P_VS_ENDE] as const;


// Ergebnis-Karte und Crew-Karte (Welle 50): `--nur-w50` führt sie als eigene Soll-Liste.
const P_W50_ERGEBNIS = "Welle 50 — Ergebnis-Karte: je Datei neu/geändert/unverändert, die unveränderte zählt nicht als geschrieben, „Show change“ klappt den Vergleich auf, der Name öffnet die Notiz im Hauptbereich";
const P_W50_CREWKARTE = "Welle 50 — Crew-Karte: „Edit“ öffnet die Crew-Datei ohne Lauf, ein fehlender Collector-Ordner steht als Text auf der Karte";
const W50_PUNKTE = [P_W50_ERGEBNIS, P_W50_CREWKARTE] as const;

const PUNKTE = [
  "Alte Endpunkt-Liste wird zu genau einem Eintrag",
  "Das alte globale Modell landet in der Zeile und geht nicht verloren",
  "Das globale Modellfeld existiert nicht mehr",
  "Die übrigen Einstellungen überstehen die Migration",
  "Ein kaputtes data.json-Feld reisst den Plugin-Start nicht mit",
  "Einstellungs-Tab öffnet",
  "Endpunkt-Zeile zeichnet ein URL-Feld",
  "Endpunkt-Zeile zeichnet ein Schlüsselfeld",
  "Endpunkt-Zeile zeichnet ein Modellfeld",
  "Die Sperrliste ist ein mehrzeiliges Textfeld",
  "Kein roher Übersetzungs-Schlüssel im Tab",
  "Kein globales Feld „Standardmodell\" mehr",
  "Schlüssel führt zum Drittanbieter-Hinweis",
  "Deklarative API vorhanden",
  "Tab liefert Definitionen und der Host uebernimmt sie",
  "keine versteckten und keine stummen Zeilen",
  "Hilfe-Zeile ist das erste Element und die erste Zeile im Tab",
  "Einstellungen erscheinen in Obsidians Einstellungs-Suche",
  "Einstellungsseite zeichnet ihre Zeilen aus den Definitionen",
  "Panel — Abschnitt lief bis zum Ende",
  "Panel — crewRoot ist bespielbar",
  "Panel — öffnet auf den eigenen Befehl",
  "Panel — Inhalt ist gerendert, bevor gemessen wird",
  "Panel — Hub-Leiste: zwei Tabs mit gerendertem Icon, ARIA-Rollen, erster Tab aktiv",
  "Panel — Wechsel auf den Verlauf zeichnet ihn, der inaktive Tab ist leer, zurück zeichnet die Crews neu",
  "Panel — Abbrechen-Knopf liegt während eines Laufs im Leaf-Rechteck",
  P_FOLGE,
  P_KONTROLLE,
  P_WIEDERAUFNAHME,
  P_DENKBLOCK,
  P_STATUSSYMBOLE,
  P_KOPIE,
  P_KOPIE_GEGEN,
  P_FOKUS,
  P_ERREICHBAR,
  P_GEMMA,
  P_KONTROLLE_ABSATZ,
  "Welle 20 — Abschnitt lief bis zum Ende",
  "Panel — kein Streuner-Hinweis ohne Anlass",
  "Panel — verirrte Crew-Datei wird benannt, ohne das Panel neu zu öffnen",
  "Panel — ungültige Crew trägt ein Warndreieck mit Fehlertext",
  "Panel — die ungültige Crew bleibt startbar",
  "Panel — der Hinweis verschwindet wieder (Gegenprobe)",
  "Welle 8 — Abschnitt lief bis zum Ende",
  "Welle 8 — Knopf „Beispiel-Crews installieren“ ist da",
  "Welle 8 — der Settings-Knopf installiert die Beispiel-Crews",
  P_BEISPIEL_NEUTRAL,
  "Welle 8 — kein Verweis mehr auf die Befehlspalette",
  "Welle 8 — Ausblenden aus: kein Regelsatz für den Crew-Ordner",
  "Welle 8 — Ausblenden an: Regelsatz für den Crew-Ordner steht",
  "Welle 8 — Crew-Ordner im Explorer tatsächlich unsichtbar",
  "Welle 18 — Pop-out aktiv: Regel im Hauptfenster, nicht im Pop-out",
  "Welle 18 — Laden bei aktivem Pop-out: Regel steht im Hauptfenster",
  "Welle 8 — Ausblenden wieder aus: Regelsatz weg (Gegenprobe)",
  "Welle 8 — Lauf bekommt den Manager-Endpunkt samt Schlüssel und Modell",
  "Welle 8 — Einstellungen zeigen bei Manager den Manager-Baustein",
  "Welle 8 — ohne Manager gilt wieder die lokale Liste (Gegenprobe)",
  "Welle 8 — ohne Manager kein Manager-Baustein in den Einstellungen",
  "Welle 8 — Lauf mit leerem Collector endet",
  "Welle 8 — der leere Collector ist als Ursache im Ergebnis",
  "Welle 8 — kein Modellaufruf auf leerem Kontext",
  "Welle 8 — Notice nennt „0 Notizen“ und die Quelle statt „0 Dateien“",
  "Welle 8 — Notice trägt den Link zum Protokoll",
  "Welle 8 — Klick auf den Link öffnet run.md dieses Laufs",
  "Welle 8 — run.md nennt Quelle und übersprungenen Task",
  "Welle 8 — Ergebnis-Karte nennt die leere Quelle",
  "Welle 8 — Crew-Zeile im Panel nennt die leere Quelle",
  P_STREAM,
  P_FALLBACK,
  P_TIMEOUT,
  P_STALL,
  "N2-1 Body am Draht trägt Profilwerte (qwen3.8, Modus structured)",
  "N2-2 Überschreibung des Plugins ändert den Body (Gegenprobe zu N2-1)",
  "N2-3 Persona schlägt Überschreibung und Profil (Temperatur 0.4 statt 0.3, Budget 1500)",
  "N2-4 thinking: on in der Persona sendet die Stufe medium und hebt das Budget (Reserve der Familie)",
  "N2-5 Die Sitzung zeigt, was wirklich gesendet wurde (letzte Anfrage = Body des vierten Laufs)",
  "N1-2 „Letzte Anfrage“ trägt die Anfrage aus N2 (Tab liest die Sitzung beim Öffnen neu)",
  "N1-3 Der Persona-Hinweis steht im Abschnitt",
  "N1-4 Überschreiben und Zurücksetzen nacheinander: Abschnitt bleibt offen, Wert wird gespeichert und wieder gelöscht",
  "Welle 14 — Abschnitt lief bis zum Ende",
  "Welle 15 — Schlüsselbund: nach dem Auflösen steht kein Schlüssel mehr in data.json",
  "Welle 15 — Schlüsselbund: der Schlüssel liegt im Schlüsselbund",
  "Welle 15 — Schlüsselbund: der Lauf bekommt den Schlüssel von dort (nur im Speicher)",
  "Welle 15 — Schwärzung: PEM und Bearer-Token gehen nicht im Klartext an den Server",
  "Welle 15 — Wiederherstellung (JSON-Schema): die Notiz trägt PEM und Token im Original, kein Platzhalter",
  "Welle 15 — Wiederherstellung (Markdown-Schema): das PEM kommt im Wortlaut des Prompts zurück, nicht ein zweites Mal maskiert",
  "Welle 15 — 401-Body: der Schlüssel wird in run.md und state.json maskiert",
  "Welle 15 — der Schlüssel kommt aus dem Schlüsselbund an den Draht (Authorization-Kopf)",
  "Welle 15 — Abschnitt lief bis zum Ende",
  "Keine liegen gebliebene Rettungskopie aus einem abgebrochenen Vorlauf",
  P_ZAHL,
  P_ZAHL_GRENZEN, P_MS_AN, P_MS_AUS, P_SEED_OWUI, P_SEED_LMS, P_BILD_MS, P_VERWERFEN,
  N1_PUNKT,
  P_V_ENDE, P_V_A, P_V_B, P_V_C, P_V_D, P_V_E, P_V_F, P_V_G, P_V_H,
  ...SCHREIB_PUNKTE,
  ...API_PUNKTE,
  ...OFFEN_PUNKTE,
  ...VS_PUNKTE,
  ...W50_PUNKTE,
] as const;
type Punktname = (typeof PUNKTE)[number];
const bilanz = createBilanz({ punkte: (NUR_W50 ? W50_PUNKTE : NUR_VORSCHAU ? VS_PUNKTE : NUR_OFFEN ? OFFEN_PUNKTE : NUR_MESSUNG ? [P_SW_MESSUNG] : NUR_SCHREIBEN ? SCHREIB_PUNKTE : NUR_API ? API_PUNKTE : PUNKTE) as unknown as typeof PUNKTE });
const record = (name: Punktname, passed: boolean, detail: string): void => bilanz.record(name, passed, detail);
/** Der Punkt ist nicht anwendbar (z. B. ein echter Manager ist geladen) — mit Grund, aber nichts gemessen. */
const skipped = (name: Punktname, reason: string): void => bilanz.skipped(name, reason);
/** Der Gegenstand des Punkts wurde nicht erreicht (Vorbedingung fehlt) — „nichts gemessen", nie grün. */
const unmeasured = (name: Punktname, reason: string): void => bilanz.unmeasured(name, reason);
/** Eine Vorbedingung gilt für eine ganze Gruppe von Punkten: alle als nicht anwendbar führen. */
const alleUebersprungen = (namen: readonly Punktname[], reason: string): void => { for (const n of namen) skipped(n, reason); };

/** Verletzte Umgebungsbedingung (Klasse `Vorbedingung` des Moduls `bilanz`) — KEIN Befund am Prüfling.
 *
 *  Der Unterschied ist die halbe Regel (CORE-TEST-02 g): „antwortet nicht" ist die fehlende
 *  Umgebung und bricht mit Ansage ab; „antwortet falsch" ist ein Befund und bleibt rot. Wer
 *  beides zusammenwirft, verbucht den gesuchten Defekt als Nichtmessung — dann läuft die
 *  Gegenprobe durch, ohne rot zu werden. */

// --- Helfer ------------------------------------------------------------------

/** Plugin neu laden, ohne Obsidian anzufassen — das ist der Pfad, auf dem `loadSettings`
 *  und damit die Migration läuft. */
async function pluginNeuLaden(cdp: Cdp, beruhigungMs = 900): Promise<void> {
  await cdp.evaluate(`
    await app.plugins.disablePlugin(${JSON.stringify(PLUGIN_ID)});
    await app.plugins.enablePlugin(${JSON.stringify(PLUGIN_ID)});
    ${beruhigungMs > 0 ? `await new Promise((r) => setTimeout(r, ${beruhigungMs}));` : ""}
    return true;
  `);
}

/** Den Einstellungs-Tab dieses Plugins öffnen und zeichnen lassen.
 *
 *  Ab Obsidian 1.13 sind die Einstellungen ein eigenes Fenster: `openTabById` gelingt,
 *  `app.setting.activeTab.id` stimmt — und `.modal.mod-settings` im Workspace-Fenster
 *  bleibt trotzdem null. Deshalb gibt diese Funktion zurück, WO gemessen werden muss,
 *  statt es zu raten. */
async function einstellungenOeffnen(cdp: Cdp): Promise<Cdp | null> {
  const aktiv = await cdp.evaluate<string | null>(`
    app.setting.open();
    app.setting.openTabById(${JSON.stringify(PLUGIN_ID)});
    await new Promise((r) => setTimeout(r, 700));
    return app.setting.activeTab?.id ?? null;
  `);
  if (aktiv !== PLUGIN_ID) return null;

  const imHauptfenster = await cdp.evaluate<boolean>(
    `return Boolean(document.querySelector(".modal.mod-settings"));`,
  );
  if (imHauptfenster) return cdp;
  return attachTo("settings", PORT, PLUGIN_ID);
}

/** Innentext des Einstellungs-Containers. `null`, wenn es ihn nicht gibt — die
 *  Unterscheidung ist load-bearing: ein Vergleich gegen einen nicht existierenden
 *  Container wird sonst ausgerechnet im Defektfall grün. */
async function tabText(ui: Cdp): Promise<string | null> {
  return ui.evaluate<string | null>(`
    const el = document.querySelector(".modal.mod-settings .vertical-tab-content")
      || document.querySelector(".vertical-tab-content-container .vertical-tab-content")
      || document.querySelector(".vertical-tab-content");
    return el ? el.innerText : null;
  `);
}

// --- Abschnitt: Migration der data.json ---------------------------------------

/** Der Punkt, an dem dieses Release still Schaden anrichten könnte: die alte `data.json`
 *  trägt eine Liste roher URL-Strings plus EIN globales `defaultModel`. Kommt daraus
 *  nicht genau ein Eintrag MIT diesem Modell heraus, hat der Nutzer nach dem Update ein
 *  Plugin ohne Modell — und merkt es erst, wenn eine Crew nicht mehr läuft.
 *
 *  Gemessen wird über den echten Ladepfad (`disablePlugin`/`enablePlugin`), nicht durch
 *  Aufruf der Migrationsfunktion: die ist unit-getestet, der Ladepfad war es nie. */
async function abschnittMigration(cdp: Cdp, dataPfad: string): Promise<void> {
  const alt = {
    endpoints: ["http://localhost:1234"],
    deniedEndpoints: ["http://localhost:8080"],
    defaultModel: "qwen/qwen3.6-35b-a3b",
    crewRoot: "_vault-crews-smoke/_crews",
    maxWrites: 5,
  };
  writeFileSync(dataPfad, JSON.stringify(alt, null, 2));
  await pluginNeuLaden(cdp);

  const nachher = await cdp.evaluate<{ endpoints: unknown; defaultModel: unknown; crewRoot: string }>(`
    const s = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].settings;
    return { endpoints: s.endpoints, defaultModel: s.defaultModel, crewRoot: s.crewRoot };
  `);
  const eps = nachher.endpoints as { url?: string; model?: string }[] | undefined;
  const einEintrag = Array.isArray(eps) && eps.length === 1;
  record(
    "Alte Endpunkt-Liste wird zu genau einem Eintrag",
    einEintrag && eps?.[0]?.url === "http://localhost:1234",
    JSON.stringify(nachher.endpoints),
  );
  record(
    "Das alte globale Modell landet in der Zeile und geht nicht verloren",
    eps?.[0]?.model === alt.defaultModel,
    `model: ${JSON.stringify(eps?.[0]?.model)}`,
  );
  record(
    "Das globale Modellfeld existiert nicht mehr",
    nachher.defaultModel === undefined,
    `defaultModel: ${JSON.stringify(nachher.defaultModel)}`,
  );
  record(
    "Die übrigen Einstellungen überstehen die Migration",
    nachher.crewRoot === alt.crewRoot,
    `crewRoot: ${JSON.stringify(nachher.crewRoot)}`,
  );

  // Falle 5 des Kit-Rollouts: ein von Hand kaputt editiertes Feld reicht bis `.map` im
  // Kit durch und reisst den GANZEN Plugin-Load mit ("failed to load plugin"). Der Guard
  // sitzt am Aufrufer-Rand — hier wird geprüft, dass er dort auch wirkt.
  writeFileSync(dataPfad, JSON.stringify({ ...alt, endpoints: "http://kaputt" }, null, 2));
  await pluginNeuLaden(cdp);
  const nachKaputt = await cdp.evaluate<{ geladen: boolean; istListe: boolean; wert: string }>(`
    const p = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const eps = p ? p.settings.endpoints : undefined;
    return {
      geladen: Boolean(p),
      istListe: Array.isArray(eps) && eps.length > 0 && typeof eps[0] === "object",
      wert: JSON.stringify(eps),
    };
  `);
  // `Array.isArray` statt `.length`: der erste Entwurf fragte nur nach der Laenge — und ein
  // String hat eine. Der Punkt blieb deshalb in der Gegenprobe gruen, obwohl `endpoints`
  // danach der rohe String "http://kaputt" war. Genau der Zustand, gegen den der Guard
  // steht: das Plugin laedt scheinbar, und der erste Lauf stirbt spaeter an `.filter`.
  record(
    "Ein kaputtes data.json-Feld reisst den Plugin-Start nicht mit",
    nachKaputt.geladen && nachKaputt.istListe,
    nachKaputt.geladen
      ? `geladen, endpoints = ${nachKaputt.wert}`
      : "Plugin NICHT geladen",
  );
}

// --- Abschnitt: Einstellungs-Tab ----------------------------------------------

/** Was 409 grüne Tests nicht sehen: ob der Kit-Zeilen-Editor im echten Obsidian
 *  überhaupt etwas zeichnet. Gemessen wird der Effekt (Felder im DOM, Text auf dem
 *  Schirm), nicht die Ursache (Funktion gerufen?). */
async function abschnittEinstellungen(cdp: Cdp): Promise<void> {
  const ui = await einstellungenOeffnen(cdp);
  if (!ui) {
    unmeasured("Einstellungs-Tab öffnet", "Tab nicht greifbar — Gegenstand nicht erreicht");
    return;
  }
  record("Einstellungs-Tab öffnet", true, "Tab aktiv");

  const felder = await ui.evaluate<{ url: number; key: number; modell: number; textarea: number } | null>(`
    const wurzel = document.querySelector(".modal.mod-settings .vertical-tab-content")
      || document.querySelector(".vertical-tab-content");
    if (!wurzel) return null;
    // Das Schlüsselfeld ist bewusst type="password" (maskiert gegen Schultergucken und
    // gegen Screenshots) — ein Selektor nur auf Text-Inputs findet es nicht und meldet
    // im ersten Lauf faelschlich "kein Schluesselfeld".
    const inputs = [...wurzel.querySelectorAll("input[type=text], input[type=password], input:not([type])")];
    const label = (el) => (el.getAttribute("aria-label") || el.placeholder || "").toLowerCase();
    return {
      url: inputs.filter((el) => /endpunkt|endpoint|url/.test(label(el))).length,
      key: inputs.filter((el) => el.type === "password"
        || /schlüssel|schluessel|api key|api-key/.test(label(el))).length,
      modell: inputs.filter((el) => /modell|model/.test(label(el))).length
        + wurzel.querySelectorAll("select").length,
      textarea: wurzel.querySelectorAll("textarea").length,
    };
  `);
  if (!felder) {
    unmeasured("Endpunkt-Zeile zeichnet ein URL-Feld", "Tab-Inhalt nicht gefunden (gilt auch für Schlüssel-, Modellfeld, Sperrliste)");
    return;
  }
  record(
    "Endpunkt-Zeile zeichnet ein URL-Feld",
    felder.url > 0,
    `${felder.url} URL-Feld(er)`,
  );
  // Das Feld, das es vor 0.9.0 gar nicht gab — und der eigentliche Anlass des Umbaus.
  record(
    "Endpunkt-Zeile zeichnet ein Schlüsselfeld",
    felder.key > 0,
    `${felder.key} Schlüsselfeld(er)`,
  );
  record(
    "Endpunkt-Zeile zeichnet ein Modellfeld",
    felder.modell > 0,
    `${felder.modell} Modellfeld(er)/Auswahl(en)`,
  );
  // Die Sperrliste ist seit 0.9.0 eine Textarea statt eines Zeilen-Editors.
  record(
    "Die Sperrliste ist ein mehrzeiliges Textfeld",
    felder.textarea > 0,
    `${felder.textarea} Textarea(s)`,
  );

  const text = await tabText(ui);
  if (text === null) {
    unmeasured("Kein roher Übersetzungs-Schlüssel im Tab", "Tab-Inhalt nicht gefunden — Gegenstand nicht erreicht");
  } else {
    // Ein fehlender i18n-Schlüssel ist in diesem Plugin NICHT leer: `t()` fällt auf den
    // Schlüssel zurück, und `settings.connection.role.active` sieht im Tab aus wie Text.
    const roh = [...new Set(text.match(/\bsettings\.[a-zA-Z][a-zA-Z.]+/g) ?? [])];
    record(
      "Kein roher Übersetzungs-Schlüssel im Tab",
      roh.length === 0,
      roh.length === 0 ? "keine gefunden" : roh.join(", "),
    );
    // Das gestrichene globale Feld darf nicht als Leiche zurückbleiben.
    record(
      "Kein globales Feld „Standardmodell\" mehr",
      !/standardmodell|default model/i.test(text),
      /standardmodell|default model/i.test(text) ? "steht noch im Tab" : "nicht mehr vorhanden",
    );
  }

  if (ui !== cdp) ui.close();
}

/** Welle 36: die Untergrenzen der Zahlenfelder gelten im echten Feld. Eingabe 0 im Feld „Wall-clock limit“ (Zeitlimit) liegt unter der Grenze 1 und wird nicht gespeichert
 *  (obsidian-kit ab 0.100.0 gleicht den Fallback an das native Feld an, das nichts außerhalb von min und max speichert; bis 0.99 klemmte es auf 1): nach Schließen und Öffnen der
 *  Einstellungen zeigen Speicher und `data.json` den Ausgangswert, nie 0. Der Ausgangswert wird danach zurückgesetzt. */
async function abschnittZahlenfeld(cdp: Cdp, dataPfad: string): Promise<void> {
  const zeile = `[...document.querySelectorAll(".setting-item")].find((z) => /^(Wall-clock limit|Zeitlimit)/.test(z.querySelector(".setting-item-name")?.textContent.trim() ?? ""))`;
  const vorher = await cdp.evaluate<number>(`return app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].settings.wallClockMinutes;`);
  try {
    const ui1 = await einstellungenOeffnen(cdp);
    if (!ui1) { unmeasured(P_ZAHL, "Einstellungen ließen sich nicht öffnen"); return; }
    const eingabe = await ui1.evaluate<string>(`
      const z = ${zeile};
      const feld = z?.querySelector("input");
      if (!feld) return "kein Feld Zeitlimit";
      feld.focus();
      feld.value = "0";
      feld.dispatchEvent(new Event("input", { bubbles: true }));
      feld.dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 800));
      return "ok";`);
    if (ui1 !== cdp) ui1.close();
    await schliesseEinstellungen(cdp).catch(() => undefined);
    if (eingabe !== "ok") { unmeasured(P_ZAHL, eingabe); return; }
    const ui2 = await einstellungenOeffnen(cdp);
    if (!ui2) { unmeasured(P_ZAHL, "Einstellungen ließen sich beim zweiten Öffnen nicht öffnen"); return; }
    const feld = await ui2.evaluate<string | null>(`const z = ${zeile}; const f = z?.querySelector("input"); return f ? f.value : null;`);
    if (ui2 !== cdp) ui2.close();
    await schliesseEinstellungen(cdp).catch(() => undefined);
    const speicher = await cdp.evaluate<number>(`return app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].settings.wallClockMinutes;`);
    const platte = JSON.parse(readFileSync(dataPfad, "utf8")) as { wallClockMinutes?: unknown };
    record(P_ZAHL, speicher === vorher && platte.wallClockMinutes === vorher && vorher >= 1,
      `Feld nach dem Wiederöffnen: ${JSON.stringify(feld)} · Speicher: ${speicher} · data.json: ${JSON.stringify(platte.wallClockMinutes)} (Ausgangswert ${vorher})`);
  } finally {
    await cdp.evaluate(`const p = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}]; p.settings.wallClockMinutes = ${vorher}; await p.saveSettings(); return true;`).catch(() => undefined);
  }
}

// --- Welle 36: Mitschnitt je Modellaufruf, seed der Persona, Grenzen der Zahlenfelder, Bilder -------------------------

const W36_KEY = "sk-w36-geheim-1234567890abcdef";

/** Eine Crew mit einem LLM-Schritt gegen einen Fake-Endpunkt; liefert den Lauf-Ordner (vault-relativ) und das Ergebnis. */
async function w36Lauf(cdp: Cdp, root: string, id: string, persona: string[], stub: LlmStub, endpoint: { apiKey?: string }): Promise<{ runDir: string; status: string; chat: number } | null> {
  const ordner = "zz-w36-ordner";
  const agentPfad = `${root}/agents/zz-w36-agent.md`;
  const teamPfad = `${root}/teams/${id}.md`;
  const team = ["---", "crew-kind: team", `name: ZZ W36 ${id}`, "version: 1", "description: Smoke", "trigger: manual",
    "limits:", "  max_writes: 1", "write_scope:", `  - "${ordner}/**/*.md"`, "tasks:",
    "  - id: collect", "    kind: collector", "    collector: vault.list", "    params:", `      folder: ${ordner}`,
    "  - id: analyse", "    kind: llm", "    agent: zz-w36-agent", "    inputs: [collect]", "    instruction: Tue nichts.",
    "    output_schema: triage-v1", "    on_error: skip",
    "  - id: apply", "    kind: actions", "    inputs: [analyse]", "    allowed_actions: [frontmatter.patch]", "    allowed_keys: [priority]",
    "---", "Smoke", ""].join("\n");
  await cdp.evaluate(`
    await app.vault.adapter.write(${JSON.stringify(agentPfad)}, ${JSON.stringify(["---", "crew-kind: agent", "name: ZZ W36", ...persona, "---", "Du bist ein Test.", ""].join("\n"))});
    if (!app.vault.getAbstractFileByPath(${JSON.stringify(teamPfad)})) await app.vault.create(${JSON.stringify(teamPfad)}, ${JSON.stringify(team)});
    ${PLUGIN}.settings.endpoints = [{ url: "http://127.0.0.1:${stub.port}/v1", model: "fake-modell"${endpoint.apiKey !== undefined ? `, apiKey: ${JSON.stringify(endpoint.apiKey)}` : ""} }];
    await ${PLUGIN}.saveSettings();
    return true;`);
  // Der Orchestrator liest Team und Persona aus dem metadataCache: erst starten, wenn er die neue Persona trägt.
  const erwartetSeed = persona.some((z) => z.startsWith("seed: ")) ? Number(persona.find((z) => z.startsWith("seed: "))?.slice(6)) : null;
  const gezogen = await pollUntil<boolean>(cdp, `
    const a = app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(${JSON.stringify(agentPfad)}))?.frontmatter;
    const t = app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(${JSON.stringify(teamPfad)}))?.frontmatter;
    if (!a || !t) return null;
    if (${JSON.stringify(erwartetSeed)} !== null ? a.seed !== ${JSON.stringify(erwartetSeed)} : a.seed !== undefined) return null;
    return true;`, 10_000, 200).catch(() => null);
  if (!gezogen) return null;
  const vorher = stub.anfragen().filter((x) => x.route === "chat").length;
  await cdp.evaluate(`await ${PLUGIN}.refreshTeams?.(); delete ${PLUGIN}.lastRuns[${JSON.stringify(id)}]; ${PLUGIN}.runCrew(${JSON.stringify(id)}); return true;`);
  const fertig = await wartetAuf(cdp, `${PLUGIN}.lastRuns[${JSON.stringify(id)}] && ${PLUGIN}.queue.isBusy() === false`, 20_000);
  if (!fertig) return null;
  const info = await cdp.evaluate<{ runId: string; status: string }>(`return ${PLUGIN}.lastRuns[${JSON.stringify(id)}];`);
  return { runDir: `${root}/runs/${info.runId}`, status: info.status, chat: stub.anfragen().filter((x) => x.route === "chat").length - vorher };
}

async function w36Mitschnitt(cdp: Cdp, root: string, basis: string): Promise<void> {
  const stub = await startLlmStub({ models: ["fake-modell"], standard: '{"items":[]}' });
  let secretId = "";
  try {
    await cdp.evaluate(`${PLUGIN}.settings.recordCalls = true; await ${PLUGIN}.saveSettings(); return true;`);
    const an = await w36Lauf(cdp, root, "zz-w36-an", [], stub, { apiKey: W36_KEY });
    secretId = await cdp.evaluate<string>(`return ${PLUGIN}.settings.endpoints[0]?.secretId ?? "";`);
    if (an === null) { unmeasured(P_MS_AN, "der Lauf endete nicht innerhalb von 20 s oder die Persona kam nicht in den metadataCache"); }
    else {
      const gz = `${basis}/${an.runDir}/calls.jsonl.gz`;
      const jsonlDa = await cdp.evaluate<boolean>(`return await app.vault.adapter.exists(${JSON.stringify(`${an.runDir}/calls.jsonl`)});`);
      let text = "";
      let gunzipFehler = "";
      if (existsSync(gz)) {
        try { text = execFileSync("gunzip", ["-c", gz], { encoding: "utf8" }); } catch (e) { gunzipFehler = e instanceof Error ? e.message : String(e); }
      }
      const zeilen = text.split("\n").filter((l) => l !== "");
      const auth = stub.anfragen().filter((x) => x.route === "chat").map((x) => x.header["authorization"]);
      const runMd = await cdp.evaluate<string>(`return await app.vault.adapter.read(${JSON.stringify(`${an.runDir}/run.md`)});`);
      let parsbar = zeilen.length > 0;
      for (const z of zeilen) { try { JSON.parse(z); } catch { parsbar = false; } }
      record(P_MS_AN,
        existsSync(gz) && gunzipFehler === "" && zeilen.length === an.chat && an.chat >= 1 && parsbar
          && !/authorization/i.test(text) && !text.includes(W36_KEY) && !jsonlDa
          && auth.every((a) => a === `Bearer ${W36_KEY}`) && runMd.includes(`Call log: calls.jsonl.gz (${an.chat} calls)`),
        `Lauf ${an.status} · .gz ${existsSync(gz) ? "da" : "FEHLT"} · gunzip -c: ${zeilen.length} Zeilen bei ${an.chat} Chat-Anfrage(n) am Stub · Authorization im Text: ${/authorization/i.test(text) ? "JA" : "nein"} · Schlüssel im Text: ${text.includes(W36_KEY) ? "JA" : "nein"} · .jsonl: ${jsonlDa ? "NOCH DA" : "weg"} · Schlüssel am Draht (Stub sah Bearer): ${auth.every((a) => a === `Bearer ${W36_KEY}`) ? "ja" : "NEIN"} · run.md-Zeile: ${runMd.includes("Call log: calls.jsonl.gz") ? "da" : "FEHLT"}${gunzipFehler ? ` · gunzip: ${gunzipFehler}` : ""}`);
    }

    // Gegenprobe: Einstellung aus, derselbe Aufbau → keine Datei.
    await cdp.evaluate(`${PLUGIN}.settings.recordCalls = false; await ${PLUGIN}.saveSettings(); return true;`);
    const aus = await w36Lauf(cdp, root, "zz-w36-aus", [], stub, { apiKey: W36_KEY });
    if (aus === null) { unmeasured(P_MS_AUS, "der Lauf endete nicht innerhalb von 20 s"); }
    else {
      const dateien = await cdp.evaluate<string[]>(`const l = await app.vault.adapter.list(${JSON.stringify(aus.runDir)}); return [...l.files, ...l.folders];`);
      const runMd = await cdp.evaluate<string>(`return await app.vault.adapter.read(${JSON.stringify(`${aus.runDir}/run.md`)});`);
      record(P_MS_AUS, aus.chat >= 1 && !dateien.some((d) => d.includes("calls.jsonl")) && !runMd.includes("Mitschnitt"),
        `Lauf ${aus.status} · ${aus.chat} Chat-Anfrage(n) · Inhalt des Lauf-Ordners: ${dateien.map((d) => d.split("/").pop()).join(", ")}`);
    }
  } finally {
    await stub.stop();
    if (secretId) await cdp.evaluate(`app.secretStorage.setSecret(${JSON.stringify(secretId)}, ""); return true;`).catch(() => undefined);
  }
}

async function w36Seed(cdp: Cdp, root: string): Promise<void> {
  const lauf = async (punkt: Punktname, id: string, stub: LlmStub, erwartetGesendet: boolean): Promise<void> => {
    try {
      const l = await w36Lauf(cdp, root, id, ["seed: 42"], stub, {});
      if (l === null) { unmeasured(punkt, "der Lauf endete nicht innerhalb von 20 s oder die Persona kam nicht in den metadataCache"); return; }
      const body = stub.anfragen().filter((x) => x.route === "chat")[0]?.json as Record<string, unknown> | null | undefined;
      const runMd = await cdp.evaluate<string>(`return await app.vault.adapter.read(${JSON.stringify(`${l.runDir}/run.md`)});`);
      const seedZeile = runMd.split("\n").find((z) => z.startsWith("- Seed:")) ?? "(keine Seed-Zeile)";
      const amDraht = body !== null && body !== undefined && "seed" in body ? body.seed : undefined;
      const probe = stub.alleAnfragen().filter((x) => x.pfad === "/api/config" || x.pfad === "/api/v0/models").map((x) => x.pfad).join(", ");
      const ok = erwartetGesendet
        ? amDraht === 42 && JSON.stringify(body).includes('"seed":42') && seedZeile === "- Seed: 42"
        : amDraht === undefined && /^- Seed: 42 \(not sent/.test(seedZeile);
      record(punkt, body !== null && body !== undefined && ok,
        `Lauf ${l.status} · seed am Draht: ${amDraht === undefined ? "nicht im Body" : JSON.stringify(amDraht)} · run.md: „${seedZeile}“ · Probe des Plugins am Stub: ${probe || "keine"}`);
    } finally { await stub.stop(); }
  };
  // Open WebUI erkennt der Kit-Probe an GET /api/config mit version und features.
  await lauf(P_SEED_OWUI, "zz-w36-owui",
    await startLlmStub({ models: ["fake-modell"], standard: '{"items":[]}', zusatz: { "GET /api/config": () => ({ json: { version: "0.6.0", features: { auth: false } } }) } }), true);
  // LM Studio erkennt er an GET /api/v0/models mit dem Modell.
  await lauf(P_SEED_LMS, "zz-w36-lms",
    await startLlmStub({ models: ["fake-modell"], standard: '{"items":[]}', kontext: { geladen: 8192 } }), false);
}

async function w36Grenzen(cdp: Cdp): Promise<void> {
  const ui = await einstellungenOeffnen(cdp);
  if (!ui) { unmeasured(P_ZAHL_GRENZEN, "Einstellungen ließen sich nicht öffnen"); return; }
  try {
    const g = await ui.evaluate<Record<string, { min: string | null; max: string | null } | null>>(`
      const feld = (re) => {
        const z = [...document.querySelectorAll(".setting-item")].find((r) => re.test(r.querySelector(".setting-item-name")?.textContent.trim() ?? ""));
        const i = z?.querySelector("input");
        return i ? { min: i.getAttribute("min"), max: i.getAttribute("max") } : null;
      };
      return { zeit: feld(/^(Wall-clock limit|Zeitlimit)/), aufruf: feld(/^(Call timeout|Aufruf-Timeout)/) };`);
    record(P_ZAHL_GRENZEN, g.zeit?.min === "1" && g.aufruf?.min === "10" && g.aufruf?.max === "86400",
      `Zeitlimit min=${JSON.stringify(g.zeit?.min)} · Aufruf-Frist min=${JSON.stringify(g.aufruf?.min)} max=${JSON.stringify(g.aufruf?.max)}`);
  } finally {
    if (ui !== cdp) ui.close();
    await schliesseEinstellungen(cdp).catch(() => undefined);
  }
}

/** Bilder der Einstellungen zum Ansehen (SMOKE_SHOT_DIR): der Abschnitt Anfrage mit der seed-Zeile, danach die Gruppe Erweitert mit dem Mitschnitt. */
async function w36Bilder(cdp: Cdp): Promise<void> {
  const dir = process.env.SMOKE_SHOT_DIR;
  if (!dir) { skipped(P_BILD_MS, "SMOKE_SHOT_DIR nicht gesetzt"); return; }
  const ui = await einstellungenOeffnen(cdp);
  if (!ui) { unmeasured(P_BILD_MS, "Einstellungen ließen sich nicht öffnen"); return; }
  try {
    await ui.evaluate(`
      // Ein Suchbegriff aus einem früheren Punkt (Gegenprobe der Einstellungs-Suche) bliebe sonst im Bild stehen.
      const suche = document.querySelector(".setting-search-input input, input[type=search]");
      if (suche && suche.value !== "") { suche.value = ""; suche.dispatchEvent(new Event("input", { bubbles: true })); await new Promise((r) => setTimeout(r, 400)); }
      const wurzel = document.querySelector(".modal.mod-settings") ?? document.body;
      const kopf = [...wurzel.querySelectorAll(".okit-collapsible-header")].find((h) => /^(Request|Anfrage)$/.test(h.textContent.trim()));
      const koerper = kopf ? kopf.nextElementSibling : null;
      if (koerper?.classList.contains("is-collapsed")) kopf.click();
      await new Promise((r) => setTimeout(r, 500));
      return true;`);
    const vorhanden = await ui.evaluate<{ seed: boolean; mitschnitt: boolean }>(`
      const seed = document.querySelector('input[data-field="seed"]');
      seed?.scrollIntoView({ block: "center" });
      await new Promise((r) => setTimeout(r, 400));
      const namen = [...document.querySelectorAll(".setting-item-name")].map((n) => n.textContent.trim());
      return { seed: Boolean(seed), mitschnitt: namen.some((n) => /^(Record every model call|Jeden Modellaufruf mitschneiden)$/.test(n)) };`);
    writeFileSync(`${dir}/einstellungen-anfrage-seed.png`, await capture(ui));
    await ui.evaluate(`
      const z = [...document.querySelectorAll(".setting-item")].find((r) => /^(Record every model call|Jeden Modellaufruf mitschneiden)/.test(r.querySelector(".setting-item-name")?.textContent.trim() ?? ""));
      z?.scrollIntoView({ block: "center" });
      await new Promise((r) => setTimeout(r, 400));
      return true;`);
    writeFileSync(`${dir}/einstellungen-mitschnitt.png`, await capture(ui));
    record(P_BILD_MS, vorhanden.seed && vorhanden.mitschnitt, `Zeile seed (data-field) ${vorhanden.seed ? "da" : "FEHLT"} · Zeile Mitschnitt ${vorhanden.mitschnitt ? "da" : "FEHLT"} · Bilder in ${dir}`);
  } finally {
    if (ui !== cdp) ui.close();
    await schliesseEinstellungen(cdp).catch(() => undefined);
  }
}

/** Der zweite Dialog „Lauf verwerfen“ (Paket 2): ein Lauf im Altformat (`undo/<runId>/`, wie vault-crews ihn bis 0.34.0 schrieb), dessen Einträge sich nicht zurückschreiben lassen
 *  (alter Pfad belegt; Pfad im Konfigurationsordner gesperrt). „Letzten Lauf rückgängig machen“ fragt dann gleich nach dem Verwerfen. Gemessen wird der Dialog, Abbrechen und die Notice
 *  danach; mit `SMOKE_SHOT_DIR` ein Bild zum Ansehen. Der echte Weg bis zum Plan (Verschieben, Notiz löschen, Rückgängig) ist der Handteil in docs/SMOKE.md. */
async function w36Verwerfen(cdp: Cdp): Promise<void> {
  const runId = "zz-w36-verwerfen-0000";
  await clearNotices(cdp);
  await cdp.evaluate(`
    const a = app.vault.adapter;
    const dir = app.vault.configDir + "/plugins/vault-crews/undo/${runId}";
    for (const o of [app.vault.configDir + "/plugins/vault-crews/undo", dir, dir + "/blobs", "Ziel", "Inbox"]) if (!(await a.exists(o))) await a.mkdir(o);
    await a.write("Ziel/a.md", "NEU"); await a.write("Inbox/a.md", "fremd");
    await a.write(dir + "/blobs/0.snapshot", "ALT"); await a.write(dir + "/blobs/1.snapshot", "ALT");
    const gesperrt = app.vault.configDir + "/zz-w36.md";
    const entries = [
      { path: "Ziel/a.md", movedFrom: "Inbox/a.md", existedBefore: true, preHash: null, postHash: null, blob: "0.snapshot" },
      { path: gesperrt, existedBefore: true, preHash: null, postHash: null, blob: "1.snapshot" },
    ];
    await a.write(dir + "/manifest.json", JSON.stringify({ runId: ${JSON.stringify(runId)}, teamId: "zz-w36-verwerfen", createdAt: Date.now(), entries }));
    window.__w36LastRuns = { ...${PLUGIN}.lastRuns };
    ${PLUGIN}.lastRuns["zz-w36-verwerfen"] = { status: "ok", when: Date.now() + 60000, runId: ${JSON.stringify(runId)}, undoable: true, writes: 2, durationS: 1, errorKind: null };
    window.__w36Verwerfen = ${PLUGIN}.startUndo().then(() => "fertig", (e) => String(e));
    return true;`);
  const dialog = await pollUntil<{ text: string; knopf: string; warnung: boolean }>(cdp, `
    const m = [...document.querySelectorAll(".modal-container .modal")].find((x) => /Discard run|Lauf verwerfen/.test(x.innerText));
    if (!m) return null;
    const b = [...m.querySelectorAll(".modal-button-container button")].find((x) => /^(Discard run|Lauf verwerfen)$/.test(x.textContent.trim()));
    return { text: m.innerText.replace(/\\s+/g, " "), knopf: b?.textContent.trim() ?? "", warnung: b ? ${istZerstoerendJs("b")} : false };`, 10_000, 250).catch(() => null);
  if (dialog === null) {
    unmeasured(P_VERWERFEN, `kein Dialog „Discard run“ binnen 10 s; Notices: ${await notices(cdp)}`);
    await swSchliesseDialoge(cdp);
    return;
  }
  const dir = process.env.SMOKE_SHOT_DIR;
  if (dir) writeFileSync(`${dir}/dialog-lauf-verwerfen.png`, await capture(cdp));
  const abgebrochen = await cdp.evaluate<boolean>(`
    const m = [...document.querySelectorAll(".modal-container .modal")].find((x) => /Discard run|Lauf verwerfen/.test(x.innerText));
    const b = m && [...m.querySelectorAll(".modal-button-container button")].find((x) => /^(Cancel|Abbrechen)$/.test(x.textContent.trim()));
    if (!b) return false; b.click(); return true;`);
  const ende = await pollUntil<string>(cdp, `return window.__w36Verwerfen && (await Promise.race([window.__w36Verwerfen, new Promise((r) => setTimeout(() => r(null), 200))]));`, 5_000, 250).catch(() => null);
  const notice = await notices(cdp);
  const ok = /Ziel\/a\.md — (old path is taken|alter Pfad belegt)/.test(dialog.text)
    && /zz-w36\.md — (its path must not be written|sein Pfad darf nicht beschrieben werden)/.test(dialog.text)
    && /pre-run copies|Vorab-Abbilder/.test(dialog.text)
    && dialog.warnung && abgebrochen && ende === "fertig"
    && /stays undoable|rückgängig-fähig/.test(notice) && !/Run discarded|Lauf verworfen/.test(notice);
  record(P_VERWERFEN, ok,
    `Dialog: „${swKurz(dialog.text, 260)}“ · Knopf „${dialog.knopf}“ ${dialog.warnung ? "zerstörend (mod-destructive/mod-warning)" : "OHNE mod-destructive und mod-warning"} · Abbrechen ${abgebrochen ? "geklickt" : "NICHT gefunden"} · startUndo: ${ende ?? "hängt"} · Notice: „${swKurz(notice, 160)}“${dir ? ` · Bild ${dir}/dialog-lauf-verwerfen.png` : ""}`);
  await cdp.evaluate(`
    delete window.__w36Verwerfen;
    delete ${PLUGIN}.lastRuns["zz-w36-verwerfen"];
    const a = app.vault.adapter;
    await a.rmdir(app.vault.configDir + "/plugins/vault-crews/undo/${runId}", true);
    for (const p of ["Ziel/a.md", "Inbox/a.md"]) if (await a.exists(p)) await a.remove(p);
    delete window.__w36LastRuns;
    return true;`).catch(() => undefined);
}

async function abschnittWelle36(cdp: Cdp): Promise<void> {
  const root = await cdp.evaluate<string>(`return ${PLUGIN}.settings.crewRoot.replace(/\\/+$/, "");`);
  const basis = await cdp.evaluate<string>(`return app.vault.adapter.basePath;`);
  const ordner = "zz-w36-ordner";
  const vorher = await cdp.evaluate<{ endpoints: unknown; recordCalls: boolean }>(
    `return { endpoints: JSON.parse(JSON.stringify(${PLUGIN}.settings.endpoints)), recordCalls: ${PLUGIN}.settings.recordCalls };`);
  const ids = ["zz-w36-an", "zz-w36-aus", "zz-w36-owui", "zz-w36-lms"];
  const aufraeumen: string[] = [`${root}/agents/zz-w36-agent.md`, ...ids.map((i) => `${root}/teams/${i}.md`), `${ordner}/a.md`];
  try {
    await cdp.evaluate(`
      for (const d of [${JSON.stringify(root)}, ${JSON.stringify(root + "/teams")}, ${JSON.stringify(root + "/agents")}, ${JSON.stringify(ordner)}]) {
        if (!app.vault.getAbstractFileByPath(d)) await app.vault.createFolder(d);
      }
      await app.vault.create(${JSON.stringify(`${ordner}/a.md`)}, "---\\npriority: mittel\\n---\\nInhalt\\n");
      return true;`);
    await w36Grenzen(cdp);
    await w36Mitschnitt(cdp, root, basis);
    await w36Seed(cdp, root);
    await w36Bilder(cdp);
    await w36Verwerfen(cdp);
  } finally {
    const laeufe = await cdp.evaluate<string[]>(`
      const out = [];
      for (const id of ${JSON.stringify(ids)}) { const r = ${PLUGIN}.lastRuns[id]; if (r?.runId) out.push(${JSON.stringify(root + "/runs/")} + r.runId); delete ${PLUGIN}.lastRuns[id]; }
      return out;`).catch(() => [] as string[]);
    await cdp.evaluate(`
      for (const p of ${JSON.stringify([...aufraeumen, ...laeufe, ordner])}) {
        const f = app.vault.getAbstractFileByPath(p);
        if (f) { await app.vault.delete(f, true); continue; }
        if (await app.vault.adapter.exists(p)) await app.vault.adapter.rmdir(p, true);
      }
      ${PLUGIN}.settings.endpoints = ${JSON.stringify(vorher.endpoints)};
      ${PLUGIN}.settings.recordCalls = ${JSON.stringify(vorher.recordCalls)};
      await ${PLUGIN}.saveSettings();
      return true;`).catch(() => undefined);
  }
}

/** Trägt man einen Schlüssel ein, muss die Oberfläche sagen, dass Anfragen dieses
 *  Endpunkts den Rechner verlassen. Das ist keine Kosmetik: es ist die einzige Stelle,
 *  an der ein unbeaufsichtigt laufendes Plugin den Nutzer darüber informiert. */
async function abschnittDrittanbieter(cdp: Cdp): Promise<void> {
  const vorher = await cdp.evaluate<unknown>(
    `return app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].settings.endpoints;`,
  );
  await cdp.evaluate(`
    const p = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    p.settings.endpoints = [{ url: "http://localhost:1234", apiKey: "smoke-test-key-123", model: "" }];
    await p.saveSettings();
    app.setting.open();
    app.setting.openTabById(${JSON.stringify(PLUGIN_ID)});
    await new Promise((r) => setTimeout(r, 700));
    return true;
  `);
  const ui = await einstellungenOeffnen(cdp);
  // Der Hinweis ist ein ICON mit Tooltip, kein Fliesstext — im innerText steht er nicht.
  // Der erste Lauf suchte im Text und meldete ihn deshalb faelschlich als fehlend.
  const hinweis = ui
    ? await ui.evaluate<{ da: boolean; label: string } | null>(`
        const wurzel = document.querySelector(".modal.mod-settings .vertical-tab-content")
          || document.querySelector(".vertical-tab-content");
        if (!wurzel) return null;
        const el = wurzel.querySelector(".okit-ep-thirdparty");
        return { da: Boolean(el), label: el ? (el.getAttribute("aria-label") || "") : "" };
      `)
    : null;
  if (hinweis === null) {
    unmeasured("Schlüssel führt zum Drittanbieter-Hinweis", "Tab-Inhalt nicht gefunden — Gegenstand nicht erreicht");
  } else {
    record(
      "Schlüssel führt zum Drittanbieter-Hinweis",
      hinweis.da,
      hinweis.da
        ? `Hinweis sichtbar: „${hinweis.label}"`
        : "Hinweis FEHLT, obwohl ein Schlüssel gesetzt ist",
    );
  }
  if (ui && ui !== cdp) ui.close();
  await cdp.evaluate(`
    const p = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    p.settings.endpoints = ${JSON.stringify(vorher)};
    await p.saveSettings();
    return true;
  `);
}

// --- Hauptlauf ---------------------------------------------------------------

// --- Abschnitt: deklarative Settings-API --------------------------------------

/**
 * Die Umstellung auf `getSettingDefinitions()` (Obsidian ≥ 1.13) verlegt das Zeichnen der
 * Einstellungen vom eigenen Code zum Host. Was danach in der Oberfläche steht, kann kein
 * vitest-Fall mehr zeigen — und die Fallstricke der Umstellung sind allesamt **stille**:
 * eine Zeile, die per `visible: false` versteckt statt weggelassen wird (der native
 * Renderer wertet das an Gruppen-Items nicht aus, sie bleibt stehen), eine Zeile ohne
 * eigenen Renderer (die überspringt er stillschweigend).
 *
 * Beides zusammen ist der Grund, aus dem der Umbau überhaupt lohnt: ohne die Methode
 * erscheint KEINE Einstellung dieses Plugins in Obsidians Einstellungs-Suche.
 *
 * Unter 1.12 gibt es den nativen Pfad nicht; dort wird der Abschnitt übersprungen statt rot.
 */
async function abschnittDeklarativ(cdp: Cdp): Promise<void> {
  console.log("\n── Deklarative Settings-API ──");

  const ui = await einstellungenOeffnen(cdp);
  if (!ui) {
    unmeasured("Deklarative API vorhanden", "Einstellungen-Tab nicht zu oeffnen (gilt für alle Punkte dieses Abschnitts)");
    return;
  }

  // Die Definitionen leben im HAUPTfenster: das ausgelagerte Einstellungen-Fenster hat ab
  // 1.13 einen eigenen JS-Kontext und kennt kein `app` (Fund yijing-oracle 2026-08-16).
  const defs = await cdp.evaluate<{
    hatUpdate: boolean;
    gruppen: number;
    leereGruppen: number;
    uebernommen: number | null;
    elemente: number;
    hilfeErstes: boolean;
    mitVisible: number;
    bereiche: number;
    bereicheVersteckt: number;
    stumm: number;
    suchbegriff: string | null;
    pluginName: string;
  } | null>(`
    const tab = app.setting.activeTab;
    if (!tab || typeof tab.getSettingDefinitions !== "function") return null;
    const d = tab.getSettingDefinitions();
    const flach = (items) => items.flatMap((i) => [i, ...flach(i.items || [])]);
    const alle = flach(d);
    return {
      hatUpdate: typeof tab.update === "function",
      // Die Hilfe-Zeile ist das ERSTE Element und keine Gruppe: Gruppen sind die Elemente mit items.
      gruppen: d.filter((g) => g.items).length,
      leereGruppen: d.filter((g) => g.items && !g.items.length).length,
      elemente: d.length,
      hilfeErstes: Boolean(d[0] && !d[0].items && !d[0].heading && typeof d[0].render === "function"),
      uebernommen: Array.isArray(tab.settingItems) ? tab.settingItems.length : null,
      // Die Bereiche der Kit-Übersicht (oberste Ebene, mit eigenen Zeilen) tragen "visible" als Funktion: ein Bereich ohne sichtbare Zeile
      // verschwindet (obsidian-kit settings-overview). Verboten bleibt "visible" an den Zeilen darunter, und gerade jetzt darf kein Bereich fehlen.
      mitVisible: alle.filter((i) => !(d.includes(i) && i.items) && i.visible !== undefined).length,
      bereiche: d.filter((i) => i.items).length,
      bereicheVersteckt: d.filter((i) => i.items && (typeof i.visible === "function" ? !i.visible() : i.visible === false)).length,
      stumm: alle.filter((i) => !i.heading && !i.items && !i.control && !i.render).length,
      suchbegriff: (d[2] && d[2].items && d[2].items[0] && d[2].items[0].name) || null,
      pluginName: app.plugins.manifests[${JSON.stringify(PLUGIN_ID)}].name,
    };
  `);

  if (!defs) {
    record("Deklarative API vorhanden", false, "getSettingDefinitions() fehlt am aktiven Tab");
    await schliesseEinstellungen(cdp);
    return;
  }
  record("Deklarative API vorhanden", true, "getSettingDefinitions() liefert Definitionen");
  if (!defs.hatUpdate) {
    alleUebersprungen([
      "Tab liefert Definitionen und der Host uebernimmt sie",
      "keine versteckten und keine stummen Zeilen",
      "Hilfe-Zeile ist das erste Element und die erste Zeile im Tab",
      "Einstellungen erscheinen in Obsidians Einstellungs-Suche",
      "Einstellungsseite zeichnet ihre Zeilen aus den Definitionen",
    ], "Obsidian ohne native Settings-API (unter dem Floor)");
    await schliesseEinstellungen(cdp);
    return;
  }

  record(
    "Tab liefert Definitionen und der Host uebernimmt sie",
    defs.gruppen > 0 && defs.leereGruppen === 0 && defs.uebernommen === defs.elemente,
    `${defs.gruppen} Gruppen (+ Hilfe-Zeile = ${defs.elemente} Elemente), ${defs.leereGruppen} leer, vom Host uebernommen: ${String(defs.uebernommen)}`,
  );

  // Die beiden Fallstricke aus REGISTRY.md, gemessen statt geglaubt: bedingte Zeilen
  // gehoeren weggelassen, und jede Zeile braucht einen Regler oder einen eigenen Renderer
  // (sonst ueberspringt der native Renderer sie).
  record(
    "keine versteckten und keine stummen Zeilen",
    defs.mitVisible === 0 && defs.bereicheVersteckt === 0 && defs.bereiche > 0 && defs.stumm === 0,
    `${defs.mitVisible} Zeilen mit visible, ${defs.bereicheVersteckt} von ${defs.bereiche} Bereichen versteckt, ${defs.stumm} ohne Regler/Renderer`,
  );

  // Hilfe-Zeile (UI-STANDARD §8): erstes Element der Definitionen UND erste gezeichnete Zeile,
  // mit Text-Knopf und bug-Icon. Geklickt wird nicht — ein Klick oeffnet den System-Browser;
  // die URLs prueft der Unit-Test. Der Screenshot (SMOKE_SHOT_DIR) ist zum Ansehen.
  const hilfe = await ui.evaluate<{ name: string; knopf: boolean; bug: boolean } | null>(`
    const c = document.querySelector(".vertical-tab-content");
    const z = c && c.querySelector(".setting-item");
    if (!z) return null;
    const n = z.querySelector(".setting-item-name");
    return { name: n ? n.textContent : "", knopf: Boolean(z.querySelector("button")), bug: Boolean(z.querySelector(".clickable-icon")) };
  `);
  record(
    "Hilfe-Zeile ist das erste Element und die erste Zeile im Tab",
    defs.hilfeErstes && hilfe !== null && /^(Help|Hilfe)$/.test(hilfe.name) && hilfe.knopf && hilfe.bug,
    `Definition zuerst: ${String(defs.hilfeErstes)} · erste Zeile: ${JSON.stringify(hilfe)}`,
  );
  const shotDir = process.env.SMOKE_SHOT_DIR;
  if (shotDir) writeFileSync(`${shotDir}/hilfe-zeile.png`, await capture(ui));

  // Der eigentliche Gewinn. Der Suchbegriff kommt aus der eigenen Definition, nicht aus
  // einer festen Zeichenkette — sonst misst der Treiber die UI-Sprache.
  if (defs.suchbegriff) {
    const treffer = await sucheInEinstellungen(ui, defs.suchbegriff, defs.pluginName);
    const nichts = await sucheInEinstellungen(ui, "zzqqxx-gibtesnicht", defs.pluginName);
    record(
      "Einstellungen erscheinen in Obsidians Einstellungs-Suche",
      treffer > 0 && nichts === 0,
      `„${defs.suchbegriff}" → ${treffer} Treffer unter „${defs.pluginName}", Unsinn → ${nichts}`,
    );
  } else {
    // Bewusst ROT statt übersprungen: kein ableitbarer Suchbegriff heißt, dass die
    // Definitionen leer oder umgebaut sind — und ohne Definitionen findet die Suche
    // nachweislich nichts. Genau das ist der Defekt, den dieser Abschnitt messen soll.
    // (Die Gegenprobe gegen den Vor-Stand hat diesen Skip als Lücke aufgedeckt: er ließ
    // den Defektfall wie „nicht gemessen" aussehen statt wie „durchgefallen".)
    record(
      "Einstellungen erscheinen in Obsidians Einstellungs-Suche",
      false,
      "kein Suchbegriff aus den Definitionen ableitbar — sie sind leer oder umgebaut",
    );
  }

  // Die Seite ist nur deklarativ (Floor 1.15.1): Beim Öffnen zeichnet der Host die Definitionen; Zeilen müssen sichtbar sein.
  const nativZeilen = await zeilenZahl(ui);
  record("Einstellungsseite zeichnet ihre Zeilen aus den Definitionen", nativZeilen > 0, `${nativZeilen} Zeilen`);

  await schliesseEinstellungen(cdp);
}

/** Gerenderte Setting-Zeilen in der Einstellungen-Oberflaeche. */
async function zeilenZahl(ui: Cdp): Promise<number> {
  return ui.evaluate<number>(`
    const wurzel = document.querySelector(".modal.mod-settings .vertical-tab-content")
      || document.querySelector(".vertical-tab-content-container .vertical-tab-content")
      || document.querySelector(".vertical-tab-content");
    return wurzel ? wurzel.querySelectorAll(".setting-item").length : -1;
  `);
}

/** Tippt in Obsidians Einstellungs-Suche und zaehlt die Treffer, die UNSEREM Plugin
 *  zugeordnet sind — die Ergebnisse stehen je Tab in einer eigenen Gruppe. */
async function sucheInEinstellungen(ui: Cdp, begriff: string, pluginName: string): Promise<number> {
  return ui.evaluate<number>(`
    const feld = document.querySelector('input[type="search"]');
    if (!feld) return -1;
    feld.value = ${JSON.stringify(begriff)};
    feld.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 600));
    const gruppe = [...document.querySelectorAll(".setting-search-result-group")].find(
      (g) => g.querySelector(".setting-search-result-tab-label")?.textContent?.trim() === ${JSON.stringify(pluginName)},
    );
    return gruppe ? gruppe.querySelectorAll(".setting-search-result-item").length : 0;
  `);
}

// --- Abschnitt: Panel — die drei stummen Zustände -----------------------------

/** Wartet auf eine Bedingung im Renderer und meldet, OB sie eintrat — statt zu werfen.
 *  Ein Prüfpunkt soll rot werden, nicht den Lauf abbrechen. Der Ausdruck wird hier in
 *  `return Boolean(...)` gewickelt, weil `cdp.evaluate` einen Funktionskörper nimmt: ein
 *  Ausdruck ohne `return` ist still falsy und liefe in jeden Timeout. */
async function wartetAuf(cdp: Cdp, ausdruck: string, timeoutMs = 6000): Promise<boolean> {
  return Boolean(await pollUntil<boolean>(cdp, `return Boolean(${ausdruck});`, timeoutMs, 250));
}

/** Legt eine Crew-Datei an und gibt "ok" oder den Fehlertext des Renderers zurueck.
 *  `cdp.evaluate` wirft bei einer Renderer-Ausnahme nur „Uncaught" — der Grund bleibt drin
 *  stecken. Hier wird er gefangen und als Wert herausgereicht, damit er im Pruefpunkt steht. */
async function anlegen(cdp: Cdp, pfad: string): Promise<string> {
  return await cdp.evaluate<string>(`
    try {
      const inhalt = ["---", "crew-kind: team", "---", ""].join(String.fromCharCode(10));
      await app.vault.create(${JSON.stringify(pfad)}, inhalt);
      return "ok";
    } catch (e) { return (e && e.message) ? e.message : String(e); }
  `);
}

const PANEL_SEL = `.workspace-leaf-content[data-type="vault-crews-panel"]`;
const PANEL = `document.querySelector('${PANEL_SEL}')`;

/** Bei Rot: je Panel-Blatt, wo es steht, ob Obsidian es aufgeschoben hat und was darin gezeichnet ist. */
async function panelBefund(cdp: Cdp): Promise<string> {
  return await cdp.evaluate<string>(`
    return JSON.stringify(app.workspace.getLeavesOfType("vault-crews-panel").map((l) => ({
      seite: l.getRoot() === app.workspace.rightSplit ? "rechts" : l.getRoot() === app.workspace.leftSplit ? "links" : "mitte",
      aufgeschoben: Boolean(l.isDeferred),
      sichtbar: l.view.containerEl.getBoundingClientRect().width > 0,
      tab: l.view.containerEl.querySelector('.okit-hub-tab[aria-selected="true"]')?.textContent ?? null,
      inhalt: l.view.containerEl.innerHTML.slice(0, 200),
    })));
  `).catch((e) => String(e));
}

/**
 * Misst die drei Lagen, in denen das Panel bis 0.9.5 schwieg — und misst dabei zwei davon
 * in EINEM Zug: die verirrte Datei wird angelegt, **während das Panel offen steht**. Sie
 * kann dort also nur erscheinen, wenn der Vault-Watcher greift (Punkt 2) UND die Zählung
 * stimmt (Punkt 1). Ohne Watcher bliebe das Panel stumm, bis jemand es neu öffnet.
 *
 * Der Abschnitt legt zwei Dateien im crewRoot an und räumt sie im `finally` wieder weg;
 * die Gegenprobe „Hinweis verschwindet wieder" ist selbst ein Prüfpunkt — ein Hinweis, der
 * bleibt, wäre so falsch wie einer, der nie kommt.
 */
async function abschnittPanel(cdp: Cdp): Promise<void> {
  try {
    await panelMessungen(cdp);
    record("Panel — Abschnitt lief bis zum Ende", true, "kein Abbruch");
  } catch (e) {
    if (e instanceof AbbruchAusnahme || istAbgebrochen()) throw e;   // ein Abbruch ist kein Befund und wird nicht als „rot“ verbucht
    // Gemessen 2026-09-02: ein Absturz mitten im Abschnitt liess drei Pruefpunkte weg, und
    // die Schlusszeile meldete trotzdem „20/20 gemessene Pruefpunkte gruen". Nicht erreicht
    // ist nicht dasselbe wie bestanden.
    record("Panel — Abschnitt lief bis zum Ende", false,
      `abgebrochen: ${e instanceof Error ? e.message : String(e)}`);
  }
}

async function panelMessungen(cdp: Cdp): Promise<void> {
  const root = await cdp.evaluate<string>(
    `return app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].settings.crewRoot;`,
  );
  if (!root) {
    unmeasured("Panel — verirrte Crew-Datei wird benannt, ohne das Panel neu zu öffnen", "crewRoot nicht lesbar");
    unmeasured("Panel — ungültige Crew trägt ein Warndreieck mit Fehlertext", "crewRoot nicht lesbar");
    return;
  }
  const verirrt = `${root}/zz-smoke-verirrt.md`;
  const kaputt = `${root}/teams/zz-smoke-kaputt.md`;

  // Der crewRoot ist eine Einstellung und kann nach dem Migrations-Abschnitt auf einen Ordner
  // zeigen, den es im Vault nicht gibt — `app.vault.create` wirft dann, und zwar im Renderer.
  // Beides absichern: Ordner anlegen, und den Wert in die Detailzeile schreiben, damit ein
  // Fehlschlag nicht raten laesst, gegen WELCHEN Ordner gemessen wurde.
  const ordnerDa = await cdp.evaluate<string>(`
    try {
      for (const d of [${JSON.stringify("${root}")}, ${JSON.stringify("${root}")} + "/teams"]) {
        if (!app.vault.getAbstractFileByPath(d)) await app.vault.createFolder(d);
      }
      return "ok";
    } catch (e) { return "Ordner fehlt und laesst sich nicht anlegen: " + (e && e.message ? e.message : String(e)); }
  `.replace(/\$\{root\}/g, root));
  if (ordnerDa !== "ok") {
    record("Panel — crewRoot ist bespielbar", false, `crewRoot „${root}": ${ordnerDa}`);
    return;
  }
  record("Panel — crewRoot ist bespielbar", true, `crewRoot „${root}"`);

  // Ein aus dem Arbeitsbereich wiederhergestelltes Blatt (zweiter Lauf auf demselben Vault) hat die Läufe der früheren Abschnitte miterlebt
  // und zeigt deren Ergebnis statt der Crew-Liste. Gemessen wird ein neu geöffnetes Blatt.
  await cdp.evaluate(`app.workspace.detachLeavesOfType("vault-crews-panel"); return true;`);
  await cdp.evaluate(`await app.commands.executeCommandById("${PLUGIN_ID}:open-crews-panel"); return true;`);
  // KEIN skipped() hier: ein Panel, das auf seinen eigenen Befehl nicht aufgeht, ist ein
  // Befund am Prüfling, keine fehlende Umgebung. `skipped` zählt als grün — wer das
  // verwechselt, verbucht den gesuchten Defekt als Nichtmessung (gemessen 2026-09-02 in
  // obsidian-transmute: zwei Punkte standen monatelang „übersprungen", Bilanz sah 25/25 aus).
  if (!await wartetAuf(cdp, PANEL)) {
    record("Panel — öffnet auf den eigenen Befehl", false, "Panel-Blatt erschien nicht");
    return;
  }
  record("Panel — öffnet auf den eigenen Befehl", true, "Panel-Blatt erschien");

  // Vor der Abwesenheits-Messung warten, bis der Panel-INHALT steht. Sonst misst der
  // Prüfpunkt unten nur, dass noch nichts gerendert ist — eine Abwesenheit ist erst dann
  // eine Aussage, wenn die Anwesenheit überhaupt möglich war. (Dieselbe Klasse Fehler wie
  // ein Klick vor der ersten UI-Freigabe: die Messung misst ihren eigenen Zeitpunkt.)
  const inhaltDa = await wartetAuf(cdp,
    `${PANEL}.querySelector(".vault-crews-team-list, .vault-crews-empty")`);
  record("Panel — Inhalt ist gerendert, bevor gemessen wird", inhaltDa,
    inhaltDa ? "Team-Liste oder Empty-State steht" : `weder Liste noch Empty-State nach 6s · ${await panelBefund(cdp)}`);

  // Hub-Tab-Leiste (Kit `buildHubInto`, seit Welle 20): Gegenstand ist die Leiste selbst, nicht der Inhalt.
  // Der Text der Beschriftung ist sprachabhängig, deshalb Anzahl, Rolle und Icon statt Wortlaut.
  const hub = await cdp.evaluate<{ tabs: number; rollen: boolean; icons: boolean; labels: string[]; erster: string | null }>(`
    const tabs = [...${PANEL}.querySelectorAll(".okit-hub-tab")];
    return {
      tabs: tabs.length,
      rollen: tabs.length > 0 && tabs.every((b) => b.getAttribute("role") === "tab")
        && ${PANEL}.querySelectorAll('[role="tablist"]').length === 1,
      icons: tabs.length > 0 && tabs.every((b) => (b.querySelector(".okit-hub-tab-icon")?.innerHTML ?? "").length > 0),
      labels: tabs.map((b) => b.querySelector(".okit-hub-tab-label")?.textContent ?? ""),
      erster: tabs[0]?.getAttribute("aria-selected") ?? null,
    };
  `);
  record("Panel — Hub-Leiste: zwei Tabs mit gerendertem Icon, ARIA-Rollen, erster Tab aktiv",
    hub.tabs === 2 && hub.rollen && hub.icons && hub.erster === "true" && hub.labels.every((l) => l.length > 0),
    `Tabs ${hub.tabs} · Rollen ${hub.rollen} · Icons ${hub.icons} · Labels ${JSON.stringify(hub.labels)} · aria-selected[0] ${String(hub.erster)}`);

  const wechsel = await cdp.evaluate<{ verlauf: boolean; crewsLeer: boolean; zurueck: boolean }>(`
    const tabs = [...${PANEL}.querySelectorAll(".okit-hub-tab")];
    const warte = (ms) => new Promise((r) => setTimeout(r, ms));
    const panel = (id) => ${PANEL}.querySelector('.okit-hub-panel[data-tab="' + id + '"]');
    tabs[1]?.click(); await warte(500);
    const verlauf = Boolean(panel("history")?.querySelector(".vault-crews-empty, .vault-crews-summary, .vault-crews-history-list"))
      && !panel("history")?.classList.contains("is-hidden") && panel("crews")?.classList.contains("is-hidden") === true;
    const crewsLeer = (panel("crews")?.children.length ?? -1) === 0;
    tabs[0]?.click(); await warte(500);
    const zurueck = Boolean(panel("crews")?.querySelector(".vault-crews-team-list, .vault-crews-empty"))
      && panel("history")?.classList.contains("is-hidden") === true;
    return { verlauf, crewsLeer, zurueck };
  `);
  record("Panel — Wechsel auf den Verlauf zeichnet ihn, der inaktive Tab ist leer, zurück zeichnet die Crews neu",
    wechsel.verlauf && wechsel.crewsLeer && wechsel.zurueck,
    `Verlauf gezeichnet ${wechsel.verlauf} · Crews-Panel leer ${wechsel.crewsLeer} · Crews wieder da ${wechsel.zurueck}`);
  // Der Abbrechen-Knopf existiert nur während eines Laufs: er wird in `w20Lauf` gemessen (Lauf gegen den zentralen Stub).

  // Ausgangslage: ohne Anlass kein Hinweis. Ohne diese Messung wäre ein Hinweis, der
  // IMMER steht, von einem korrekt erschienenen nicht zu unterscheiden.
  const vorher = await cdp.evaluate<boolean>(`return Boolean(${PANEL}.querySelector(".vault-crews-stray"));`);
  record("Panel — kein Streuner-Hinweis ohne Anlass", vorher === false,
    vorher === false ? "kein .vault-crews-stray im Ausgangszustand" : "Hinweis stand schon vor der Testdatei");

  try {
    const angelegt = await anlegen(cdp, verirrt);
    if (angelegt !== "ok") {
      record("Panel — verirrte Crew-Datei wird benannt, ohne das Panel neu zu öffnen", false,
        `Testdatei „${verirrt}" liess sich nicht anlegen: ${angelegt}`);
      return;
    }
    const kam = await wartetAuf(cdp, `${PANEL}.querySelector(".vault-crews-stray")`);
    const text = kam
      ? await cdp.evaluate<string>(`return ${PANEL}.querySelector(".vault-crews-stray").textContent;`)
      : "";
    record("Panel — verirrte Crew-Datei wird benannt, ohne das Panel neu zu öffnen",
      kam && text.includes("1"),
      kam ? `Hinweis erschien: „${text.slice(0, 70)}…"` : "kein .vault-crews-stray nach dem Anlegen");

    const angelegt2 = await anlegen(cdp, kaputt);
    if (angelegt2 !== "ok") {
      record("Panel — ungültige Crew trägt ein Warndreieck mit Fehlertext", false,
        `Testdatei „${kaputt}" liess sich nicht anlegen: ${angelegt2}`);
      return;
    }
    const warn = await wartetAuf(cdp, `${PANEL}.querySelector(".vault-crews-team-problem")`);
    const label = warn
      ? await cdp.evaluate<string>(`return ${PANEL}.querySelector(".vault-crews-team-problem").getAttribute("aria-label");`)
      : "";
    // Form UND Farbe UND aria-label (UI-STANDARD §8): ein Dreieck ohne Text sagt nur „irgendwas".
    record("Panel — ungültige Crew trägt ein Warndreieck mit Fehlertext",
      warn && typeof label === "string" && label.length > 0,
      warn ? `aria-label: „${String(label).slice(0, 70)}…"` : "kein .vault-crews-team-problem");

    // Die Zeile muss STARTBAR bleiben — das ist Absicht, nicht Nachlässigkeit: der
    // Preflight zeigt den vollständigen Fehler, das Dreieck nimmt nur den Umweg ab.
    const startbar = await cdp.evaluate<boolean>(`
      const row = ${PANEL}.querySelector(".vault-crews-team-problem")?.closest(".vault-crews-team-row");
      return Boolean(row && row.querySelector("button.vault-crews-run"));
    `);
    record("Panel — die ungültige Crew bleibt startbar", startbar === true,
      startbar ? "Ausführen-Knopf in derselben Zeile vorhanden" : "kein Ausführen-Knopf in der Warnzeile");
  } finally {
    await cdp.evaluate(`
      for (const p of [${JSON.stringify(verirrt)}, ${JSON.stringify(kaputt)}]) {
        const f = app.vault.getAbstractFileByPath(p);
        if (f) await app.vault.delete(f, true);
      }
      return true;
    `).catch(() => undefined);
    const weg = await wartetAuf(cdp, `!${PANEL}.querySelector(".vault-crews-stray")`);
    record("Panel — der Hinweis verschwindet wieder (Gegenprobe)", weg,
      weg ? "kein .vault-crews-stray nach dem Löschen" : "Hinweis blieb stehen");
  }
}

// --- Abschnitt: Welle 8 — Beispiel-Knopf, Lauf-Transparenz, Ordner ausblenden, Manager -----

const PLUGIN = `app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}]`;
/** Die Zweitinstanz läuft mit `--lang=en-US`; der Installer wählt nach der Oberflächensprache, also kommen die englischen Beispiele (Welle 32). */
const BEISPIEL_PFADE = [
  "agents/triage-analyst.md", "agents/briefing-author.md", "teams/task-triage.md", "teams/daily-briefing.md",
  "runs/runs.base", "agents/note-tagger.md", "agents/maturity-tagger.md", "teams/note-tagger.md", "teams/maturity-tagger.md",
  "agents/inbox-sorter.md", "teams/sort-inbox.md", "agents/transcript-curator.md", "teams/classify-transcript.md",
];

/** Text des Einstellungs-Fensters (zwei Sprachen, deshalb Muster statt Literal). */
async function einstellungenText(cdp: Cdp): Promise<{ ui: Cdp | null; text: string }> {
  const ui = await einstellungenOeffnen(cdp);
  if (!ui) return { ui: null, text: "" };
  return { ui, text: (await tabText(ui)) ?? "" };
}

async function abschnittWelle8(cdp: Cdp): Promise<void> {
  try {
    await w8Beispielknopf(cdp);
    await w8Ausblenden(cdp);
    await w8Manager(cdp);
    await w8LeererCollector(cdp);
    await w11ChatClient(cdp);
    record("Welle 8 — Abschnitt lief bis zum Ende", true, "kein Abbruch");
  } catch (e) {
    if (e instanceof AbbruchAusnahme || istAbgebrochen()) throw e;   // ein Abbruch ist kein Befund und wird nicht als „rot“ verbucht
    record("Welle 8 — Abschnitt lief bis zum Ende", false, `abgebrochen: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Punkt 1: der Knopf in den Einstellungen installiert wirklich. Vorher alle Ziele merken und
 *  hinterher nur wegraeumen, was der Knopf selbst angelegt hat — vorhandene Crews bleiben. */
async function w8Beispielknopf(cdp: Cdp): Promise<void> {
  const root = await cdp.evaluate<string>(`return ${PLUGIN}.settings.crewRoot.replace(/\\/+$/, "");`);
  const vorher = await cdp.evaluate<string[]>(
    `return ${JSON.stringify(BEISPIEL_PFADE)}.filter((p) => app.vault.getAbstractFileByPath(${JSON.stringify(root + "/")} + p));`,
  );
  const neu = BEISPIEL_PFADE.filter((p) => !vorher.includes(p));
  try {
    await clearNotices(cdp);
    const { ui } = await einstellungenText(cdp);
    if (!ui) { unmeasured("Welle 8 — Knopf „Beispiel-Crews installieren“ ist da", "Tab nicht greifbar (gilt auch für die zwei Folgepunkte)"); return; }
    const geklickt = await ui.evaluate<boolean>(`
      const wurzel = document.querySelector(".modal.mod-settings .vertical-tab-content") || document.querySelector(".vertical-tab-content");
      const knopf = [...(wurzel?.querySelectorAll("button") ?? [])].find((b) => /beispiel-crews installieren|install example crews/i.test(b.textContent ?? ""));
      if (!knopf) return false;
      knopf.click();
      return true;
    `);
    record("Welle 8 — Knopf „Beispiel-Crews installieren“ ist da", geklickt, geklickt ? "gefunden und geklickt" : "kein Knopf im Tab");
    if (!geklickt) return;
    const alleDa = await wartetAuf(cdp, `${JSON.stringify(BEISPIEL_PFADE)}.every((p) => app.vault.getAbstractFileByPath(${JSON.stringify(root + "/")} + p))`, 8000);
    record("Welle 8 — der Settings-Knopf installiert die Beispiel-Crews", alleDa,
      alleDa ? `alle ${BEISPIEL_PFADE.length} Ziele vorhanden (${neu.length} neu angelegt)` : "nach 8 s fehlen Ziele");
    if (alleDa) {
      // Welle 32: der Inhalt, den der Knopf in den Vault geschrieben hat — keine Namen aus einem privaten Vault, Ordner neutral, englische Oberfläche = englische Texte.
      const inhalt = await cdp.evaluate<Array<{ pfad: string; text: string }>>(`
        const out = [];
        for (const p of ${JSON.stringify(BEISPIEL_PFADE)}) {
          const f = app.vault.getAbstractFileByPath(${JSON.stringify(root + "/")} + p);
          out.push({ pfad: p, text: f ? await app.vault.read(f) : "" });
        }
        return out;
      `);
      const privat = /\d\d_[A-Za-zÄÖÜäöü]|Chronos|Zettel|Pallas|periodic-notes|daily-notes\.json/;
      const treffer = inhalt.filter((i) => privat.test(i.text)).map((i) => i.pfad);
      const teams = inhalt.filter((i) => i.pfad.startsWith("teams/"));
      const neutralerOrdner = /^  - "(Tasks|Daily|Notes|Inbox|Transcripts)\//m;
      const ordnerOk = teams.every((i) => neutralerOrdner.test(i.text));
      const deutsch = inhalt.filter((i) => /\b(Aufgaben|Notizen|Tagesnotizen|Du bist|Schreibe)\b/.test(i.text)).map((i) => i.pfad);
      record(P_BEISPIEL_NEUTRAL, treffer.length === 0 && ordnerOk && deutsch.length === 0 && teams.length === BEISPIEL_PFADE.filter((p) => p.startsWith("teams/")).length,
        `${inhalt.length} Dateien gelesen · private Namen in: ${JSON.stringify(treffer)} · Teams mit neutralem write_scope: ${teams.filter((i) => neutralerOrdner.test(i.text)).length}/${teams.length} · deutsche Texte in: ${JSON.stringify(deutsch)}`);
      // Bild zum Ansehen: die installierte Beispiel-Crew im Editor (Absätze auf einer Zeile, neutrale Ordner).
      if (process.env.SMOKE_SHOT_DIR) {
        await cdp.evaluate(`
          const f = app.vault.getAbstractFileByPath(${JSON.stringify(root + "/teams/daily-briefing.md")});
          if (f) await app.workspace.getLeaf(true).openFile(f);
          await new Promise((r) => setTimeout(r, 800));
          return true;`).catch(() => undefined);
        writeFileSync(`${process.env.SMOKE_SHOT_DIR}/beispiel-crew-daily-briefing.png`, await capture(cdp));
        await cdp.evaluate(`app.workspace.detachLeavesOfType("markdown"); return true;`).catch(() => undefined);
      }
    } else {
      unmeasured(P_BEISPIEL_NEUTRAL, "die Beispiele wurden nicht angelegt");
    }
    const hinweis = await notices(cdp);
    const verweistAufPalette = /befehlspalette|command palette/i.test(hinweis);
    record("Welle 8 — kein Verweis mehr auf die Befehlspalette", !verweistAufPalette, hinweis ? `Notice: ${hinweis.slice(0, 80)}` : "keine Notice-Restzeichen");
  } finally {
    await cdp.evaluate(`
      for (const p of ${JSON.stringify(neu)}) {
        const f = app.vault.getAbstractFileByPath(${JSON.stringify(root + "/")} + p);
        if (f) await app.vault.delete(f);
      }
      return true;
    `).catch(() => undefined);
    await schliesseEinstellungen(cdp);
  }
}

/** Punkt 3: Crew-Ordner im Explorer ausblenden — Stylesheet steht, greift im DOM, und die
 *  Gegenprobe (Schalter aus) raeumt es wieder weg. */
async function w8Ausblenden(cdp: Cdp): Promise<void> {
  const root = await cdp.evaluate<string>(`return ${PLUGIN}.settings.crewRoot.replace(/\\/+$/, "");`);
  const vorher = await cdp.evaluate<boolean>(`return ${PLUGIN}.settings.hideCrewFolder === true;`);
  const regel = `.nav-folder-title[data-path=${JSON.stringify(root)}]`;
  const blatt = async (): Promise<number> => cdp.evaluate<number>(`
    return app.workspace.rootSplit.doc.adoptedStyleSheets
      .filter((s) => [...s.cssRules].some((r) => r.cssText.includes(${JSON.stringify(`data-path="${root}"`)}))).length;
  `);
  try {
    await cdp.evaluate(`${PLUGIN}.settings.hideCrewFolder = false; await ${PLUGIN}.saveSettings(); return true;`);
    record("Welle 8 — Ausblenden aus: kein Regelsatz für den Crew-Ordner", (await blatt()) === 0, `Stylesheets mit Regel: ${await blatt()}`);
    await cdp.evaluate(`${PLUGIN}.settings.hideCrewFolder = true; await ${PLUGIN}.saveSettings(); return true;`);
    const an = await blatt();
    record("Welle 8 — Ausblenden an: Regelsatz für den Crew-Ordner steht", an === 1, `Stylesheets mit Regel: ${an}`);
    const dom = await cdp.evaluate<string>(`
      const el = document.querySelector(${JSON.stringify(regel)});
      return el ? getComputedStyle(el).display : "kein-Explorer-Knoten";
    `);
    if (dom === "kein-Explorer-Knoten") unmeasured("Welle 8 — Crew-Ordner im Explorer tatsächlich unsichtbar", "Datei-Explorer nicht offen/Ordner nicht gerendert — Gegenstand nicht erreicht");
    else record("Welle 8 — Crew-Ordner im Explorer tatsächlich unsichtbar", dom === "none", `display: ${dom}`);
    // Pop-out (Kit `folder-hide`): das aktive Dokument ist NICHT das Hauptfenster; die Regel muss
    // trotzdem im Hauptfenster stehen und darf im Pop-out nichts hinterlassen. Danach Neuladen bei
    // aktivem Pop-out (die Bauart, an der slide-deck 0.4.0 mit NotAllowedError nicht mehr lud).
    const po = await cdp.evaluate<boolean>(`
      const leaf = app.workspace.openPopoutLeaf();
      await new Promise((r) => setTimeout(r, 1200));
      leaf.view.containerEl.ownerDocument.defaultView.focus();
      await new Promise((r) => setTimeout(r, 500));
      window.__vcSmokePopout = leaf;
      return leaf.view.containerEl.ownerDocument !== app.workspace.rootSplit.doc;`);
    try {
      if (!po) {
        unmeasured("Welle 18 — Pop-out aktiv: Regel im Hauptfenster, nicht im Pop-out", "Pop-out-Fenster ließ sich nicht öffnen");
      } else {
        const popBlätter = `return window.__vcSmokePopout.view.containerEl.ownerDocument.adoptedStyleSheets.length;`;
        const vorherPop = await cdp.evaluate<number>(popBlätter);
        await cdp.evaluate(`${PLUGIN}.settings.hideCrewFolder = false; await ${PLUGIN}.saveSettings(); ${PLUGIN}.settings.hideCrewFolder = true; await ${PLUGIN}.saveSettings(); return true;`);
        const imHaupt = await blatt();
        const nachherPop = await cdp.evaluate<number>(popBlätter);
        record("Welle 18 — Pop-out aktiv: Regel im Hauptfenster, nicht im Pop-out", imHaupt === 1 && nachherPop === vorherPop,
          `Hauptfenster-Blätter mit Regel ${imHaupt}, Blätter im Pop-out ${vorherPop} → ${nachherPop}`);
        const geladen = await cdp.evaluate<string>(`
          try {
            await app.plugins.disablePlugin(${JSON.stringify(PLUGIN_ID)});
            await app.plugins.enablePlugin(${JSON.stringify(PLUGIN_ID)});
            await new Promise((r) => setTimeout(r, 1500));
            return app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}] ? "ok" : "Plugin nach enablePlugin nicht geladen";
          } catch (e) { return String(e); }`);
        const nachLaden = await pollUntil<boolean>(cdp, `
          const p = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
          if (!p) return null;
          const n = app.workspace.rootSplit.doc.adoptedStyleSheets
            .filter((s) => [...s.cssRules].some((r) => r.cssText.includes(${JSON.stringify(`data-path="${root}"`)}))).length;
          return n === 1 ? true : null;`, 6000, 300);
        record("Welle 18 — Laden bei aktivem Pop-out: Regel steht im Hauptfenster", geladen === "ok" && nachLaden !== null,
          geladen !== "ok" ? geladen : nachLaden !== null ? "Regel im Hauptfenster" : "Regel nach dem Laden nicht da");
      }
    } finally {
      await cdp.evaluate(`try { window.__vcSmokePopout?.detach(); } catch {} delete window.__vcSmokePopout; return true;`).catch(() => undefined);
    }
    await cdp.evaluate(`${PLUGIN}.settings.hideCrewFolder = false; await ${PLUGIN}.saveSettings(); return true;`);
    record("Welle 8 — Ausblenden wieder aus: Regelsatz weg (Gegenprobe)", (await blatt()) === 0, `Stylesheets mit Regel: ${await blatt()}`);
  } finally {
    await cdp.evaluate(`${PLUGIN}.settings.hideCrewFolder = ${vorher}; await ${PLUGIN}.saveSettings(); return true;`).catch(() => undefined);
  }
}

/** Punkt 5: mit einem (Fake-)Manager zeigen die Einstellungen den Manager-Baustein, und der Lauf
 *  bekommt dessen Endpunkt samt Modell; ohne ihn kehrt die lokale Liste zurueck. */
async function w8Manager(cdp: Cdp): Promise<void> {
  // Der zentrale Fake-Manager (tools/obsidian-cdp/fake-manager.ts): sichert den vorgefundenen Slot und stellt ihn am
  // Ende wieder her; `bestehend: "abbrechen"` lässt einen echten Manager unberührt (vorher eine eigene Prüfung).
  const r = await installFakeManager(cdp, {
    endpunkte: [{ id: "fake", label: "Fake-Gateway", url: "http://127.0.0.1:59999/v1", models: ["fake-modell"], apiKey: "sk-smoke" }],
    bestehend: "abbrechen",
  });
  if (!r.installiert) {
    alleUebersprungen([
      "Welle 8 — Lauf bekommt den Manager-Endpunkt samt Schlüssel und Modell",
      "Welle 8 — Einstellungen zeigen bei Manager den Manager-Baustein",
      "Welle 8 — ohne Manager gilt wieder die lokale Liste (Gegenprobe)",
      "Welle 8 — ohne Manager kein Manager-Baustein in den Einstellungen",
    ], r.grund ?? "ein echter llm-endpoint-manager ist geladen — nicht überschrieben");
    return;
  }
  try {
    const aufgeloest = await cdp.evaluate<string>(`return JSON.stringify(await ${PLUGIN}.effectiveEndpoints());`);
    const erwartet = JSON.stringify([{ url: "http://127.0.0.1:59999/v1", apiKey: "sk-smoke", model: "fake-modell" }]);
    record("Welle 8 — Lauf bekommt den Manager-Endpunkt samt Schlüssel und Modell", aufgeloest === erwartet, aufgeloest.replace(/sk-smoke/, "sk-…"));

    const mit = await einstellungenText(cdp);
    const zeigtBaustein = /kommen vom LLM Endpoint Manager|come from the LLM Endpoint Manager/i.test(mit.text);
    record("Welle 8 — Einstellungen zeigen bei Manager den Manager-Baustein", zeigtBaustein, zeigtBaustein ? "Hinweis „Endpunkte kommen vom …“ sichtbar" : "Hinweis fehlt");
    await schliesseEinstellungen(cdp);

    await entferneFakeManager(cdp);
    const lokal = await cdp.evaluate<string>(`return JSON.stringify(await ${PLUGIN}.effectiveEndpoints()) === JSON.stringify(${PLUGIN}.settings.endpoints) ? "gleich" : "abweichend";`);
    record("Welle 8 — ohne Manager gilt wieder die lokale Liste (Gegenprobe)", lokal === "gleich", lokal);
    const ohne = await einstellungenText(cdp);
    const baustein = /kommen vom LLM Endpoint Manager|come from the LLM Endpoint Manager/i.test(ohne.text);
    record("Welle 8 — ohne Manager kein Manager-Baustein in den Einstellungen", !baustein, baustein ? "Hinweis steht noch" : "Hinweis weg, lokale Liste da");
  } finally {
    // Abbau auch auf dem Abbruchpfad: der gesicherte Slot kommt zurück, ein eigener Fake wird nie stehen gelassen.
    await entferneFakeManager(cdp).catch(() => undefined);
    await schliesseEinstellungen(cdp);
  }
}

/** Punkte 2 + 2d: ein Lauf, dessen Collector nichts findet, sagt das — in Notice, Protokoll und
 *  Panel — und ruft das Modell nicht auf. Der Fake-Server zaehlt jeden Chat-Aufruf. */
async function w8LeererCollector(cdp: Cdp): Promise<void> {
  const root = await cdp.evaluate<string>(`return ${PLUGIN}.settings.crewRoot.replace(/\\/+$/, "");`);
  const id = "zz-smoke-leer";
  const ordner = "zz-smoke-leerer-ordner";
  // Zentraler Stub (strenge Pfade, LM-Studio-404): `GET /v1/models` kennt ein Modell, jeder Chat-Aufruf steht im Zähler.
  const stub = await startLlmStub({ models: ["fake-modell"] });
  const port = stub.port;
  const chatCalls = (): number => stub.zaehler().chat;
  const posts = (): string[] => stub.anfragen().filter((x) => x.methode === "POST").map((x) => x.url);
  const team = ["---", "crew-kind: team", "name: ZZ Smoke leer", "version: 1", "description: Smoke", "trigger: manual",
    "limits:", "  max_writes: 1", "write_scope:", `  - "${ordner}/**/*.md"`, "tasks:",
    "  - id: collect", "    kind: collector", "    collector: vault.list", "    params:", `      folder: ${ordner}`,
    "  - id: analyse", "    kind: llm", "    agent: zz-smoke-agent", "    inputs: [collect]", "    instruction: Tue nichts.",
    "    output_schema: triage-v1", "    on_error: abort",
    "  - id: apply", "    kind: actions", "    inputs: [analyse]", "    allowed_actions: [frontmatter.patch]", "    allowed_keys: [priority]",
    "---", "Smoke", ""].join("\n");
  const agent = ["---", "crew-kind: agent", "name: ZZ Smoke", "---", "Du bist ein Test.", ""].join("\n");
  const teamPfad = `${root}/teams/${id}.md`;
  const agentPfad = `${root}/agents/zz-smoke-agent.md`;
  let runDir = "";
  try {
    await cdp.evaluate(`
      for (const d of [${JSON.stringify(root)}, ${JSON.stringify(root + "/teams")}, ${JSON.stringify(root + "/agents")}]) {
        if (!app.vault.getAbstractFileByPath(d)) await app.vault.createFolder(d);
      }
      await app.vault.create(${JSON.stringify(teamPfad)}, ${JSON.stringify(team)});
      await app.vault.create(${JSON.stringify(agentPfad)}, ${JSON.stringify(agent)});
      ${PLUGIN}.settings.endpoints = [{ url: "http://127.0.0.1:${port}/v1", model: "fake-modell" }];
      await ${PLUGIN}.refreshTeams?.();
      return true;
    `);
    // Der Orchestrator liest Team und Persona aus dem metadataCache, der nach dem Anlegen mit Verzug nachzieht: ein Lauf
    // direkt danach verweigert mit „Datei enthält einen Fehler“ (gemessen: Welle 8 war in jedem zweiten Lauf rot).
    await wartetAuf(cdp, `app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(${JSON.stringify(teamPfad)}))?.frontmatter && app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(${JSON.stringify(agentPfad)}))?.frontmatter`, 8000);
    await clearNotices(cdp);
    await cdp.evaluate(`${PLUGIN}.runCrew(${JSON.stringify(id)}); return true;`);
    const fertig = await wartetAuf(cdp, `${PLUGIN}.lastRuns[${JSON.stringify(id)}]`, 15000);
    record("Welle 8 — Lauf mit leerem Collector endet", fertig, fertig ? "lastRuns gesetzt" : "nach 15 s kein Ergebnis");
    if (!fertig) return;
    const info = await cdp.evaluate<{ runId: string; status: string; emptyCollector: string | null; writes: number }>(
      `return ${PLUGIN}.lastRuns[${JSON.stringify(id)}];`);
    runDir = `${root}/runs/${info.runId}`;
    record("Welle 8 — der leere Collector ist als Ursache im Ergebnis", info.emptyCollector === ordner && info.writes === 0,
      `emptyCollector=${info.emptyCollector}, writes=${info.writes}, status=${info.status}`);
    record("Welle 8 — kein Modellaufruf auf leerem Kontext", chatCalls() === 0, `Chat-Aufrufe am Fake-Server: ${chatCalls()} (POSTs insgesamt: ${posts().join(", ") || "keine"})`);

    const hinweis = await notices(cdp);
    const nennt = new RegExp(`${ordner}`).test(hinweis) && /0 passende Notizen|0 matching notes/.test(hinweis);
    record("Welle 8 — Notice nennt „0 Notizen“ und die Quelle statt „0 Dateien“", nennt, hinweis.slice(0, 140));
    const link = await cdp.evaluate<boolean>(`return Boolean(document.querySelector(".notice a.vault-crews-notice-link"));`);
    record("Welle 8 — Notice trägt den Link zum Protokoll", link, link ? "a.vault-crews-notice-link vorhanden" : "kein Link");
    const dir = process.env.SMOKE_SHOT_DIR;
    // Die Notice gleitet ein — eine Aufnahme im ersten Moment zeigt sie halb ausserhalb des Fensters.
    await new Promise((r) => setTimeout(r, 900));
    if (dir && link) writeFileSync(`${dir}/lauf-notice.png`, await capture(cdp));

    const geoeffnet = await cdp.evaluate<string>(`
      document.querySelector(".notice a.vault-crews-notice-link")?.click();
      await new Promise((r) => setTimeout(r, 900));
      return app.workspace.getActiveFile()?.path ?? "";
    `);
    record("Welle 8 — Klick auf den Link öffnet run.md dieses Laufs", geoeffnet === `${runDir}/run.md`, geoeffnet || "keine aktive Datei");
    const runMd = await cdp.evaluate<string>(`return await app.vault.adapter.read(${JSON.stringify(`${runDir}/run.md`)});`);
    record("Welle 8 — run.md nennt Quelle und übersprungenen Task", /Collector found 0 matching notes in `zz-smoke-leerer-ordner`/.test(runMd) && /Skipped: Collector found 0/.test(runMd),
      runMd.split("\n").filter((z) => /Collector found|Skipped/.test(z)).join(" / ").slice(0, 160));

    await cdp.evaluate(`await ${PLUGIN}.activatePanel(); await new Promise((r) => setTimeout(r, 900)); return true;`);
    const panelText = await cdp.evaluate<string>(`return (${PANEL})?.innerText ?? "";`);
    const panelNennt = /0 passende Notizen in zz-smoke-leerer-ordner|0 matching notes in zz-smoke-leerer-ordner/.test(panelText);
    record("Welle 8 — Ergebnis-Karte nennt die leere Quelle", panelNennt, panelNennt ? "Nächste Handlung nennt die Quelle" : panelText.slice(0, 120).replace(/\n/g, " "));
    if (dir && panelNennt) writeFileSync(`${dir}/lauf-panel.png`, await capture(cdp));
    const zeile = await cdp.evaluate<string>(`
      const zurueck = [...((${PANEL})?.querySelectorAll("button") ?? [])].find((b) => /zurück zur übersicht|back to overview/i.test(b.textContent ?? ""));
      zurueck?.click();
      await new Promise((r) => setTimeout(r, 700));
      return (${PANEL})?.innerText ?? "";
    `);
    const zeileNennt = /0 passende Notizen in zz-smoke-leerer-ordner|0 matching notes in zz-smoke-leerer-ordner/.test(zeile);
    record("Welle 8 — Crew-Zeile im Panel nennt die leere Quelle", zeileNennt, zeileNennt ? "Statuszeile enthält die Quelle" : zeile.slice(0, 160).replace(/\n/g, " "));
    if (dir && zeileNennt) writeFileSync(`${dir}/lauf-zeile.png`, await capture(cdp));
  } finally {
    await stub.stop();
    await cdp.evaluate(`
      for (const p of [${JSON.stringify(teamPfad)}, ${JSON.stringify(agentPfad)}, ${JSON.stringify(runDir)}]) {
        if (!p) continue;
        const f = app.vault.getAbstractFileByPath(p);
        if (f) await app.vault.delete(f, true);
      }
      delete ${PLUGIN}.lastRuns[${JSON.stringify(id)}];
      return true;
    `).catch(() => undefined);
  }
}

/** Welle 11 — der Chat-Client (Kit `createChatClient`) im echten Obsidian, nicht gegen Mocks.
 *  Vier Punkte: (1) ein echtes Modell streamt, (2) ein Server, der den XHR wegen fehlender CORS-Kopfzeilen
 *  abweist, wird über den Fallback ohne Stream bedient, (3) der harte Gesamt-Timer meldet `timeout`,
 *  (4) der Stall-Detektor nach dem ersten Chunk meldet `stalled`. Punkt 1 braucht ein erreichbares Modell
 *  (LM Studio); fehlt es, ist der Punkt „nichts gemessen“, nie grün. Die Punkte 2–4 laufen gegen einen
 *  lokalen Fake-Server und brauchen kein Modell. Vorher UND nachher gefahren: der Umbau darf keinen
 *  der vier verändern (Baseline-Regel). */
/** Das einzige Modell, das der Punkt „echtes Modell“ anfragt (Modell-Runde Welle 22; per `--modell` ueberschreibbar). */
const MODELL_W11 = args.value("modell") ?? "google/gemma-4-e4b";

async function w11ChatClient(cdp: Cdp): Promise<void> {
  const saved = await cdp.evaluate<{ endpoints: unknown; call: number; stall: number }>(
    `return { endpoints: JSON.parse(JSON.stringify(${PLUGIN}.settings.endpoints)), call: ${PLUGIN}.settings.callTimeoutS, stall: ${PLUGIN}.settings.stallTimeoutS };`);
  try {
    // (1) echtes Modell — nicht awaiten (Cdp.send bricht nach 30 s ab, ein JIT-Laden dauert länger)
    // `--ohne-modell`: kein POST an :1234 (Wellen-Regel „kein Lauf lädt oder rechnet ein Modell“) → nichts gemessen.
    if (OHNE_MODELL) unmeasured(P_STREAM, "--ohne-modell (LM-Regel der Welle 20)");
    else await cdp.evaluate(`
      window.__vcW11 = { done: false };
      (async () => {
        try {
          // Das Modell ist ausdruecklich gesetzt, nie „das erste nicht-Embedding-Modell“: /v1/models listet auch NICHT geladene
          // Modelle, und eine Anfrage mit anderer ID laedt in LM Studio ein weiteres (JIT, Welle 22: ein Lauf hat so ein Modell geladen).
          ${PLUGIN}.settings.endpoints = [{ url: "http://localhost:1234", model: ${JSON.stringify(MODELL_W11)} }];   // echtes LM Studio, nicht der Fake der Vorpunkte
          const c = ${PLUGIN}.buildLlmClient();
          const ids = await c.listModels();
          const model = ids.includes(${JSON.stringify(MODELL_W11)}) ? ${JSON.stringify(MODELL_W11)} : null;
          if (!model) { window.__vcW11 = { done: true, skip: "Modell ${MODELL_W11} nicht am Endpunkt gelistet (" + ids.length + " Modelle)" }; return; }
          let calls = 0, text = "";
          const r = await c.stream([{ role: "user", content: "Zähle auf Deutsch von eins bis zehn, durch Kommas getrennt." }],
            { model, sentModel: model, params: { temperature: 0, max_tokens: 200 }, thinkingLevel: "off" },
            (t, isThink) => { if (!isThink) { calls++; text += t; } }, new AbortController().signal);
          window.__vcW11 = { done: true, model, calls, text, content: r.content, finish: r.finishReason };
        } catch (e) { window.__vcW11 = { done: true, skip: "Endpunkt nicht erreichbar: " + String(e?.message ?? e).slice(0, 120) }; }
      })();
      return true;
    `);
    const got = OHNE_MODELL ? null : await pollUntil<{ done: boolean; skip?: string; model?: string; calls?: number; text?: string; content?: string; finish?: string }>(
      cdp, `return window.__vcW11?.done ? window.__vcW11 : null;`, 240_000, 1_000).catch(() => null);
    if (OHNE_MODELL) { /* oben bereits als nichts gemessen geführt */ }
    else if (!got || got.skip) {
      unmeasured(P_STREAM, got?.skip ?? "keine Antwort in 240 s");
    } else {
      record(P_STREAM,
        (got.calls ?? 0) > 1 && (got.content ?? "").length > 0 && got.content === got.text && got.finish !== "aborted",
        `Modell ${String(got.model)} · ${String(got.calls)} Token-Aufrufe · finish=${String(got.finish)} · „${(got.content ?? "").slice(0, 50)}"`);
    }

    // (2)–(4) zentraler Stub. „Fallback“ ist ein Server OHNE CORS (`cors: false`: der Preflight bekommt 404, der XHR des
    // Renderers scheitert, `requestUrl` nicht); „schweigen“ und „stall“ sind Server mit CORS, die Antwort kommt aus dem Rückruf.
    const stub = await startLlmStub({ models: ["fake-modell"], cors: false, standard: "Fallback-Antwort" });
    const port = stub.port;
    const seen = (): { url: string; stream?: unknown }[] => stub.anfragen().filter((x) => x.route === "chat")
      .map((x) => ({ url: x.url, stream: (x.json as { stream?: unknown } | null)?.stream }));
    const versuch = (): Promise<{ ok: boolean; kind?: string; content?: string; finish?: string; ms: number; firstMs?: number; err?: string }> => cdp.evaluate(`
      ${PLUGIN}.settings.endpoints = [{ url: "http://127.0.0.1:${port}/v1", model: "fake-modell" }];
      ${PLUGIN}.settings.callTimeoutS = 3; ${PLUGIN}.settings.stallTimeoutS = 2;
      const c = ${PLUGIN}.buildLlmClient();
      const t0 = Date.now();
      let firstMs;
      try {
        const r = await c.stream([{ role: "user", content: "hi" }], { model: "fake-modell", sentModel: "fake-modell", params: { temperature: 0, max_tokens: 20 }, thinkingLevel: "off" }, () => { firstMs ??= Date.now() - t0; }, new AbortController().signal);
        return { ok: true, content: r.content, finish: r.finishReason, ms: Date.now() - t0, firstMs };
      } catch (e) { return { ok: false, kind: e?.kind, err: String(e?.message ?? e).slice(0, 120), ms: Date.now() - t0, firstMs }; }
    `);
    try {
      stub.konfiguriere({ cors: false }); stub.setzeAntwort(undefined);
      const f = await versuch();
      record(P_FALLBACK, f.ok && f.content === "Fallback-Antwort" && seen().length >= 1 && seen()[0]!.stream === false,
        f.ok ? `Antwort „${String(f.content)}" · Fake-Server sah stream=${String(seen()[0]?.stream)}` : `Fehler: ${String(f.err)}`);
      stub.konfiguriere({ cors: true }); stub.setzeAntwort(() => ({ stille: true }));
      const t = await versuch();
      record(P_TIMEOUT, !t.ok && t.kind === "timeout" && t.ms >= 2500 && t.ms < 8000, `kind=${String(t.kind)} nach ${t.ms} ms (Soll 3000)`);
      stub.setzeAntwort(() => ({ stuecke: ["Anfang"], haengtNach: 1 }));
      const st = await versuch();
      record(P_STALL, !st.ok && st.kind === "stalled" && st.ms >= 1500 && st.ms < 8000, `kind=${String(st.kind)} nach ${st.ms} ms, erster Chunk nach ${String(st.firstMs)} ms (Soll: Stall 2000 ms nach dem Chunk)`);
    } finally {
      await stub.stop();
    }
  } finally {
    await cdp.evaluate(`
      ${PLUGIN}.settings.endpoints = ${JSON.stringify(saved.endpoints)};
      ${PLUGIN}.settings.callTimeoutS = ${saved.call}; ${PLUGIN}.settings.stallTimeoutS = ${saved.stall};
      delete window.__vcW11; return true;
    `).catch(() => undefined);
  }
}

/** Welle 14 — was ein Lauf mit dem Modell schickt (Modus structured), gemessen AM DRAHT.
 *  Die Kette ist die echte — Lauf → Orchestrator → RequestPort (Familie aus dem Namen, Backend-Probe) →
 *  `buildCrewParams` → Kit-Client → XHR —; nur der Endpunkt ist ein Fake-Server, der jeden gesendeten
 *  Body festhält. `lastRequest()` der Sitzung zeigt, was das Plugin zu senden GLAUBT, nicht was ankam. */
async function w14Body(cdp: Cdp): Promise<void> {
  const root = await cdp.evaluate<string>(`return ${PLUGIN}.settings.crewRoot.replace(/\\/+$/, "");`);
  const modell = "qwen/qwen3.8-27b";
  const id = "zz-w14";
  const ordner = "zz-w14-ordner";
  // Zentraler Stub mit CORS (Default an): der Stream-Weg (XHR) läuft im Renderer und braucht Preflight und Kopfzeilen —
  // ohne sie weicht der Client auf den Fallback ohne Stream (`stream:false`) aus, und der Punkt misst den Ausweichweg.
  const stub = await startLlmStub({ models: [modell], standard: '{"items":[]}' });
  const port = stub.port;
  /** Die Bodies aller Chat-Anfragen am Draht, in der Reihenfolge ihres Eintreffens. */
  const bodies = (): Array<Record<string, unknown>> => stub.anfragen().filter((x) => x.route === "chat")
    .map((x) => (x.json as Record<string, unknown> | null) ?? { _unparseable: x.body });
  const team = ["---", "crew-kind: team", "name: ZZ W14", "version: 1", "description: Smoke", "trigger: manual",
    "limits:", "  max_writes: 1", "write_scope:", `  - "${ordner}/**/*.md"`, "tasks:",
    "  - id: collect", "    kind: collector", "    collector: vault.list", "    params:", `      folder: ${ordner}`,
    "  - id: analyse", "    kind: llm", "    agent: zz-w14-agent", "    inputs: [collect]", "    instruction: Tue nichts.",
    "    output_schema: triage-v1", "    on_error: skip",
    "  - id: apply", "    kind: actions", "    inputs: [analyse]", "    allowed_actions: [frontmatter.patch]", "    allowed_keys: [priority]",
    "---", "Smoke", ""].join("\n");
  const agentMd = (extra: string[]): string => ["---", "crew-kind: agent", "name: ZZ W14", ...extra, "---", "Du bist ein Test.", ""].join("\n");
  const teamPfad = `${root}/teams/${id}.md`;
  const agentPfad = `${root}/agents/zz-w14-agent.md`;
  const notePfad = `${ordner}/a.md`;
  let runDir = "";
  /** Ein Lauf mit gegebener Persona und (optional) Überschreibung des Plugins; liefert den ERSTEN Body dieses Laufs. */
  const fahre = async (agentZeilen: string[], ueberschreibung: number | null): Promise<Record<string, unknown> | undefined> => {
    const vorher = bodies().length;
    await cdp.evaluate(`await app.vault.adapter.write(${JSON.stringify(agentPfad)}, ${JSON.stringify(agentMd(agentZeilen))}); return true;`);
    // Der Orchestrator liest die Persona aus dem metadataCache, und der zieht nach einem Schreiben mit Verzug nach:
    // ein Lauf direkt nach dem Schreiben rechnete sonst mit der VORIGEN Persona (gemessen: N2-3/N2-4 lasen jeweils die
    // Werte des Vorlaufs). Also erst starten, wenn der Cache die neue Persona trägt — Schlüssel für Schlüssel.
    const erwartet = Object.fromEntries(agentZeilen.map((z) => z.split(": ") as [string, string]));
    const gezogen = await pollUntil<boolean>(cdp, `
      const f = app.vault.getAbstractFileByPath(${JSON.stringify(agentPfad)});
      const fm = (f && app.metadataCache.getFileCache(f)?.frontmatter) ?? null;
      if (!fm) return null;
      const erw = ${JSON.stringify(erwartet)};
      for (const k of ["temperature", "max_tokens", "thinking"]) {
        if (k in erw ? String(fm[k]) !== erw[k] : fm[k] !== undefined) return null;
      }
      return true;`, 10_000, 200).catch(() => null);
    if (!gezogen) console.log("    (metadataCache trägt die neue Persona nach 10 s nicht — der Punkt misst vermutlich die vorige)");
    await cdp.evaluate(`
      ${PLUGIN}.settings.request = ${JSON.stringify(ueberschreibung === null
        ? { overrides: {}, thinking: {}, lastOnLevel: {}, levelPickerInChat: false }
        : { overrides: { structured: { "qwen3.8": { temperature: ueberschreibung } } }, thinking: {}, lastOnLevel: {}, levelPickerInChat: false })};
      delete ${PLUGIN}.lastRuns[${JSON.stringify(id)}];
      ${PLUGIN}.runCrew(${JSON.stringify(id)});
      return true;`);
    // Fertig heißt: Ergebnis gesetzt UND der Ein-Lauf-Mutex wieder frei — sonst weist der nächste `runCrew` ab
    // („Ein Lauf ist aktiv"), und der Punkt läse den Body des Vorlaufs.
    const fertig = await wartetAuf(cdp, `${PLUGIN}.lastRuns[${JSON.stringify(id)}] && ${PLUGIN}.queue.isBusy() === false`, 20000);
    if (fertig) {
      const info = await cdp.evaluate<{ runId: string }>(`return ${PLUGIN}.lastRuns[${JSON.stringify(id)}];`);
      runDir = `${root}/runs/${info.runId}`;
    }
    console.log(`    (Lauf: ${fertig ? "fertig" : "KEIN Ergebnis"}, ${bodies().length - vorher} Body/Bodies am Fake-Server)`);
    return bodies().length > vorher ? bodies()[vorher] : undefined;
  };
  const saved = await cdp.evaluate<{ endpoints: unknown; request: unknown }>(
    `return { endpoints: JSON.parse(JSON.stringify(${PLUGIN}.settings.endpoints)), request: JSON.parse(JSON.stringify(${PLUGIN}.settings.request)) };`);
  try {
    await cdp.evaluate(`
      for (const d of [${JSON.stringify(root)}, ${JSON.stringify(root + "/teams")}, ${JSON.stringify(root + "/agents")}, ${JSON.stringify(ordner)}]) {
        if (!app.vault.getAbstractFileByPath(d)) await app.vault.createFolder(d);
      }
      await app.vault.create(${JSON.stringify(teamPfad)}, ${JSON.stringify(team)});
      await app.vault.create(${JSON.stringify(agentPfad)}, ${JSON.stringify(agentMd([]))});
      await app.vault.create(${JSON.stringify(notePfad)}, "---\\npriority: mittel\\n---\\nInhalt\\n");
      ${PLUGIN}.settings.endpoints = [{ url: "http://127.0.0.1:${port}/v1", model: ${JSON.stringify(modell)} }];
      await ${PLUGIN}.refreshTeams?.();
      return true;`);
    // --- N2-1: ohne Persona-Werte und ohne Überschreibung: Profilwerte am Draht ------------------
    const b1 = await fahre([], null);
    record("N2-1 Body am Draht trägt Profilwerte (qwen3.8, Modus structured)",
      b1 !== undefined && b1.model === modell && b1.stream === true && b1.temperature === 0.1 && b1.top_p === 0.8
        && b1.reasoning_effort === "none" && b1.max_tokens === 2048 && !("top_k" in b1),
      b1 ? `model ${String(b1.model)}, stream ${String(b1.stream)}, temperature ${String(b1.temperature)}, top_p ${String(b1.top_p)}, reasoning_effort ${String(b1.reasoning_effort)}, max_tokens ${String(b1.max_tokens)}, top_k ${"top_k" in b1 ? "DA" : "weg"}` : "kein Request angekommen");
    // --- N2-2: die Überschreibung des Plugins kommt an (Gegenprobe zu N2-1) ----------------------
    const b2 = await fahre([], 0.3);
    record("N2-2 Überschreibung des Plugins ändert den Body (Gegenprobe zu N2-1)", b2 !== undefined && b2.temperature === 0.3,
      b2 ? `temperature ${String(b2.temperature)} (Plugin-Überschreibung 0.3, Profil 0.1)` : "kein Request angekommen");
    // --- N2-3: die Persona steht darüber — Temperatur UND Budget ---------------------------------
    const b3 = await fahre(["temperature: 0.4", "max_tokens: 1500"], 0.3);
    record("N2-3 Persona schlägt Überschreibung und Profil (Temperatur 0.4 statt 0.3, Budget 1500)", b3 !== undefined && b3.temperature === 0.4 && b3.max_tokens === 1500,
      b3 ? `temperature ${String(b3.temperature)}, max_tokens ${String(b3.max_tokens)}` : "kein Request angekommen");
    // --- N2-4: thinking: on → fest medium; Budget auf die Reserve der Familie --------------------
    const b4 = await fahre(["thinking: on"], null);
    record("N2-4 thinking: on in der Persona sendet die Stufe medium und hebt das Budget (Reserve der Familie)",
      b4 !== undefined && b4.reasoning_effort === "medium" && typeof b4.max_tokens === "number" && b4.max_tokens >= 2048 && b4.top_p === 0.95,
      b4 ? `reasoning_effort ${String(b4.reasoning_effort)}, max_tokens ${String(b4.max_tokens)}, top_p ${String(b4.top_p)}` : "kein Request angekommen");
    const letzte = await cdp.evaluate<Record<string, unknown> | null>(`
      const l = ${PLUGIN}.requestSession.lastRequest();
      return l ? l.params : null;`);
    record("N2-5 Die Sitzung zeigt, was wirklich gesendet wurde (letzte Anfrage = Body des vierten Laufs)",
      letzte !== null && b4 !== undefined && ["temperature", "top_p", "reasoning_effort", "max_tokens"].every((k) => letzte[k] === b4[k]),
      letzte ? `Sitzung: temperature ${String(letzte.temperature)}, reasoning_effort ${String(letzte.reasoning_effort)}` : "keine Aufzeichnung");
  } finally {
    await stub.stop();
    await cdp.evaluate(`
      ${PLUGIN}.settings.endpoints = ${JSON.stringify(saved.endpoints)};
      ${PLUGIN}.settings.request = ${JSON.stringify(saved.request)};
      for (const p of [${JSON.stringify(teamPfad)}, ${JSON.stringify(agentPfad)}, ${JSON.stringify(notePfad)}, ${JSON.stringify(ordner)}, ${JSON.stringify(runDir)}]) {
        if (!p) continue;
        const f = app.vault.getAbstractFileByPath(p);
        if (f) await app.vault.delete(f, true);
      }
      delete ${PLUGIN}.lastRuns[${JSON.stringify(id)}];
      return true;`).catch(() => undefined);
  }
}

/** N1: der Abschnitt „Request" in den Einstellungen — Öffnen des Tabs NACH N2 (also auch der Beleg, dass der Tab die
 *  Sitzung neu liest: „Letzte Anfrage" steht da), dann zwei Bearbeitungen hintereinander (Überschreiben, Zurücksetzen):
 *  der Abschnitt darf dazwischen nicht zuklappen. Zwei Sprachen, deshalb Muster und `data-field` statt Literale. */
async function w14Abschnitt(cdp: Cdp): Promise<void> {
  const ui = await einstellungenOeffnen(cdp);
  if (!ui) { unmeasured(N1_PUNKT, "kein Einstellungen-Fenster am Port (gilt auch für N1-2 bis N1-4)"); return; }
  const kopf = `
    const wurzel = document.querySelector(".modal.mod-settings") ?? document.body;
    const kopf = [...wurzel.querySelectorAll(".okit-collapsible-header")].find((h) => /^(Request|Anfrage)$/.test(h.textContent.trim()));
    const koerper = kopf ? kopf.nextElementSibling : null;`;
  try {
    const offen = await ui.evaluate<{ gefunden: boolean; offen: boolean }>(`
      ${kopf}
      if (!kopf) return { gefunden: false, offen: false };
      if (koerper.classList.contains("is-collapsed")) kopf.click();
      await new Promise((r) => setTimeout(r, 400));
      return { gefunden: true, offen: !koerper.classList.contains("is-collapsed") };`);
    if (!offen.gefunden) { record(N1_PUNKT, false, "Kopf „Request/Anfrage“ fehlt in den Einstellungen"); return; }
    const inhalt = await ui.evaluate<{ felder: string[]; letzte: string | null; hinweis: boolean }>(`
      ${kopf}
      return {
        felder: [...koerper.querySelectorAll("input[data-field]")].map((i) => i.dataset.field),
        letzte: koerper.querySelector("pre.okit-request-last")?.textContent ?? null,
        hinweis: /temperature|max_tokens|thinking/.test(koerper.parentElement?.textContent ?? ""),
      };`);
    const fehlt = ["temperature", "top_p", "max_tokens"].filter((f) => !inhalt.felder.includes(f));
    record(N1_PUNKT, offen.offen && fehlt.length === 0,
      fehlt.length === 0 ? `${inhalt.felder.length} Felder (${inhalt.felder.join(", ")})` : `fehlt: ${fehlt.join(", ")}`);
    record("N1-2 „Letzte Anfrage“ trägt die Anfrage aus N2 (Tab liest die Sitzung beim Öffnen neu)",
      inhalt.letzte !== null && inhalt.letzte.includes('"temperature"') && inhalt.letzte.includes('"max_tokens"'),
      inhalt.letzte !== null ? inhalt.letzte.replace(/\s+/g, " ").slice(0, 90) : "keine Aufzeichnung im Abschnitt");
    record("N1-3 Der Persona-Hinweis steht im Abschnitt", inhalt.hinweis, inhalt.hinweis ? "Hinweistext nennt temperature/max_tokens/thinking" : "kein Hinweis");

    const setzen = await ui.evaluate<boolean>(`
      ${kopf}
      const inp = koerper.querySelector('input[data-field="temperature"]');
      if (!inp) return false;
      inp.focus(); inp.value = "0.3"; inp.dispatchEvent(new Event("blur"));
      return true;`);
    const nachSetzen = setzen ? await pollUntil<{ offen: boolean }>(ui, `
      ${kopf}
      const inp = koerper?.querySelector('input[data-field="temperature"]');
      if (!inp || !inp.classList.contains("okit-request-own")) return null;
      return { offen: !koerper.classList.contains("is-collapsed") };`, 8_000, 300).catch(() => null) : null;
    const zurueck = nachSetzen ? await ui.evaluate<boolean>(`
      ${kopf}
      const zeile = koerper.querySelector('input[data-field="temperature"]').closest(".setting-item");
      const knopf = [...zeile.querySelectorAll("[aria-label]")].find((k) => /^(Reset|Zurücksetzen)$/.test(k.getAttribute("aria-label")));
      if (!knopf) return false;
      knopf.click();
      return true;`) : false;
    const nachReset = zurueck ? await pollUntil<{ offen: boolean; leer: boolean }>(ui, `
      ${kopf}
      const inp = koerper?.querySelector('input[data-field="temperature"]');
      if (!inp || inp.classList.contains("okit-request-own")) return null;
      return { offen: !koerper.classList.contains("is-collapsed"), leer: inp.value === "" };`, 8_000, 300).catch(() => null) : null;
    const gespeichert = await cdp.evaluate<string>(`return JSON.stringify(${PLUGIN}.settings.request.overrides);`);
    record("N1-4 Überschreiben und Zurücksetzen nacheinander: Abschnitt bleibt offen, Wert wird gespeichert und wieder gelöscht",
      Boolean(nachSetzen?.offen) && Boolean(nachReset?.offen) && Boolean(nachReset?.leer) && gespeichert === "{}",
      !setzen ? "Temperatur-Feld nicht gefunden"
        : !nachSetzen ? "Überschreibung kam nicht an (Feld nicht als eigen markiert)"
        : !zurueck ? "Zurücksetzen-Knopf fehlt"
        : !nachReset ? "Zurücksetzen griff nicht"
        : `nach Überschreiben ${nachSetzen.offen ? "offen" : "ZU"}, nach Zurücksetzen ${nachReset.offen ? "offen" : "ZU"}, gespeichert ${gespeichert}`);
  } finally {
    await cdp.evaluate(`
      if (${PLUGIN}.settings.request?.overrides?.structured) { delete ${PLUGIN}.settings.request.overrides.structured; }
      return true;`).catch(() => undefined);
    await schliesseEinstellungen(cdp);
  }
}

async function abschnittWelle14(cdp: Cdp): Promise<void> {
  try {
    await w14Body(cdp);
    await w14Abschnitt(cdp);
    record("Welle 14 — Abschnitt lief bis zum Ende", true, "kein Abbruch");
  } catch (e) {
    if (e instanceof AbbruchAusnahme || istAbgebrochen()) throw e;   // ein Abbruch ist kein Befund und wird nicht als „rot“ verbucht
    record("Welle 14 — Abschnitt lief bis zum Ende", false, `abgebrochen: ${e instanceof Error ? e.message : String(e)}`);
  }
}

// --- Welle 20: der Strom im Panel, gemessen gegen den zentralen Stub ---------------------------------------------

const P_ABBRECHEN = "Panel — Abbrechen-Knopf liegt während eines Laufs im Leaf-Rechteck";

/** Startet den Lauf und wartet, bis der Strombereich steht: mindestens 900 ms seit dem Start, dasselbe Element 300 ms lang und
 *  schon Text darin. Gemessen 2026-10-14 (Elementwechsel von `.okit-stream-body` nach dem Start, zwei Läufe): das Panel
 *  zeichnet den Bereich in den ersten 0,42 s dreimal neu (bei etwa 12, 15 und 416 ms, bei 19 bis 340 Zeichen „Warte auf Ausgabe …“
 *  bzw. den ersten Stücken), danach bis zum Schluss-Draw nicht mehr. Ein Beobachter, der vor dem dritten Wechsel hängt, bekäme
 *  ihn als Neuaufbau und wäre „nichts gemessen“ (so geschehen: Absatz-Strom, dritter Wechsel 100 ms nach der Stabilitätsbedingung).
 *  Ein Wechsel im Strom selbst bliebe ein Befund. Dieser Workaround entfällt, wenn `messeFolge` einen Elementwechsel VOR „bereit“
 *  (Überlauf ≥ 80 px) als Anlauf wertet und das Element neu bindet (Entscheidung des Masters 2026-10-14, Task für Welle 22 im
 *  Dach-Cockpit; kuro-gamification hatte denselben Fall). */
async function starteLaufUndWarteAufBereich(cdp: Cdp, id: string): Promise<void> {
  await cdp.evaluate(`window.__vcBereich = { el: null, t: 0, start: performance.now() }; ${PLUGIN}.runCrew(${JSON.stringify(id)}); return true;`);
  await pollUntil<boolean>(cdp, `
    const el = ${PANEL}.querySelector(".okit-stream-body");
    const w = window.__vcBereich;
    const jetzt = performance.now();
    if (!el) { w.el = null; return null; }
    if (w.el !== el) { w.el = el; w.t = jetzt; return null; }
    return jetzt - w.t >= 300 && jetzt - w.start >= 900 && (el.textContent || "").length > 40 ? true : null;`, 15_000, 100);
}

/** Welle 20 — die vier Punkte, die ohne Modell nie messbar waren (Dach-Task „Stream-Stub für GUI-Smokes“):
 *  (1) der Abbrechen-Knopf der Statuszeile liegt WÄHREND eines Laufs im Rechteck des Leaf (UI-STANDARD §4),
 *  (2) Denkblock live: der Denktext wächst während des Stroms und die Zusammenfassungszeile zählt mit,
 *  (3) Folge-Regel: ein Hochscrollen mitten im Strom wird respektiert, (4) Kontrolle: ohne Störung folgt der Strom.
 *
 *  Vorlauf-Check zur Folge-Regel: `buildStreamArea` bekommt hier kein `scrollEl`, also scrollt `.okit-stream-body`
 *  selbst, und seine Höhe ist begrenzt (`max-height: 40vh`, styles.css) — der Bereich kann also überlaufen und folgen.
 *  Gültigkeitsbedingung (sonst „nichts gemessen“, CORE-TEST-22): der Überlauf beträgt zum Störungszeitpunkt ≥ 80 px
 *  (Schwelle `followThreshold` 40 px plus 40 px Spielraum), und nach der Störung kommen mindestens zwei weitere Stücke.
 *  Gemessen wird `scrollTop` nach der Störung gegen `scrollTop` zur Störungszeit, nicht die Schwelle als Position; der
 *  Stub hält die Verbindung nach dem letzten Stück offen (`nachlaufMs`), Messungen nach dem Schluss-Draw zählen nicht. */
async function w20Lauf(cdp: Cdp): Promise<void> {
  const root = await cdp.evaluate<string>(`return ${PLUGIN}.settings.crewRoot.replace(/\\/+$/, "");`);
  const id = "zz-w20";
  const ordner = "zz-w20-ordner";
  // Tokengroße Stücke (≤ 10 Zeichen, Rundschreiben 3): `followTail` prüft „am Ende?“ NACH dem Wachsen — ein Stück, das den
  // Text um mehr als die Schwelle (40 px) vergrößert, sähe wie ein Hochscrollen aus und beendete das Folgen (Kit-Befund,
  // Welle 20; mit 90-Zeichen-Stücken war die Kontrolle auf dem Pin 0.57.0 rot: Abstand 79 px — erwartet, Fix in obsidian-kit
  // 0.59.0). Mit absatzgroßen Stücken gehört die Kontrolle nach der Pin-Hebung (B2) dazu, sonst misst sie die Stückgröße.
  const TAKT = 40;
  const zeilen = (praefix: string, n: number): string =>
    Array.from({ length: n }, (_, i) => `${praefix} ${String(i + 1).padStart(2, "0")} — ein Satz, der Platz im Strom braucht.\n`).join("");
  const text = zeilen("Zeile", 60);   // lang genug für drei Phasen (Kontrolle, Störung, Wiederaufnahme); der Hebel ist die Stublänge, nie die Schwelle
  const stub = await startLlmStub({
    models: ["fake-modell"], takt: TAKT, laenge: 10, nachlaufMs: 4 * TAKT,
    standard: { reasoning: zeilen("Denkzeile", 12), text },
  });
  const team = ["---", "crew-kind: team", "name: ZZ W20", "version: 1", "description: Smoke", "trigger: manual",
    "limits:", "  max_writes: 1", "write_scope:", `  - "${ordner}/**/*.md"`, "tasks:",
    "  - id: collect", "    kind: collector", "    collector: vault.list", "    params:", `      folder: ${ordner}`,
    "  - id: analyse", "    kind: llm", "    agent: zz-w20-agent", "    inputs: [collect]", "    instruction: Tue nichts.",
    "    output_schema: triage-v1", "    on_error: skip",
    "  - id: apply", "    kind: actions", "    inputs: [analyse]", "    allowed_actions: [frontmatter.patch]", "    allowed_keys: [priority]",
    "---", "Smoke", ""].join("\n");
  const agent = ["---", "crew-kind: agent", "name: ZZ W20", "---", "Du bist ein Test.", ""].join("\n");
  const teamPfad = `${root}/teams/${id}.md`;
  const agentPfad = `${root}/agents/zz-w20-agent.md`;
  const notePfad = `${ordner}/a.md`;
  const saved = await cdp.evaluate<{ endpoints: unknown }>(`return { endpoints: JSON.parse(JSON.stringify(${PLUGIN}.settings.endpoints)) };`);
  let runDir = "";
  try {
    await cdp.evaluate(`
      for (const d of [${JSON.stringify(root)}, ${JSON.stringify(root + "/teams")}, ${JSON.stringify(root + "/agents")}, ${JSON.stringify(ordner)}]) {
        if (!app.vault.getAbstractFileByPath(d)) await app.vault.createFolder(d);
      }
      await app.vault.create(${JSON.stringify(teamPfad)}, ${JSON.stringify(team)});
      await app.vault.create(${JSON.stringify(agentPfad)}, ${JSON.stringify(agent)});
      await app.vault.create(${JSON.stringify(notePfad)}, "---\\npriority: mittel\\n---\\nInhalt\\n");
      ${PLUGIN}.settings.endpoints = [{ url: "${stub.urlV1}", model: "fake-modell" }];
      await ${PLUGIN}.refreshTeams?.();
      await ${PLUGIN}.activatePanel();
      return true;`);
    await wartetAuf(cdp, `app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(${JSON.stringify(teamPfad)}))?.frontmatter && app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(${JSON.stringify(agentPfad)}))?.frontmatter`, 8000);
    // Das Crews-Panel muss der aktive Tab sein (der Fast-Path zeichnet nur dort).
    await cdp.evaluate(`${PANEL}.querySelector('.okit-hub-tab[data-tab="crews"]')?.click(); await new Promise((r) => setTimeout(r, 300)); return true;`);

    // Abbrechen-Knopf und Denkblock misst die Schleife im Renderer (eine CDP-Rundreise je Sample wäre selbst ein Takt); die
    // Folge-Regel misst `messeFolge` der Brücke im selben Strom. Die Schleife stört den Bereich nicht (kein `scrollTop`).
    await cdp.evaluate(`
      window.__vcW20 = { fertig: false };
      (async () => {
        const w = window.__vcW20;
        const leaf = ${PANEL};
        const warte = (ms) => new Promise((r) => setTimeout(r, ms));
        w.ikonen = [];
        w.denk = []; w.summary = []; w.cancel = null; w.kontrolle = null; w.gestartet = false;
        const t0 = Date.now();
        while (Date.now() - t0 < 60000) {
          if (${PLUGIN}.queue.isBusy() === true) w.gestartet = true;
          if (w.gestartet && ${PLUGIN}.queue.isBusy() === false) break;
          if (${PLUGIN}.queue.isBusy() === true) {
            for (const zeile of leaf.querySelectorAll(".vault-crews-task-row.okit-status")) {
              const ik = zeile.querySelector(".okit-status-icon") ?? zeile;
              const svg = ik.querySelector("svg");
              const probe = { cls: [...zeile.classList].filter((c) => c.startsWith("is-")).join(" "), aria: zeile.getAttribute("aria-label") ?? "",
                svg: svg !== null, anim: svg ? getComputedStyle(svg).animationName : "", farbe: getComputedStyle(ik).color };
              if (!w.ikonen.some((x) => x.cls === probe.cls && x.aria === probe.aria && x.anim === probe.anim)) w.ikonen.push(probe);
            }
          }
          const body = leaf.querySelector(".okit-stream-body");
          const pre = leaf.querySelector(".okit-stream-reasoning pre");
          const sum = leaf.querySelector(".okit-stream-reasoning summary");
          if (pre && ${PLUGIN}.queue.isBusy() === true) {
            const n = pre.textContent.length;
            if (w.denk[w.denk.length - 1] !== n) { w.denk.push(n); w.summary.push(sum ? sum.textContent : ""); }
          }
          if (body && w.cancel === null && body.scrollHeight - body.clientHeight >= 80) {
            w.kontrolle = { ueberlauf: body.scrollHeight - body.clientHeight };
            // Abbrechen-Knopf im Leaf-Rechteck, jetzt, wo der Inhalt groß ist
            const knopf = leaf.querySelector(".vault-crews-cancel");
            if (knopf) {
              const k = knopf.getBoundingClientRect(), l = leaf.getBoundingClientRect();
              w.cancel = { k: [k.left, k.top, k.right, k.bottom].map(Math.round), l: [l.left, l.top, l.right, l.bottom].map(Math.round),
                sichtbar: k.width > 0 && k.height > 0 };
            } else { w.cancel = { fehlt: true }; }
          }
          await warte(40);
        }
        w.fertig = true;
      })();
      return true;`);
    let fehlerFolge = "";
    if (FOLGE_GEGENPROBE) {
      await cdp.evaluate(`
        window.__vcGegenprobe?.disconnect();
        window.__vcGegenprobe = new MutationObserver(() => {
          const el = ${PANEL}?.querySelector(".okit-stream-body");
          if (el) el.scrollTop = el.scrollHeight;
        });
        window.__vcGegenprobe.observe(document.body, { childList: true, characterData: true, subtree: true });
        return true;`);
    }
    await starteLaufUndWarteAufBereich(cdp, id);
    const folge = await messeFolge(cdp, {
      ausdruck: `${PANEL}.querySelector(".okit-stream-body")`,
      laeuft: () => cdp.evaluate<boolean>(`return ${PLUGIN}.queue.isBusy() === true;`),
      wiederaufnahme: true,
    }).catch((e: unknown) => { fehlerFolge = e instanceof Error ? e.message : String(e); return null; });
    const w = await pollUntil<{
      gestartet: boolean;
      denk: number[]; summary: string[];
      ikonen: { cls: string; aria: string; svg: boolean; anim: string; farbe: string }[];
      kontrolle: { ueberlauf: number } | null;
      cancel: { k?: number[]; l?: number[]; sichtbar?: boolean; fehlt?: boolean } | null;
    }>(cdp, `return window.__vcW20?.fertig ? window.__vcW20 : null;`, 70_000, 500).catch(() => null);
    const fertig = await wartetAuf(cdp, `${PLUGIN}.lastRuns[${JSON.stringify(id)}] && ${PLUGIN}.queue.isBusy() === false`, 20000);
    if (fertig) {
      const info = await cdp.evaluate<{ runId: string }>(`return ${PLUGIN}.lastRuns[${JSON.stringify(id)}];`);
      runDir = `${root}/runs/${info.runId}`;
    }
    const keinLauf = "kein Lauf zustande gekommen (Messschleife lieferte nichts)";

    // (1) Abbrechen-Knopf im Leaf-Rechteck
    if (!w || !w.gestartet || w.cancel === null) unmeasured(P_ABBRECHEN, w ? "der Lauf startete nicht oder der Strom blieb zu kurz" : keinLauf);
    else if (w.cancel.fehlt) record(P_ABBRECHEN, false, "kein .vault-crews-cancel während des Laufs");
    else {
      const [kl, kt, kr, kb] = w.cancel.k ?? [0, 0, 0, 0];
      const [ll, lt, lr, lb] = w.cancel.l ?? [0, 0, 0, 0];
      const innen = (w.cancel.sichtbar ?? false) && kl >= ll - 1 && kt >= lt - 1 && kr <= lr + 1 && kb <= lb + 1;
      record(P_ABBRECHEN, innen, `Knopf [${kl},${kt},${kr},${kb}] im Leaf [${ll},${lt},${lr},${lb}] bei Überlauf ${String(w.kontrolle?.ueberlauf)} px`);
    }

    // (2) Denkblock live: wächst, Zusammenfassung zählt mit. Gültig erst ab drei Samples während des Laufs.
    if (!w || w.denk.length < 3) unmeasured(P_DENKBLOCK, w ? `nur ${w.denk.length} Sample(s) des Denktexts während des Laufs` : keinLauf);
    else {
      const waechst = w.denk.every((n, i) => i === 0 || n > (w.denk[i - 1] ?? 0));
      const zahl = (z: string | undefined): number => Number((z ?? "").match(/\d+/)?.[0] ?? NaN);
      // Der Zähler hält mit den Stücken Schritt: schon beim ersten Stück ≥ 1, am Ende nicht hinter den gesehenen Stücken.
      // (Ein bloßes „wächst“ bestünde auch ohne den Fast-Path: jede volle Neuzeichnung schriebe den Stand nach.)
      const zaehlt = zahl(w.summary[0]) >= 1 && zahl(w.summary[w.summary.length - 1]) >= w.denk.length - 2;
      record(P_DENKBLOCK, waechst && zaehlt,
        `${w.denk.length} Samples, Denktext ${w.denk[0]} → ${w.denk[w.denk.length - 1]} Zeichen · Zusammenfassung „${String(w.summary[0])}“ → „${String(w.summary[w.summary.length - 1])}“`);
    }

    // (2b) Status-Symbole der Aufgabenzeilen (Welle 23): während des Laufs steht mindestens ein Symbol im Zustand „läuft“ mit
    // Icon, Zustandsklasse `is-checking`, Textalternative „… — Running“ UND laufender Animation (die Klasse steht auch ohne die
    // CSS-Regel da, UI-STANDARD §8: nur `getComputedStyle(svg).animationName` belegt die Bewegung). Ein Endzustand darf stillstehen.
    if (!w || w.ikonen.length === 0) unmeasured(P_STATUSSYMBOLE, w ? "keine .vault-crews-task-row.okit-status während des Laufs gesehen" : keinLauf);
    else {
      const lauf = w.ikonen.find((x) => x.cls === "is-checking");
      const ok = lauf !== undefined && lauf.svg && lauf.aria.endsWith(" — Running") && lauf.anim !== "none" && lauf.anim !== "";
      const alle = w.ikonen.every((x) => x.svg && x.aria !== "");
      const farben = new Set(w.ikonen.map((x) => x.farbe)).size;
      record(P_STATUSSYMBOLE, ok && alle,
        `${w.ikonen.length} Zustände gesehen: ${w.ikonen.map((x) => `[${x.cls || "–"} „${x.aria}“ anim=${x.anim} ${x.farbe}]`).join(" ")} · ${farben} Farbe(n)`);
    }

    // (2c) Kopier-Knopf, Fokus-Erhalt und Erreichbarkeit: `w25PflichtLauf` (Halte-Lauf, der Strom steht still, solange gemessen wird).
    optOutPflicht(bilanz, P_FOKUS, "das Panel hat kein Tipp-Feld (nur Knöpfe, Liste und Strombereich); ohne Feld gibt es nichts, dessen Fokus ein Anstrich nehmen könnte");

    // (3)/(4)/(5) Folge-Regel: Kontrolle, Störung, Wiederaufnahme. Ungültige Messung ist „nichts gemessen“ (CORE-TEST-22).
    if (folge === null) {
      for (const n of [P_KONTROLLE, P_FOLGE, P_WIEDERAUFNAHME] as const) unmeasured(n, `Folge-Messung nicht zustande gekommen: ${fehlerFolge || keinLauf}`);
    } else {
      zeichneFolge(bilanz, { kontrolle: P_KONTROLLE, folge: P_FOLGE, wiederaufnahme: P_WIEDERAUFNAHME }, folge);
    }
  } finally {
    await stub.stop();
    await cdp.evaluate(`
      ${PLUGIN}.settings.endpoints = ${JSON.stringify(saved.endpoints)};
      for (const p of [${JSON.stringify(teamPfad)}, ${JSON.stringify(agentPfad)}, ${JSON.stringify(notePfad)}, ${JSON.stringify(ordner)}, ${JSON.stringify(runDir)}]) {
        if (!p) continue;
        const f = app.vault.getAbstractFileByPath(p);
        if (f) await app.vault.delete(f, true);
      }
      delete ${PLUGIN}.lastRuns[${JSON.stringify(id)}];
      delete window.__vcW20;
      window.__vcGegenprobe?.disconnect(); delete window.__vcGegenprobe;
      return true;`).catch(() => undefined);
  }
}

/** Welle 25 — die Pflichtpunkte, die einen STEHENDEN Strom brauchen (Kopier-Knopf am Denkblock, Erreichbarkeit der Bedienelemente):
 *  ein Lauf, dessen Stub nach dem letzten Stück die Verbindung lange offen hält (`nachlaufMs`). Der Strom ist dann vollständig, der Lauf
 *  aktiv (der Abbrechen-Knopf steht, der Denkblock ist da), und nichts ändert sich unter der Messung. Danach wird abgebrochen. */
async function w25PflichtLauf(cdp: Cdp): Promise<void> {
  const root = await cdp.evaluate<string>(`return ${PLUGIN}.settings.crewRoot.replace(/\\/+$/, "");`);
  const id = "zz-w25";
  const ordner = "zz-w25-ordner";
  const zeilen = (praefix: string, n: number): string =>
    Array.from({ length: n }, (_, i) => `${praefix} ${String(i + 1).padStart(2, "0")} — ein Satz, der Platz im Strom braucht.\n`).join("");
  const stub = await startLlmStub({
    models: ["fake-modell"], takt: 20, laenge: 40, nachlaufMs: 45_000,
    standard: { reasoning: zeilen("Denkzeile", 12), text: zeilen("Zeile", 60) },
  });
  const team = ["---", "crew-kind: team", "name: ZZ W25", "version: 1", "description: Smoke", "trigger: manual",
    "limits:", "  max_writes: 1", "write_scope:", `  - "${ordner}/**/*.md"`, "tasks:",
    "  - id: collect", "    kind: collector", "    collector: vault.list", "    params:", `      folder: ${ordner}`,
    "  - id: analyse", "    kind: llm", "    agent: zz-w25-agent", "    inputs: [collect]", "    instruction: Tue nichts.",
    "    output_schema: triage-v1", "    on_error: skip",
    "  - id: apply", "    kind: actions", "    inputs: [analyse]", "    allowed_actions: [frontmatter.patch]", "    allowed_keys: [priority]",
    "---", "Smoke", ""].join("\n");
  const agent = ["---", "crew-kind: agent", "name: ZZ W25", "---", "Du bist ein Test.", ""].join("\n");
  const teamPfad = `${root}/teams/${id}.md`;
  const agentPfad = `${root}/agents/zz-w25-agent.md`;
  const notePfad = `${ordner}/a.md`;
  const saved = await cdp.evaluate<{ endpoints: unknown }>(`return { endpoints: JSON.parse(JSON.stringify(${PLUGIN}.settings.endpoints)) };`);
  let runDir = "";
  const block = `${PANEL_SEL} .okit-stream-reasoning`;
  try {
    await cdp.evaluate(`
      for (const d of [${JSON.stringify(root)}, ${JSON.stringify(root + "/teams")}, ${JSON.stringify(root + "/agents")}, ${JSON.stringify(ordner)}]) {
        if (!app.vault.getAbstractFileByPath(d)) await app.vault.createFolder(d);
      }
      await app.vault.create(${JSON.stringify(teamPfad)}, ${JSON.stringify(team)});
      await app.vault.create(${JSON.stringify(agentPfad)}, ${JSON.stringify(agent)});
      await app.vault.create(${JSON.stringify(notePfad)}, "---\\npriority: mittel\\n---\\nInhalt\\n");
      ${PLUGIN}.settings.endpoints = [{ url: "${stub.urlV1}", model: "fake-modell" }];
      await ${PLUGIN}.refreshTeams?.();
      await ${PLUGIN}.activatePanel();
      return true;`);
    await wartetAuf(cdp, `app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(${JSON.stringify(teamPfad)}))?.frontmatter && app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(${JSON.stringify(agentPfad)}))?.frontmatter`, 8000);
    await cdp.evaluate(`${PANEL}.querySelector('.okit-hub-tab[data-tab="crews"]')?.click(); await new Promise((r) => setTimeout(r, 300)); return true;`);
    await starteLaufUndWarteAufBereich(cdp, id);
    // Der Strom ist vollständig, wenn die letzte Textzeile da ist; danach steht er (der Stub hält die Verbindung offen).
    const steht = await wartetAuf(cdp, `(${PANEL}?.querySelector(".okit-stream-body")?.textContent ?? "").includes("Zeile 60")`, 30_000);
    if (!steht) {
      const grund = "der Strom erreichte die letzte Zeile nicht binnen 30 s — nichts steht still, woran sich messen ließe";
      unmeasured(P_KOPIE, grund);
      unmeasured(P_KOPIE_GEGEN, grund);
      unmeasured(P_ERREICHBAR, grund);
      return;
    }

    // Bild zum Ansehen (Welle 32, Status-Indikator aus dem Kit): die Aufgabenzeilen mitten im Lauf — eine fertig, eine läuft, eine wartet.
    if (process.env.SMOKE_SHOT_DIR) {
      // Notices anderer Punkte würden die oberste Aufgabenzeile verdecken: für die Aufnahme ausblenden, danach zurück.
      await cdp.evaluate(`document.querySelectorAll(".notice-container").forEach((n) => { n.style.display = "none"; }); return true;`);
      writeFileSync(`${process.env.SMOKE_SHOT_DIR}/lauf-aufgabenzeilen.png`, await capture(cdp));
      await cdp.evaluate(`document.querySelectorAll(".notice-container").forEach((n) => { n.style.display = ""; }); return true;`);
    }

    // (c) Denkblock kopierbar samt Gegenprobe: die Bausteine der Brücke, Selektoren des Panels (ein Leaf, ein Block).
    zeichneDenkblock(bilanz, { kopie: P_KOPIE, gegen: P_KOPIE_GEGEN }, await messeDenkblockKopierbar(cdp, {
      block, knopf: `${PANEL_SEL} .okit-stream-reasoning-copy`, enthaelt: "Denkzeile", erwartetKnopf: true,
    }));

    // (b) Erreichbarkeit: Abbrechen-Knopf und Hub-Tabs, während der Strombereich überläuft. Gegenprobe zuerst mit `wachsen` (Statuszeile
    // und Hub sind Flex-Geschwister); bleibt sie auch dann blind, ist das Opt-out begründet.
    const erreichbar = {
      selektoren: [`${PANEL_SEL} .vault-crews-cancel`, `${PANEL_SEL} .okit-hub-tab`],
      ueberlauf: `${PANEL_SEL} .okit-stream-body`,
      erforderlich: [`${PANEL_SEL} .vault-crews-cancel`],
    };
    const messung = await messeErreichbarkeit(cdp, erreichbar);
    const gegen = await gegenprobeErreichbarkeit(cdp, { ...erreichbar, scrollen: false, art: "wachsen" });
    if (messung.urteil === "gruen" && gegen.urteil === "gruen") {
      zeichnePflicht(bilanz, P_ERREICHBAR, { urteil: "gruen", detail: `${messung.detail} · Gegenprobe: ${gegen.detail}` });
    } else if (messung.urteil === "gruen" && gegen.urteil === "rot" && gegen.detail.includes("die Probe sieht den Defekt nicht")) {
      // Gemessen 2026-10-23 (Welle 25, `wachsen`): der Hub schneidet seinen Inhalt ab (`.okit-hub-content { overflow: hidden }`, `min-height: 0`) und die
      // Statuszeile mit dem Abbrechen-Knopf sitzt als Geschwister außerhalb; ein Strombereich, der wächst, drückt nichts hinaus. Der Defekt, vor dem der
      // Punkt schützt, lässt sich hier nicht herstellen, der Punkt könnte nie rot werden (CORE-TEST-01). Wird die Gegenprobe einmal grün, zählt der Punkt wieder.
      optOutPflicht(bilanz, P_ERREICHBAR, `kein Defekt herstellbar: Der Hub schneidet den Strombereich ab, die Statuszeile mit dem Abbrechen-Knopf liegt außerhalb. Messung: ${messung.detail}. Gegenprobe: ${gegen.detail}`);
    } else {
      zeichnePflicht(bilanz, P_ERREICHBAR, { urteil: messung.urteil === "rot" || gegen.urteil === "rot" ? "rot" : "nichts-gemessen", detail: `Messung: ${messung.detail} · Gegenprobe: ${gegen.detail}` });
    }
  } finally {
    await cdp.evaluate(`${PLUGIN}.abortCurrentRun?.(); return true;`).catch(() => undefined);
    await wartetAuf(cdp, `${PLUGIN}.queue.isBusy() === false`, 10_000).catch(() => undefined);
    await stub.stop();
    const info = await cdp.evaluate<{ runId: string } | null>(`return ${PLUGIN}.lastRuns[${JSON.stringify(id)}] ?? null;`).catch(() => null);
    if (info) runDir = `${root}/runs/${info.runId}`;
    await cdp.evaluate(`
      ${PLUGIN}.settings.endpoints = ${JSON.stringify(saved.endpoints)};
      for (const p of [${JSON.stringify(teamPfad)}, ${JSON.stringify(agentPfad)}, ${JSON.stringify(notePfad)}, ${JSON.stringify(ordner)}, ${JSON.stringify(runDir)}]) {
        if (!p) continue;
        const f = app.vault.getAbstractFileByPath(p);
        if (f) await app.vault.delete(f, true);
      }
      delete ${PLUGIN}.lastRuns[${JSON.stringify(id)}];
      return true;`).catch(() => undefined);
  }
}

/** Kontrolle der Folge-Regel mit ABSATZGROSSEN Stücken (Rundschreiben 3/4): jedes Stück ist drei Zeilen hoch, also deutlich
 *  über der Folge-Schwelle (40 px). Vor obsidian-kit 0.59.0 maß `followTail` „unten?“ erst NACH dem Wachsen und hörte nach
 *  dem ersten solchen Stück auf zu folgen (Befund kuro-w20) — auf dem Pin 0.57.0 ist dieser Punkt deshalb ROT (erwartet),
 *  ab 0.59.0 grün: er belegt, dass der Kit-Fix im Plugin ankommt. Gültig erst, wenn der Überlauf ≥ 80 px erreicht ist und
 *  danach mindestens drei weitere Stücke kamen; gemessen wird der Abstand zum Ende NACH jedem Stück (Soll ≤ 5 px). */
async function w20AbsatzLauf(cdp: Cdp): Promise<void> {
  const root = await cdp.evaluate<string>(`return ${PLUGIN}.settings.crewRoot.replace(/\\/+$/, "");`);
  const id = "zz-w20a";
  const ordner = "zz-w20a-ordner";
  const absatz = (n: number): string => `Absatz ${String(n).padStart(2, "0")}: erste Zeile des Absatzes, die Platz braucht.\nzweite Zeile des Absatzes, ebenfalls mit Platz.\ndritte Zeile des Absatzes, damit er größer als die Schwelle wird.\n`;
  const stuecke = Array.from({ length: 24 }, (_, i) => absatz(i + 1));
  const stub = await startLlmStub({ models: ["fake-modell"], takt: 200, nachlaufMs: 800, standard: { stuecke } });
  const team = ["---", "crew-kind: team", "name: ZZ W20a", "version: 1", "description: Smoke", "trigger: manual",
    "limits:", "  max_writes: 1", "write_scope:", `  - "${ordner}/**/*.md"`, "tasks:",
    "  - id: collect", "    kind: collector", "    collector: vault.list", "    params:", `      folder: ${ordner}`,
    "  - id: analyse", "    kind: llm", "    agent: zz-w20a-agent", "    inputs: [collect]", "    instruction: Tue nichts.",
    "    output_schema: triage-v1", "    on_error: skip",
    "  - id: apply", "    kind: actions", "    inputs: [analyse]", "    allowed_actions: [frontmatter.patch]", "    allowed_keys: [priority]",
    "---", "Smoke", ""].join("\n");
  const agent = ["---", "crew-kind: agent", "name: ZZ W20a", "---", "Du bist ein Test.", ""].join("\n");
  const teamPfad = `${root}/teams/${id}.md`;
  const agentPfad = `${root}/agents/zz-w20a-agent.md`;
  const notePfad = `${ordner}/a.md`;
  const saved = await cdp.evaluate<{ endpoints: unknown }>(`return { endpoints: JSON.parse(JSON.stringify(${PLUGIN}.settings.endpoints)) };`);
  let runDir = "";
  try {
    await cdp.evaluate(`
      for (const d of [${JSON.stringify(root)}, ${JSON.stringify(root + "/teams")}, ${JSON.stringify(root + "/agents")}, ${JSON.stringify(ordner)}]) {
        if (!app.vault.getAbstractFileByPath(d)) await app.vault.createFolder(d);
      }
      await app.vault.create(${JSON.stringify(teamPfad)}, ${JSON.stringify(team)});
      await app.vault.create(${JSON.stringify(agentPfad)}, ${JSON.stringify(agent)});
      await app.vault.create(${JSON.stringify(notePfad)}, "---\\npriority: mittel\\n---\\nInhalt\\n");
      ${PLUGIN}.settings.endpoints = [{ url: "${stub.urlV1}", model: "fake-modell" }];
      await ${PLUGIN}.refreshTeams?.();
      await ${PLUGIN}.activatePanel();
      return true;`);
    await wartetAuf(cdp, `app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(${JSON.stringify(teamPfad)}))?.frontmatter && app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(${JSON.stringify(agentPfad)}))?.frontmatter`, 8000);
    await cdp.evaluate(`${PANEL}.querySelector('.okit-hub-tab[data-tab="crews"]')?.click(); await new Promise((r) => setTimeout(r, 300)); return true;`);
    // Nur die Kontrolle: absatzgroße Stücke (jedes über der Folge-Schwelle), ohne Störung und Wiederaufnahme — die misst
    // `w20Lauf` am selben Bereich mit tokengroßen Stücken.
    let fehlerFolge = "";
    await starteLaufUndWarteAufBereich(cdp, id);
    const folge = await messeFolge(cdp, {
      ausdruck: `${PANEL}.querySelector(".okit-stream-body")`,
      laeuft: () => cdp.evaluate<boolean>(`return ${PLUGIN}.queue.isBusy() === true;`),
      stoerung: false,
    }).catch((e: unknown) => { fehlerFolge = e instanceof Error ? e.message : String(e); return null; });
    const fertig = await wartetAuf(cdp, `${PLUGIN}.lastRuns[${JSON.stringify(id)}] && ${PLUGIN}.queue.isBusy() === false`, 20000);
    if (fertig) {
      const info = await cdp.evaluate<{ runId: string }>(`return ${PLUGIN}.lastRuns[${JSON.stringify(id)}];`);
      runDir = `${root}/runs/${info.runId}`;
    }
    if (folge === null) unmeasured(P_KONTROLLE_ABSATZ, `Folge-Messung nicht zustande gekommen: ${fehlerFolge || "kein Lauf"}`);
    else zeichneFolge(bilanz, { kontrolle: P_KONTROLLE_ABSATZ }, folge);
  } finally {
    await stub.stop();
    await cdp.evaluate(`
      ${PLUGIN}.settings.endpoints = ${JSON.stringify(saved.endpoints)};
      for (const p of [${JSON.stringify(teamPfad)}, ${JSON.stringify(agentPfad)}, ${JSON.stringify(notePfad)}, ${JSON.stringify(ordner)}, ${JSON.stringify(runDir)}]) {
        if (!p) continue;
        const f = app.vault.getAbstractFileByPath(p);
        if (f) await app.vault.delete(f, true);
      }
      delete ${PLUGIN}.lastRuns[${JSON.stringify(id)}];
      delete window.__vcW20a;
      return true;`).catch(() => undefined);
  }
}

/** Gemma 4 auf LM Studio (Welle 23, Gegenprobe zu `onContentReset`): schreibt das Denken OHNE Öffner in `content` und
 *  beendet es mit `<channel|>`; die Antwort folgt. Der Stub streamt genau das (Denken ohne Öffner, `<channel|>`, Antwort) und
 *  hält die Verbindung nach dem letzten Stück offen (`nachlaufMs`), damit der Anzeigetext vor dem Schluss-Draw lesbar bleibt.
 *  Gemessen wird der ANZEIGETEXT (`.okit-stream-body`): ohne Kanal-Leser und `onContentReset` bliebe der Denktext samt
 *  `<channel|>` darin stehen. Das Denken gehört in den ausklappbaren Block (`.okit-stream-reasoning`). */
async function w23GemmaLauf(cdp: Cdp): Promise<void> {
  const root = await cdp.evaluate<string>(`return ${PLUGIN}.settings.crewRoot.replace(/\\/+$/, "");`);
  const id = "zz-w23g";
  const ordner = "zz-w23g-ordner";
  const GEDANKE = "Ich wäge erst die Quellen ab und prüfe dann den Kontext.";
  const stub = await startLlmStub({
    models: ["google/gemma-4-e4b"], takt: 150, nachlaufMs: 4000,
    standard: { stuecke: [GEDANKE.slice(0, 20), GEDANKE.slice(20) + "<channel|>", "Die fertige ", "Antwort."] },
  });
  const team = ["---", "crew-kind: team", "name: ZZ W23g", "version: 1", "description: Smoke", "trigger: manual",
    "limits:", "  max_writes: 1", "write_scope:", `  - "${ordner}/**/*.md"`, "tasks:",
    "  - id: collect", "    kind: collector", "    collector: vault.list", "    params:", `      folder: ${ordner}`,
    "  - id: analyse", "    kind: llm", "    agent: zz-w23g-agent", "    inputs: [collect]", "    instruction: Tue nichts.",
    "    output_schema: triage-v1", "    on_error: skip",
    "  - id: apply", "    kind: actions", "    inputs: [analyse]", "    allowed_actions: [frontmatter.patch]", "    allowed_keys: [priority]",
    "---", "Smoke", ""].join("\n");
  const agent = ["---", "crew-kind: agent", "name: ZZ W23g", "---", "Du bist ein Test.", ""].join("\n");
  const teamPfad = `${root}/teams/${id}.md`;
  const agentPfad = `${root}/agents/zz-w23g-agent.md`;
  const notePfad = `${ordner}/a.md`;
  const saved = await cdp.evaluate<{ endpoints: unknown }>(`return { endpoints: JSON.parse(JSON.stringify(${PLUGIN}.settings.endpoints)) };`);
  let runDir = "";
  try {
    await cdp.evaluate(`
      for (const d of [${JSON.stringify(root)}, ${JSON.stringify(root + "/teams")}, ${JSON.stringify(root + "/agents")}, ${JSON.stringify(ordner)}]) {
        if (!app.vault.getAbstractFileByPath(d)) await app.vault.createFolder(d);
      }
      await app.vault.create(${JSON.stringify(teamPfad)}, ${JSON.stringify(team)});
      await app.vault.create(${JSON.stringify(agentPfad)}, ${JSON.stringify(agent)});
      await app.vault.create(${JSON.stringify(notePfad)}, "---\\npriority: mittel\\n---\\nInhalt\\n");
      ${PLUGIN}.settings.endpoints = [{ url: "${stub.urlV1}", model: "google/gemma-4-e4b" }];
      await ${PLUGIN}.refreshTeams?.();
      await ${PLUGIN}.activatePanel();
      return true;`);
    await wartetAuf(cdp, `app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(${JSON.stringify(teamPfad)}))?.frontmatter && app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(${JSON.stringify(agentPfad)}))?.frontmatter`, 8000);
    await cdp.evaluate(`${PANEL}.querySelector('.okit-hub-tab[data-tab="crews"]')?.click(); await new Promise((r) => setTimeout(r, 300)); return true;`);
    await cdp.evaluate(`${PLUGIN}.runCrew(${JSON.stringify(id)}); return true;`);
    // Gültig erst, wenn die Antwort im Anzeigetext angekommen ist (Stub hält danach 4 s offen): sonst „nichts gemessen“.
    const g = await pollUntil<{ antwort: string; denken: string; hatBlock: boolean }>(cdp, `
      const leaf = ${PANEL};
      const body = leaf?.querySelector(".okit-stream-body");
      if (!body || !(body.textContent || "").includes("Antwort.")) return null;
      const pre = leaf.querySelector(".okit-stream-reasoning pre");
      return { antwort: (body.textContent || "").trim(), denken: pre ? pre.textContent || "" : "", hatBlock: !!pre };`, 20_000, 100).catch(() => null);
    const fertig = await wartetAuf(cdp, `${PLUGIN}.lastRuns[${JSON.stringify(id)}] && ${PLUGIN}.queue.isBusy() === false`, 20000);
    if (fertig) {
      const info = await cdp.evaluate<{ runId: string }>(`return ${PLUGIN}.lastRuns[${JSON.stringify(id)}];`);
      runDir = `${root}/runs/${info.runId}`;
    }
    if (g === null) unmeasured(P_GEMMA, "die Antwort kam im Anzeigetext nicht an (20 s) — kein Lauf zustande gekommen");
    else record(P_GEMMA, g.hatBlock && g.antwort === "Die fertige Antwort." && g.denken.includes("wäge") && !g.antwort.includes("wäge") && !g.antwort.includes("channel"),
      `Anzeigetext „${g.antwort.slice(0, 80)}“ · Denkblock ${g.hatBlock ? `„${g.denken.slice(0, 40)}“` : "fehlt"}`);
  } finally {
    await stub.stop();
    await cdp.evaluate(`
      ${PLUGIN}.settings.endpoints = ${JSON.stringify(saved.endpoints)};
      for (const p of [${JSON.stringify(teamPfad)}, ${JSON.stringify(agentPfad)}, ${JSON.stringify(notePfad)}, ${JSON.stringify(ordner)}, ${JSON.stringify(runDir)}]) {
        if (!p) continue;
        const f = app.vault.getAbstractFileByPath(p);
        if (f) await app.vault.delete(f, true);
      }
      delete ${PLUGIN}.lastRuns[${JSON.stringify(id)}];
      return true;`).catch(() => undefined);
  }
}

async function abschnittWelle20(cdp: Cdp): Promise<void> {
  try {
    await w20Lauf(cdp);
    await w25PflichtLauf(cdp);
    await w20AbsatzLauf(cdp);
    await w23GemmaLauf(cdp);
    record("Welle 20 — Abschnitt lief bis zum Ende", true, "kein Abbruch");
  } catch (e) {
    if (e instanceof AbbruchAusnahme || istAbgebrochen()) throw e;   // ein Abbruch ist kein Befund und wird nicht als „rot“ verbucht
    record("Welle 20 — Abschnitt lief bis zum Ende", false, `abgebrochen: ${e instanceof Error ? e.message : String(e)}`);
  }
}

// --- Welle 15: Schlüsselbund, Schwärzung, Wiederherstellung --------------------

const W15_KEY = "sk-w15-geheim-1234567890abcdef";
const W15_PEM = "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7\n-----END PRIVATE KEY-----";
const W15_BEARER = "abcdef0123456789abcdef0123456789";

interface W15Antwort { status: number; content?: string; raw?: string }
interface W15Server { stub: LlmStub; port: number; readonly bodies: string[]; readonly auth: Array<string | undefined> }

/** Fake-Endpunkt (zentraler Stub, CORS an — der XHR-Stream-Weg läuft im Renderer): hält jeden gesendeten Chat-Body und
 *  den Authorization-Kopf fest und antwortet, was `antwort` aus dem Body macht. Eine Antwort mit Status ≠ 200 ist ein
 *  echter 4xx mit dem Rohkörper (`roh`), sonst ein Strom mit einem Stück (`teile: 1`). */
async function w15Server(antwort: (body: string) => W15Antwort): Promise<W15Server> {
  const stub = await startLlmStub({
    models: ["fake-modell"],
    antwort: (anfrage) => {
      const a = antwort(anfrage.body);
      return a.status !== 200
        ? { roh: { status: a.status, body: a.raw ?? "{}", contentType: "application/json" } }
        : { text: a.content ?? "", teile: 1 };
    },
  });
  const chat = () => stub.anfragen().filter((x) => x.route === "chat");
  return {
    stub,
    port: stub.port,
    get bodies(): string[] { return chat().map((x) => x.body); },
    get auth(): Array<string | undefined> { return chat().map((x) => (typeof x.header["authorization"] === "string" ? x.header["authorization"] : undefined)); },
  };
}

/** Platzhalter der Schwärzung in der Reihenfolge ihres ersten Auftretens im gesendeten Body. */
function w15Platzhalter(body: string): { pem: string | undefined; token: string | undefined } {
  const alle = [...new Set(body.match(/\[redacted-[a-z0-9-]+-\d+\]/g) ?? [])];
  return { pem: alle.find((p) => p.includes("private-key")), token: alle.find((p) => p.includes("token")) };
}

/** Punkt 1: Klartext-Schlüssel wandert beim ersten Auflösen in den Schlüsselbund, der Lauf bekommt ihn von dort. */
async function w15Schluesselbund(cdp: Cdp, dataPfad: string): Promise<void> {
  const vorher = await cdp.evaluate<unknown>(`return JSON.parse(JSON.stringify(${PLUGIN}.settings.endpoints));`);
  let secretId = "";
  try {
    await cdp.evaluate(`
      ${PLUGIN}.settings.endpoints = [{ url: "http://127.0.0.1:59998/v1", apiKey: ${JSON.stringify(W15_KEY)}, model: "fake-modell" }];
      await ${PLUGIN}.saveSettings();
      return true;`);
    const klartextDa = readFileSync(dataPfad, "utf8").includes(W15_KEY);
    if (!klartextDa) { unmeasured("Welle 15 — Schlüsselbund: nach dem Auflösen steht kein Schlüssel mehr in data.json", "Vorbedingung (Klartext in data.json) nicht herzustellen (gilt auch für die zwei Folgepunkte)"); return; }
    const eps = await cdp.evaluate<Array<{ apiKey?: string }>>(`
      const r = await ${PLUGIN}.effectiveEndpoints();
      await new Promise((ok) => setTimeout(ok, 800));
      return r;`);
    const disk = readFileSync(dataPfad, "utf8");
    const gespeichert = JSON.parse(disk) as { endpoints?: Array<{ apiKey?: string; secretId?: string }> };
    secretId = gespeichert.endpoints?.[0]?.secretId ?? "";
    record("Welle 15 — Schlüsselbund: nach dem Auflösen steht kein Schlüssel mehr in data.json",
      !disk.includes(W15_KEY) && gespeichert.endpoints?.[0]?.apiKey === undefined && secretId !== "",
      `Klartext in data.json: ${disk.includes(W15_KEY) ? "JA" : "nein"} · apiKey-Feld: ${gespeichert.endpoints?.[0]?.apiKey === undefined ? "weg" : "da"} · secretId: ${secretId || "FEHLT"}`);
    const imBund = secretId === "" ? null : await cdp.evaluate<string | null>(`return app.secretStorage.getSecret(${JSON.stringify(secretId)});`);
    record("Welle 15 — Schlüsselbund: der Schlüssel liegt im Schlüsselbund", imBund === W15_KEY, imBund === W15_KEY ? "getSecret liefert den Wert" : `getSecret: ${String(imBund)}`);
    record("Welle 15 — Schlüsselbund: der Lauf bekommt den Schlüssel von dort (nur im Speicher)", eps[0]?.apiKey === W15_KEY,
      eps[0]?.apiKey === W15_KEY ? "effectiveEndpoints trägt apiKey" : `apiKey: ${String(eps[0]?.apiKey)}`);
  } finally {
    await cdp.evaluate(`
      ${secretId ? `app.secretStorage.setSecret(${JSON.stringify(secretId)}, "");` : ""}
      ${PLUGIN}.settings.endpoints = ${JSON.stringify(vorher)};
      await ${PLUGIN}.saveSettings();
      return true;`).catch(() => undefined);
  }
}

/** Punkte 2–4: drei echte Läufe gegen einen Fake-Endpunkt.
 *  (a) JSON-Schema: PEM und Bearer-Token in der Quellnotiz gehen als Platzhalter über den Draht, kommen als
 *      Originale in die Notiz (PEM JSON-maskiert und wieder gültig).
 *  (b) Markdown-Schema (briefing-v1): dasselbe, aber das PEM wörtlich mit Zeilenumbrüchen.
 *  (c) 401 mit dem Schlüssel im Body: weder run.md noch state.json tragen ihn (Schwärzung kennt den Schlüssel aus dem
 *      Schlüsselbund), der Server sah ihn im Authorization-Kopf. */
async function w15Laeufe(cdp: Cdp): Promise<void> {
  const root = await cdp.evaluate<string>(`return ${PLUGIN}.settings.crewRoot.replace(/\\/+$/, "");`);
  const ordner = "zz-w15-ordner";
  const agentPfad = `${root}/agents/zz-w15-agent.md`;
  const vorher = await cdp.evaluate<unknown>(`return JSON.parse(JSON.stringify(${PLUGIN}.settings.endpoints));`);
  const aufraeumen: string[] = [agentPfad];
  const lauf = async (id: string, srv: W15Server, teamZeilen: string[]): Promise<{ runDir: string; info: { runId: string; status: string } | null }> => {
    const teamPfad = `${root}/teams/${id}.md`;
    aufraeumen.push(teamPfad);
    await cdp.evaluate(`
      for (const d of [${JSON.stringify(root)}, ${JSON.stringify(root + "/teams")}, ${JSON.stringify(root + "/agents")}, ${JSON.stringify(ordner)}]) {
        if (!app.vault.getAbstractFileByPath(d)) await app.vault.createFolder(d);
      }
      ${PLUGIN}.settings.endpoints = [{ url: "http://127.0.0.1:${srv.port}/v1", model: "fake-modell" }];
      await app.vault.create(${JSON.stringify(teamPfad)}, ${JSON.stringify(teamZeilen.join("\n"))});
      return true;`);
    // Team und Persona stehen erst im metadataCache, wenn der Orchestrator sie lesen kann (Baseline: Welle 8 lief ohne dieses Warten rot).
    await wartetAuf(cdp, `app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(${JSON.stringify(teamPfad)}))?.frontmatter && app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(${JSON.stringify(agentPfad)}))?.frontmatter`, 8000);
    await cdp.evaluate(`await ${PLUGIN}.refreshTeams?.(); delete ${PLUGIN}.lastRuns[${JSON.stringify(id)}]; ${PLUGIN}.runCrew(${JSON.stringify(id)}); return true;`);
    const fertig = await wartetAuf(cdp, `${PLUGIN}.lastRuns[${JSON.stringify(id)}]`, 20000);
    if (!fertig) return { runDir: "", info: null };
    const info = await cdp.evaluate<{ runId: string; status: string }>(`return ${PLUGIN}.lastRuns[${JSON.stringify(id)}];`);
    aufraeumen.push(`${root}/runs/${info.runId}`);
    return { runDir: `${root}/runs/${info.runId}`, info };
  };
  const kopf = (id: string, name: string, schema: string[], extra: string[]): string[] => ["---", "crew-kind: team", `name: ${name}`, "version: 1", "description: Smoke", "trigger: manual",
    "limits:", "  max_writes: 3", "write_scope:", `  - "${ordner}/**/*.md"`, "tasks:",
    "  - id: collect", "    kind: collector", "    collector: tasknotes.query", "    params:", `      folder: ${ordner}`, "      include_content: true",
    "  - id: analyse", "    kind: llm", "    agent: zz-w15-agent", "    inputs: [collect]", "    instruction: Schreibe die Werte der Notiz heraus.",
    ...schema, "    on_error: abort", "  - id: apply", "    kind: actions", "    inputs: [analyse]", ...extra, "---", id, ""];
  try {
    await cdp.evaluate(`
      for (const d of [${JSON.stringify(root)}, ${JSON.stringify(root + "/teams")}, ${JSON.stringify(root + "/agents")}, ${JSON.stringify(ordner)}]) {
        if (!app.vault.getAbstractFileByPath(d)) await app.vault.createFolder(d);
      }
      await app.vault.adapter.write(${JSON.stringify(agentPfad)}, ${JSON.stringify(["---", "crew-kind: agent", "name: ZZ W15", "---", "Du bist ein Test.", ""].join("\n"))});
      await app.vault.adapter.write(${JSON.stringify(`${ordner}/a.md`)}, ${JSON.stringify(`Notiz mit Geheimnissen.\n\n${W15_PEM}\n\nAuthorization: Bearer ${W15_BEARER}\n`)});
      return true;`);
    aufraeumen.push(`${ordner}/a.md`);

    // (a) JSON-Schema
    const a = await w15Server((body) => {
      const ph = w15Platzhalter(body);
      return { status: 200, content: JSON.stringify({ items: [{ path: `${ordner}/a.md`, set: { pem: ph.pem ?? "FEHLT", token: ph.token ?? "FEHLT" } }] }) };
    });
    try {
      const l = await lauf("zz-w15-json", a, kopf("zz-w15-json", "ZZ W15 json", ["    output:", "      family: frontmatter.set", "      allowed_keys: [pem, token]"],
        ["    allowed_actions: [frontmatter.patch]", "    allowed_keys: [pem, token]"]));
      const body = a.bodies[0] ?? "";
      record("Welle 15 — Schwärzung: PEM und Bearer-Token gehen nicht im Klartext an den Server",
        a.bodies.length >= 1 && !body.includes("BEGIN PRIVATE KEY") && !body.includes("MIIEvQ") && !body.includes(W15_BEARER),
        a.bodies.length === 0 ? "Server sah keine Anfrage (Lauf: " + String(l.info?.status) + ")" : `Platzhalter am Draht: ${JSON.stringify(w15Platzhalter(body))}`);
      const note = await cdp.evaluate<string>(`return await app.vault.adapter.read(${JSON.stringify(`${ordner}/a.md`)});`);
      record("Welle 15 — Wiederherstellung (JSON-Schema): die Notiz trägt PEM und Token im Original, kein Platzhalter",
        l.info?.status === "ok" && note.includes("MIIEvQIBADANBgkqhkiG9w0BAQEFAASC") && note.includes(W15_BEARER) && !note.includes("[redacted-"),
        `Status ${String(l.info?.status)} · PEM ${note.includes("MIIEvQIBADANBgkqhkiG9w0BAQEFAASC") ? "da" : "FEHLT"} · Token ${note.includes(W15_BEARER) ? "da" : "FEHLT"} · Platzhalter ${note.includes("[redacted-") ? "STEHT NOCH DA" : "weg"}`);
    } finally { await a.stub.stop(); }

    // (b) Markdown-Schema — mit frischer Quellnotiz: der Lauf (a) hat PEM und Token in a.md geschrieben, und ein zweiter
    // Lauf über dieselbe Notiz sähe dort zwei verschiedene PEM-Platzhalter (der erste wäre der schon JSON-maskierte Wert).
    await cdp.evaluate(`
      const alt = app.vault.getAbstractFileByPath(${JSON.stringify(`${ordner}/a.md`)});
      if (alt) await app.vault.delete(alt, true);
      await app.vault.adapter.write(${JSON.stringify(`${ordner}/b.md`)}, ${JSON.stringify(`Notiz mit Geheimnissen.\n\n${W15_PEM}\n`)});
      return true;`);
    aufraeumen.push(`${ordner}/b.md`);
    const b = await w15Server((body) => {
      const ph = w15Platzhalter(body);
      return { status: 200, content: `Gefunden:\n\n${ph.pem ?? "FEHLT"}\n` };
    });
    try {
      const l = await lauf("zz-w15-text", b, kopf("zz-w15-text", "ZZ W15 text", ["    output_schema: briefing-v1"],
        ["    allowed_actions: [section.replace]", `    target: "${ordner}/ziel.md"`, "    create_if_missing: true"]));
      aufraeumen.push(`${ordner}/ziel.md`);
      const ziel = await cdp.evaluate<string>(`const f = app.vault.getAbstractFileByPath(${JSON.stringify(`${ordner}/ziel.md`)}); return f ? await app.vault.read(f) : "";`);
      // Das Modell sieht Quellnotizen als JSON-Text im Prompt: ein PEM steht dort mit `\\n` statt echten Zeilenumbrüchen, und dieser
      // Wortlaut ist das „Original", das zurückkommt. Mit dem Modus json käme es ein zweites Mal maskiert (`\\\\n`) in die Notiz.
      const einfach = ziel.includes("-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC");
      const doppelt = ziel.includes("-----BEGIN PRIVATE KEY-----\\\\n");
      record("Welle 15 — Wiederherstellung (Markdown-Schema): das PEM kommt im Wortlaut des Prompts zurück, nicht ein zweites Mal maskiert",
        l.info?.status === "ok" && einfach && !doppelt && !ziel.includes("[redacted-"),
        `Status ${String(l.info?.status)} · ${doppelt ? "DOPPELT maskiert (\\\\n)" : einfach ? "Wortlaut des Prompts (\\n)" : "PEM fehlt"} · Platzhalter ${ziel.includes("[redacted-") ? "STEHT NOCH DA" : "weg"}`);
    } finally { await b.stub.stop(); }

    // (c) 401 mit dem Schlüssel im Body
    const c = await w15Server(() => ({ status: 401, raw: JSON.stringify({ error: { message: `Incorrect API key provided: ${W15_KEY}` } }) }));
    let secretId = "";
    try {
      await cdp.evaluate(`
        ${PLUGIN}.settings.endpoints = [{ url: "http://127.0.0.1:${c.port}/v1", apiKey: ${JSON.stringify(W15_KEY)}, model: "fake-modell" }];
        await ${PLUGIN}.saveSettings();
        return true;`);
      const teamPfad = `${root}/teams/zz-w15-401.md`;
      aufraeumen.push(teamPfad);
      await cdp.evaluate(`
        await app.vault.create(${JSON.stringify(teamPfad)}, ${JSON.stringify(kopf("zz-w15-401", "ZZ W15 401", ["    output:", "      family: frontmatter.set", "      allowed_keys: [pem]"],
          ["    allowed_actions: [frontmatter.patch]", "    allowed_keys: [pem]"]).join("\n"))});
        return true;`);
      await wartetAuf(cdp, `app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(${JSON.stringify(teamPfad)}))?.frontmatter`, 8000);
      await cdp.evaluate(`await ${PLUGIN}.refreshTeams?.(); delete ${PLUGIN}.lastRuns["zz-w15-401"]; ${PLUGIN}.runCrew("zz-w15-401"); return true;`);
      const fertig = await wartetAuf(cdp, `${PLUGIN}.lastRuns["zz-w15-401"]`, 20000);
      secretId = await cdp.evaluate<string>(`return ${PLUGIN}.settings.endpoints[0]?.secretId ?? "";`);
      if (!fertig) { record("Welle 15 — 401-Body: der Schlüssel wird in run.md und state.json maskiert", false, "Lauf endete nicht innerhalb von 20 s"); }
      else {
        const info = await cdp.evaluate<{ runId: string; status: string }>(`return ${PLUGIN}.lastRuns["zz-w15-401"];`);
        const dir = `${root}/runs/${info.runId}`;
        aufraeumen.push(dir);
        const dateien = await cdp.evaluate<Record<string, string>>(`
          const out = {};
          for (const n of ["run.md", "state.json"]) { try { out[n] = await app.vault.adapter.read(${JSON.stringify(dir)} + "/" + n); } catch { out[n] = ""; } }
          return out;`);
        const lecks = Object.entries(dateien).filter(([, t]) => t.includes(W15_KEY)).map(([n]) => n);
        const leer = Object.entries(dateien).filter(([, t]) => t === "").map(([n]) => n);
        record("Welle 15 — 401-Body: der Schlüssel wird in run.md und state.json maskiert",
          lecks.length === 0 && leer.length === 0 && info.status !== "ok" && c.bodies.length >= 1,
          lecks.length > 0 ? `SCHLÜSSEL IN: ${lecks.join(", ")}` : leer.length > 0 ? `nicht gelesen: ${leer.join(", ")}` : `Status ${info.status} · run.md/state.json ohne Schlüssel · Server sah ${c.bodies.length} Anfrage(n)`);
        record("Welle 15 — der Schlüssel kommt aus dem Schlüsselbund an den Draht (Authorization-Kopf)",
          c.auth.includes(`Bearer ${W15_KEY}`), `Kopf am Server: ${c.auth[0] === undefined ? "keiner" : c.auth[0].replace(W15_KEY, "<Schlüssel>")}`);
      }
    } finally {
      await c.stub.stop();
      if (secretId) await cdp.evaluate(`app.secretStorage.setSecret(${JSON.stringify(secretId)}, ""); return true;`).catch(() => undefined);
    }
  } finally {
    await cdp.evaluate(`
      for (const p of ${JSON.stringify(aufraeumen)}) {
        const f = app.vault.getAbstractFileByPath(p);
        if (f) await app.vault.delete(f, true);
      }
      for (const id of ["zz-w15-json", "zz-w15-text", "zz-w15-401"]) delete ${PLUGIN}.lastRuns[id];
      ${PLUGIN}.settings.endpoints = ${JSON.stringify(vorher)};
      await ${PLUGIN}.saveSettings();
      return true;`).catch(() => undefined);
  }
}

async function abschnittWelle15(cdp: Cdp, dataPfad: string): Promise<void> {
  try {
    await w15Schluesselbund(cdp, dataPfad);
    await w15Laeufe(cdp);
    record("Welle 15 — Abschnitt lief bis zum Ende", true, "kein Abbruch");
  } catch (e) {
    if (e instanceof AbbruchAusnahme || istAbgebrochen()) throw e;   // ein Abbruch ist kein Befund und wird nicht als „rot“ verbucht
    record("Welle 15 — Abschnitt lief bis zum Ende", false, `abgebrochen: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** V-a bis V-f (Welle 27, Variante B; V-g und V-h stehen unten in `modelleLetzterLauf`): das Lauf-Panel zeigt je Crew, welches Modell und welche Denkstufe jeder Agent bekommt — nur lesend. Das Panel pingt
 *  nie, also sagt die Anzeige zweistufig, was sie weiß: der Wunsch der Persona (gilt, wenn der aktive Endpunkt es führt), sonst das Modell der Endpunkt-Zeile.
 *  Gemessen wird am echten Panel mit den echten Beispiel-Crews (ihre Personas setzen `thinking: off`) und einer eigenen Crew mit und ohne `model:`. Alles, was der
 *  Abschnitt anlegt, räumt er im `finally` weg; die Endpunkt-Zeile steht nur im Speicher auf einem Smoke-Modell. */
async function abschnittModelle(cdp: Cdp): Promise<void> {
  try {
    await modelleMessungen(cdp);
    await modelleLetzterLauf(cdp);
    record(P_V_ENDE, true, "kein Abbruch");
  } catch (e) {
    if (e instanceof AbbruchAusnahme || istAbgebrochen()) throw e;
    record(P_V_ENDE, false, `abgebrochen: ${e instanceof Error ? e.message : String(e)}`);
  }
}

async function modelleMessungen(cdp: Cdp): Promise<void> {
  const P = JSON.stringify(PLUGIN_ID);
  const alle = [P_V_A, P_V_B, P_V_C, P_V_D, P_V_E, P_V_F] as const;
  const root = await cdp.evaluate<string>(`return app.plugins.plugins[${P}].settings.crewRoot;`);
  if (!root) { for (const n of alle) unmeasured(n, "crewRoot nicht lesbar"); return; }
  const ZEILE = "zeilen-modell-smoke";
  const WUNSCH = "wunsch-modell-smoke";
  const pfade = { wunsch: `${root}/agents/zz-smoke-wunsch.md`, ohne: `${root}/agents/zz-smoke-ohne.md`, team: `${root}/teams/zz-smoke-modelle.md` };
  const team = [
    // review: false ist seit 773c9ef Pflicht für Crews mit note.create; ohne die Zeile lehnte der Parser die Crew ab, die Zeile trug keinen Modell-Block (V-b leer, V-e brach ab).
    "---", "crew-kind: team", "name: ZZ Smoke Modelle", "version: 1", "description: smoke", "trigger: manual", "review: false", "limits:", "  max_writes: 1",
    "write_scope:", '  - "zz-smoke/**/*.md"', "tasks:", "  - id: lies", "    kind: collector", "    collector: vault.list", "    params:", "      folder: zz-smoke",
    "  - id: erste", "    kind: llm", "    agent: zz-smoke-wunsch", "    inputs: [lies]", "    instruction: x", "    output_schema: briefing-v1", "    on_error: abort",
    "  - id: zweite", "    kind: llm", "    agent: zz-smoke-ohne", "    inputs: [erste]", "    instruction: y", "    output_schema: briefing-v1", "    on_error: abort",
    "  - id: schreiben", "    kind: actions", "    inputs: [zweite]", "    allowed_actions: [note.create]", "---", "ZZ Smoke Modelle", "",
  ].join("\n");
  const agent = (name: string, kopf: string[]) => ["---", "crew-kind: agent", `name: ${name}`, ...kopf, "---", "Du bist ein Smoke-Agent.", ""].join("\n");
  const schreibe = (pfad: string, inhalt: string) => cdp.evaluate<string>(`
    try {
      const ordner = ${JSON.stringify(pfad)}.split("/").slice(0, -1).join("/");
      if (ordner && !app.vault.getAbstractFileByPath(ordner)) await app.vault.createFolder(ordner);
      if (!app.vault.getAbstractFileByPath(${JSON.stringify(pfad)})) await app.vault.create(${JSON.stringify(pfad)}, ${JSON.stringify(inhalt)});
      return "ok";
    } catch (e) { return e && e.message ? e.message : String(e); }
  `);
  const vorher = await cdp.evaluate<string[]>(`return app.vault.getMarkdownFiles().map((f) => f.path).filter((p) => p.startsWith(${JSON.stringify(root + "/")}));`);
  await cdp.evaluate(`
    const p = app.plugins.plugins[${P}];
    window.__vcModelleVorher = JSON.parse(JSON.stringify(p.settings.endpoints));
    p.settings.endpoints = [{ url: "http://127.0.0.1:59999/v1", model: ${JSON.stringify(ZEILE)} }];
    return true;
  `);
  const groesse = await cdp.evaluate<number | null>(`const s = app.workspace.rightSplit; return s && s.getSize ? s.getSize() : null;`);
  try {
    await cdp.evaluate(`await app.commands.executeCommandById("${PLUGIN_ID}:open-crews-panel"); return true;`);
    if (!await wartetAuf(cdp, PANEL)) { for (const n of alle) unmeasured(n, "Panel-Blatt erschien nicht"); return; }
    // Der Lauf davor lässt die Ergebnis-Karte stehen (Zustand „done“): zurück in den Leerlauf und auf den Crews-Tab, sonst gibt es keine Liste.
    await cdp.evaluate(`
      ${PANEL}.querySelector(".vault-crews-back")?.click();
      const tab = ${PANEL}.querySelector(".okit-hub-tab");
      if (tab && tab.getAttribute("aria-selected") !== "true") tab.click();
      return true;
    `);
    await cdp.evaluate(`app.plugins.plugins[${P}].installExamples(); return true;`);
    for (const [pfad, inhalt] of [
      [pfade.wunsch, agent("ZZ Wunsch", [`model: ${WUNSCH}`, "thinking: auto"])],
      [pfade.ohne, agent("ZZ Ohne", ["thinking: on"])],
      [pfade.team, team],
    ] as const) {
      const r = await schreibe(pfad, inhalt);
      if (r !== "ok") { for (const n of alle) unmeasured(n, `Testdatei „${pfad}“ liess sich nicht anlegen: ${r}`); return; }
    }
    // Die Liste kennt die Crews erst nach dem Neulesen (entprellt); die Agenten-Dateien müssen beim Parsen des Teams schon da sein.
    const da = await wartetAuf(cdp,
      `[...${PANEL}.querySelectorAll(".vault-crews-team-name")].some((n) => n.textContent.includes("ZZ Smoke Modelle")) && ${PANEL}.querySelectorAll(".vault-crews-team-models").length >= 5`,
      12000);
    const zeilen = await cdp.evaluate<Array<{ name: string; lines: string[]; controls: number; links: number; heading: string }>>(`
      return [...${PANEL}.querySelectorAll(".vault-crews-team-row")].map((row) => {
        const block = row.querySelector(".vault-crews-team-models");
        return {
          name: row.querySelector(".vault-crews-team-name")?.textContent ?? "",
          lines: block ? [...block.querySelectorAll("li")].map((li) => li.textContent) : [],
          controls: block ? block.querySelectorAll("select, input, textarea, button").length : -1,
          links: block ? block.querySelectorAll("a").length : -1,
          heading: block?.querySelector("summary")?.textContent ?? "",
        };
      });
    `);
    const mit = (n: string) => zeilen.find((z) => z.name.includes(n));
    if (!da) {
      for (const n of alle) unmeasured(n, `Crews standen nach 12 s nicht im Panel (gesehen: ${JSON.stringify(zeilen.map((z) => z.name))})`);
      return;
    }

    // V-a: die vier Beispiel-Crews
    const beispiele = ["Task triage", "Daily briefing", "Note tagger", "Maturity tagger"].map((n) => ({ n, z: mit(n) }));
    const va = beispiele.every(({ z }) => z !== undefined && z.lines.length > 0 && z.lines.every((l) => l.includes("thinking off") && l.includes(`${ZEILE} — the endpoint row's model`)));
    record(P_V_A, va, beispiele.map(({ n, z }) => `${n}: ${z ? JSON.stringify(z.lines) : "keine Zeile"}`).join(" · "));

    // V-b: eigene Crew, mit und ohne Persona-Modell
    const z = mit("ZZ Smoke Modelle");
    const l0 = z?.lines[0] ?? "";
    const l1 = z?.lines[1] ?? "";
    record(P_V_B,
      z !== undefined && z.lines.length === 2
        && l0.includes(`${WUNSCH} if the active endpoint has it, otherwise ${ZEILE} (endpoint row)`) && l0.includes("thinking auto")
        && l1.includes(`${ZEILE} — the endpoint row's model`) && l1.includes("thinking on") && !l1.includes(WUNSCH),
      `Zeilen: ${JSON.stringify(z?.lines)}`);

    // V-c: nur lesend
    const blocks = zeilen.filter((r) => r.controls >= 0);
    record(P_V_C, blocks.length >= 5 && blocks.every((r) => r.controls === 0 && r.links === 1),
      `${blocks.length} Blöcke, Schalter je Block: ${JSON.stringify(blocks.map((r) => r.controls))}, Links je Block: ${JSON.stringify(blocks.map((r) => r.links))}`);

    // V-d: schmale Sidebar, alle Blöcke offen
    const d = await cdp.evaluate<{ ok: boolean; ueber: number; breite: number; offen: number }>(`
      const split = app.workspace.rightSplit;
      if (split.setSize) split.setSize(240);
      await new Promise((r) => setTimeout(r, 600));
      const blocks = [...${PANEL}.querySelectorAll(".vault-crews-team-models")];
      blocks.forEach((b) => { b.open = true; });
      await new Promise((r) => setTimeout(r, 300));
      let ueber = 0;
      for (const b of blocks) {
        const row = b.closest(".vault-crews-team-row").getBoundingClientRect();
        for (const el of b.querySelectorAll("li, a, summary")) { if (el.getBoundingClientRect().right > row.right + 1) ueber += 1; }
        if (b.scrollWidth > b.clientWidth + 1) ueber += 1;
      }
      blocks.forEach((b) => { b.open = false; });
      return { ok: ueber === 0 && blocks.length > 0, ueber, breite: Math.round(${PANEL}.getBoundingClientRect().width), offen: blocks.length };
    `);
    record(P_V_D, d.ok, `Panel ${d.breite} px breit, ${d.offen} Blöcke geöffnet, ${d.ueber} Element(e) über dem Rand`);
    if (groesse !== null) await cdp.evaluate(`const s = app.workspace.rightSplit; if (s.setSize) s.setSize(${groesse}); return true;`);

    // V-e: Aufklapp-Zustand übersteht ein Neuzeichnen
    const e = await cdp.evaluate<{ offen: boolean; andereZu: boolean }>(`
      const lies = (name) => [...${PANEL}.querySelectorAll(".vault-crews-team-row")].find((r) => r.querySelector(".vault-crews-team-name")?.textContent.includes(name))?.querySelector(".vault-crews-team-models");
      const mein = lies("ZZ Smoke Modelle");
      if (!mein) return { offen: false, andereZu: lies("Task triage")?.open === false };
      mein.open = true;
      await new Promise((r) => setTimeout(r, 200));
      const leaf = app.workspace.getLeavesOfType("vault-crews-panel")[0];
      leaf.view.refreshFromVault();
      await new Promise((r) => setTimeout(r, 400));
      return { offen: lies("ZZ Smoke Modelle")?.open === true, andereZu: lies("Task triage")?.open === false };
    `);
    record(P_V_E, e.offen && e.andereZu, `nach refreshFromVault: die geöffnete Crew ist ${e.offen ? "offen" : "ZU"}, eine andere ${e.andereZu ? "zu" : "OFFEN"}`);

    // V-f: der Link
    await cdp.evaluate(`${PANEL}.querySelector(".vault-crews-team-models-settings").click(); return true;`);
    const f = await wartetAuf(cdp, `app.setting && app.setting.activeTab && app.setting.activeTab.id === ${P}`, 5000);
    record(P_V_F, f, f ? `Einstellungs-Tab „${PLUGIN_ID}“ ist aktiv` : "der Einstellungs-Tab dieses Plugins wurde nicht geöffnet");
    await schliesseEinstellungen(cdp).catch(() => undefined);
  } finally {
    await cdp.evaluate(`
      const p = app.plugins.plugins[${P}];
      if (window.__vcModelleVorher) { p.settings.endpoints = window.__vcModelleVorher; delete window.__vcModelleVorher; }
      const vorher = new Set(${JSON.stringify(vorher)});
      const neu = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(${JSON.stringify(root + "/")}) && !vorher.has(f.path));
      for (const f of neu) await app.vault.delete(f, true);
      return neu.length;
    `).catch(() => undefined);
    if (groesse !== null) await cdp.evaluate(`const s = app.workspace.rightSplit; if (s.setSize) s.setSize(${groesse}); return true;`).catch(() => undefined);
  }
}

/** V-g und V-h (Welle 28): das Modell des letzten Laufs in der Modellanzeige. Eine eigene Crew läuft gegen einen Stub mit zwei Modellen; die Persona wünscht das
 *  zweite, die Endpunkt-Zeile steht auf dem ersten. Gemessen wird **am Draht** (`model` der Chat-Anfrage am Stub), nicht an der Anzeige: die Zeile „zuletzt
 *  benutzt“ muss genau das nennen, was der Stub gesehen hat. Der Stub kennt keinen Alias, `rec.model` und das gesendete Modell fallen hier zusammen. V-h misst
 *  vor dem Lauf, dass die Zeile fehlt (der Block steht dann schon da, sonst wäre „fehlt“ leer wahr). */
async function modelleLetzterLauf(cdp: Cdp): Promise<void> {
  const P = JSON.stringify(PLUGIN_ID);
  const root = await cdp.evaluate<string>(`return ${PLUGIN}.settings.crewRoot.replace(/\\/+$/, "");`);
  if (!root) { unmeasured(P_V_G, "crewRoot nicht lesbar"); unmeasured(P_V_H, "crewRoot nicht lesbar"); return; }
  const id = "zz-smoke-letzter";
  const ordner = "zz-smoke-letzter-ordner";
  const ZEILE = "zeilen-modell-letzter";
  const WUNSCH = "wunsch-modell-letzter";
  const stub = await startLlmStub({ models: [ZEILE, WUNSCH], standard: '{"items":[]}' });
  const teamPfad = `${root}/teams/${id}.md`;
  const agentPfad = `${root}/agents/zz-smoke-letzter-agent.md`;
  const notePfad = `${ordner}/a.md`;
  const team = ["---", "crew-kind: team", "name: ZZ Smoke Letzter", "version: 1", "description: Smoke", "trigger: manual",
    "limits:", "  max_writes: 1", "write_scope:", `  - "${ordner}/**/*.md"`, "tasks:",
    "  - id: collect", "    kind: collector", "    collector: vault.list", "    params:", `      folder: ${ordner}`,
    "  - id: analyse", "    kind: llm", "    agent: zz-smoke-letzter-agent", "    inputs: [collect]", "    instruction: Tue nichts.",
    "    output_schema: triage-v1", "    on_error: abort",
    "  - id: apply", "    kind: actions", "    inputs: [analyse]", "    allowed_actions: [frontmatter.patch]", "    allowed_keys: [priority]",
    "---", "Smoke", ""].join("\n");
  const agent = ["---", "crew-kind: agent", "name: ZZ Letzter", `model: ${WUNSCH}`, "---", "Du bist ein Test.", ""].join("\n");
  const saved = await cdp.evaluate<unknown>(`return JSON.parse(JSON.stringify(${PLUGIN}.settings.endpoints));`);
  const groesse = await cdp.evaluate<number | null>(`const s = app.workspace.rightSplit; return s && s.getSize ? s.getSize() : null;`);
  let runDir = "";
  const zeile = (name: string) => `[...${PANEL}.querySelectorAll(".vault-crews-team-row")].find((r) => r.querySelector(".vault-crews-team-name")?.textContent.includes(${JSON.stringify(name)}))`;
  try {
    await cdp.evaluate(`
      for (const d of [${JSON.stringify(root)}, ${JSON.stringify(root + "/teams")}, ${JSON.stringify(root + "/agents")}, ${JSON.stringify(ordner)}]) {
        if (!app.vault.getAbstractFileByPath(d)) await app.vault.createFolder(d);
      }
      await app.vault.create(${JSON.stringify(notePfad)}, "---\\npriority: x\\n---\\nInhalt\\n");
      await app.vault.create(${JSON.stringify(agentPfad)}, ${JSON.stringify(agent)});
      await app.vault.create(${JSON.stringify(teamPfad)}, ${JSON.stringify(team)});
      ${PLUGIN}.settings.endpoints = [{ url: ${JSON.stringify(stub.urlV1)}, model: ${JSON.stringify(ZEILE)} }];
      delete ${PLUGIN}.lastRuns[${JSON.stringify(id)}];
      await ${PLUGIN}.refreshTeams?.();
      return true;
    `);
    // Der Orchestrator liest Team und Persona aus dem metadataCache, der mit Verzug nachzieht (siehe Welle 8): erst starten, wenn beide da sind.
    await wartetAuf(cdp, `app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(${JSON.stringify(teamPfad)}))?.frontmatter && app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(${JSON.stringify(agentPfad)}))?.frontmatter`, 10000);
    await cdp.evaluate(`await app.commands.executeCommandById("${PLUGIN_ID}:open-crews-panel"); return true;`);
    if (!await wartetAuf(cdp, PANEL)) { unmeasured(P_V_G, "Panel-Blatt erschien nicht"); unmeasured(P_V_H, "Panel-Blatt erschien nicht"); return; }
    const zumLeerlauf = `
      ${PANEL}.querySelector(".vault-crews-back")?.click();
      const tab = ${PANEL}.querySelector(".okit-hub-tab");
      if (tab && tab.getAttribute("aria-selected") !== "true") tab.click();
      app.workspace.getLeavesOfType("vault-crews-panel")[0]?.view.refreshFromVault();
      return true;`;
    await cdp.evaluate(zumLeerlauf);
    const da = await wartetAuf(cdp, `(${zeile("ZZ Smoke Letzter")})?.querySelector(".vault-crews-team-models li")`, 12000);
    if (!da) { unmeasured(P_V_G, "die Crew stand nach 12 s nicht mit Modellzeile im Panel"); unmeasured(P_V_H, "die Crew stand nach 12 s nicht mit Modellzeile im Panel"); return; }

    // V-h: vor dem ersten Lauf — der Block steht (mindestens die Zeile der Persona), „zuletzt benutzt“ fehlt
    const vor = await cdp.evaluate<{ zeilen: number; letzte: number }>(`
      const r = ${zeile("ZZ Smoke Letzter")};
      return { zeilen: r.querySelectorAll(".vault-crews-team-models li").length, letzte: r.querySelectorAll(".vault-crews-team-models-last").length };`);
    const hVor = vor.zeilen >= 1 && vor.letzte === 0;

    await cdp.evaluate(`${PLUGIN}.runCrew(${JSON.stringify(id)}); return true;`);
    const fertig = await wartetAuf(cdp, `${PLUGIN}.lastRuns[${JSON.stringify(id)}] && ${PLUGIN}.queue.isBusy() === false`, 20000);
    if (!fertig) { unmeasured(P_V_G, "der Lauf endete nach 20 s nicht"); record(P_V_H, false, `vor dem Lauf: ${vor.zeilen} Zeile(n), ${vor.letzte} „zuletzt benutzt“ — Gegenprobe nach dem Lauf nicht messbar (Lauf endete nicht)`); return; }
    const info = await cdp.evaluate<{ runId: string; status: string }>(`return ${PLUGIN}.lastRuns[${JSON.stringify(id)}];`);
    runDir = `${root}/runs/${info.runId}`;
    await cdp.evaluate(zumLeerlauf);
    await wartetAuf(cdp, `(${zeile("ZZ Smoke Letzter")})?.querySelector(".vault-crews-team-models-last")`, 8000);
    const nach = await cdp.evaluate<{ letzte: string[]; zeilen: number }>(`
      const r = ${zeile("ZZ Smoke Letzter")};
      return { letzte: [...(r?.querySelectorAll(".vault-crews-team-models-last") ?? [])].map((li) => li.textContent), zeilen: r?.querySelectorAll(".vault-crews-team-models li").length ?? 0 };`);

    // Am Draht: das Modell der Chat-Anfrage, nicht das der Anzeige
    const draht = (stub.letzte("chat")?.json as { model?: string } | null)?.model ?? null;
    const erwartet = `Last run: ZZ Letzter (analyse): ${WUNSCH}`;
    const gleich = nach.letzte.length === 1 && nach.letzte[0] === erwartet && draht === WUNSCH;

    // Bei schmaler Panelbreite läuft die längere Zeile nicht über (V-d misst Crews ohne Lauf, diese hier trägt einen)
    const bild = async (suffix: string): Promise<void> => {
      const dir = process.env.SMOKE_SHOT_DIR;
      if (!dir) return;
      const box = await cdp.evaluate<{ x: number; y: number; width: number; height: number }>(`
        const r = ${zeile("ZZ Smoke Letzter")}.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };`);
      writeFileSync(`${dir}/modelle-letzter-lauf-${suffix}.png`, await capture(cdp, box));
    };
    await cdp.evaluate(`${zeile("ZZ Smoke Letzter")}.querySelector(".vault-crews-team-models").open = true; await new Promise((r) => setTimeout(r, 300)); return true;`);
    await bild("breit");
    const schmal = await cdp.evaluate<{ ueber: number; breite: number }>(`
      const split = app.workspace.rightSplit;
      if (split.setSize) split.setSize(240);
      await new Promise((r) => setTimeout(r, 600));
      const r = ${zeile("ZZ Smoke Letzter")};
      const b = r.querySelector(".vault-crews-team-models");
      b.open = true;
      await new Promise((r2) => setTimeout(r2, 300));
      const rand = r.getBoundingClientRect().right;
      let ueber = 0;
      for (const el of b.querySelectorAll("li, a, summary")) { if (el.getBoundingClientRect().right > rand + 1) ueber += 1; }
      if (b.scrollWidth > b.clientWidth + 1) ueber += 1;
      return { ueber, breite: Math.round(${PANEL}.getBoundingClientRect().width) };`);
    await bild("schmal");
    await cdp.evaluate(`${zeile("ZZ Smoke Letzter")}.querySelector(".vault-crews-team-models").open = false; return true;`);
    record(P_V_G, gleich && info.status === "ok" && schmal.ueber === 0,
      `Lauf ${info.status}; Zeile(n) „zuletzt benutzt“: ${JSON.stringify(nach.letzte)}; Draht ${JSON.stringify(draht)} (Wunsch ${WUNSCH}, Zeile ${ZEILE}); Panel ${schmal.breite} px breit, ${schmal.ueber} Element(e) über dem Rand`);
    record(P_V_H, hVor && nach.letzte.length === 1,
      `vor dem Lauf: ${vor.zeilen} Zeile(n), ${vor.letzte} „zuletzt benutzt“; nach dem Lauf: ${nach.letzte.length}`);
  } finally {
    await stub.stop();
    if (groesse !== null) await cdp.evaluate(`const s = app.workspace.rightSplit; if (s.setSize) s.setSize(${groesse}); return true;`).catch(() => undefined);
    await cdp.evaluate(`
      const p = app.plugins.plugins[${P}];
      p.settings.endpoints = ${JSON.stringify(saved)};
      for (const q of [${JSON.stringify(teamPfad)}, ${JSON.stringify(agentPfad)}, ${JSON.stringify(notePfad)}, ${JSON.stringify(ordner)}, ${JSON.stringify(runDir)}]) {
        if (!q) continue;
        const f = app.vault.getAbstractFileByPath(q);
        if (f) await app.vault.delete(f, true);
      }
      delete p.lastRuns[${JSON.stringify(id)}];
      return true;`).catch(() => undefined);
  }
}

// --- Schreib-Fähigkeiten: Verschieben, Neuanlage, Anhängen, per_note, Statusleiste (Schritt 1 „Crew schreibt“) -------------
//
// Gemessen wird, was nur ein echtes Obsidian zeigt: Linknachzug von `fileManager.renameFile`, `processFrontMatter`, Tags im MetadataCache,
// die Namensrichtlinie am echten Dateisystem. Die Punkte „mit Modell“ fahren gegen LM Studio (`--modell`, Standard gemma-4-e4b), alle anderen
// gegen den zentralen Stub (deterministische Antworten). `--nur-schreiben` lässt alle älteren Abschnitte aus (Soll-Liste = nur diese Punkte);
// `--messung <n>` setzt die Zahl der Läufe der Messung (Standard 10, `SMOKE_MESS_DIR` legt das Ergebnis als JSON ab).

const SW_AGENT_ID = "zz-sw-agent";
const SW_AGENT = ["---", "crew-kind: agent", "name: ZZ SW", "temperature: 0.1", "max_tokens: 1536", "thinking: off", "---",
  "Du bist ein nüchterner Test-Agent. Du richtest dich nur nach dem Material und der Aufgabe.", ""].join("\n");

/** Die Beispiele „Eingang“ und „Transkript“ warten seit Welle 50 auf Freigabe; die Abschnitte „Schreiben“ und „API“ messen das direkte Schreiben. */
async function swVorschauSchalter(cdp: Cdp, an: boolean): Promise<void> {
  const root = await swRoot(cdp);
  for (const id of ["sort-inbox", "classify-transcript"]) {
    await cdp.evaluate(`
      const f = app.vault.getAbstractFileByPath(${JSON.stringify(`${root}/teams/${id}.md`)});
      if (f) await app.vault.process(f, (t) => t.replace(/^review: (true|false)$/m, "review: ${an}"));
      return true;`);
  }
  await wartetAuf(cdp, `app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(${JSON.stringify(`${root}/teams/classify-transcript.md`)}))?.frontmatter?.review === ${an}`, 8000);
  await cdp.evaluate(`await ${PLUGIN}.refreshTeams(); return true;`);
}

async function swRoot(cdp: Cdp): Promise<string> {
  return cdp.evaluate<string>(`return ${PLUGIN}.settings.crewRoot.replace(/\\/+$/, "");`);
}

/** Dateien anlegen oder überschreiben, fehlende Ordner entstehen mit. */
async function swSchreibe(cdp: Cdp, dateien: Record<string, string>): Promise<void> {
  await cdp.evaluate(`
    for (const [pfad, inhalt] of Object.entries(${JSON.stringify(dateien)})) {
      const teile = pfad.split("/"); teile.pop();
      let p = "";
      for (const t of teile) { p = p ? p + "/" + t : t; if (!app.vault.getAbstractFileByPath(p)) await app.vault.createFolder(p); }
      const f = app.vault.getAbstractFileByPath(pfad);
      if (f) await app.vault.modify(f, inhalt); else await app.vault.create(pfad, inhalt);
    }
    return true;`);
}

async function swOrdner(cdp: Cdp, ordner: string[]): Promise<void> {
  await cdp.evaluate(`
    for (const o of ${JSON.stringify(ordner)}) if (!app.vault.getAbstractFileByPath(o)) await app.vault.createFolder(o);
    return true;`);
}

/** Löschen (endgültig, nicht Papierkorb); fehlende Pfade sind kein Fehler. */
async function swLoesche(cdp: Cdp, pfade: string[]): Promise<void> {
  await cdp.evaluate(`
    for (const p of ${JSON.stringify(pfade)}) { const f = app.vault.getAbstractFileByPath(p); if (f) await app.vault.delete(f, true); }
    return true;`);
}

async function swLies(cdp: Cdp, pfad: string): Promise<string | null> {
  return cdp.evaluate<string | null>(`const f = app.vault.getAbstractFileByPath(${JSON.stringify(pfad)}); return f && "extension" in f ? await app.vault.read(f) : null;`);
}

async function swCacheBereit(cdp: Cdp, pfade: string[], timeoutMs = 8000): Promise<boolean> {
  return wartetAuf(cdp, `${JSON.stringify(pfade)}.every((p) => { const f = app.vault.getAbstractFileByPath(p); return f && app.metadataCache.getFileCache(f); })`, timeoutMs);
}

/** Team und Agent anlegen, Crew-Liste neu lesen. Liefert den Fehlertext der Crew (`problem`) oder `null`. */
async function swCrew(cdp: Cdp, id: string, team: string, agent: string = SW_AGENT, agentId: string = SW_AGENT_ID): Promise<string | null> {
  const root = await swRoot(cdp);
  await swSchreibe(cdp, { [`${root}/teams/${id}.md`]: team, [`${root}/agents/${agentId}.md`]: agent });
  await swCacheBereit(cdp, [`${root}/teams/${id}.md`, `${root}/agents/${agentId}.md`]);
  await wartetAuf(cdp, `app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(${JSON.stringify(`${root}/teams/${id}.md`)}))?.frontmatter`, 8000);
  await cdp.evaluate(`await ${PLUGIN}.refreshTeams(); return true;`);
  return cdp.evaluate<string | null>(`return ${PLUGIN}.teamCache.find((t) => t.id === ${JSON.stringify(id)})?.problem ?? null;`);
}

function swTeam(opts: { name: string; scope: string[]; tasks: string[]; maxWrites?: number }): string {
  return ["---", "crew-kind: team", `name: ${opts.name}`, "version: 1", "description: Smoke", "trigger: manual", "review: false",
    "limits:", `  max_writes: ${opts.maxWrites ?? 10}`, "write_scope:", ...opts.scope.map((s) => `  - "${s}"`), "tasks:", ...opts.tasks, "---", "Smoke", ""].join("\n");
}

interface SwLauf {
  info: { runId: string; status: string; undoable: boolean; writes: number; errorKind: string | null } | null;
  state: { llmCalls: number; status: string; errorKind: string | null; tasks: { taskId: string; kind: string; status: string; error?: { kind: string; message: string } | null; notes?: { path: string; status: string; reason: string | null }[]; outcomes: { action: { type: string; path: string; to?: string }; result: string; reason: string | null }[]; valueNotes?: string[] }[] } | null;
  runMd: string;
  dateien: string[];
  notice: string;
}

/** Einen Lauf starten (nicht awaiten: ein Lauf dauert länger als die 30 s eines `Cdp.send`) und auf `lastRuns` warten. */
async function swLauf(cdp: Cdp, id: string, maxMs = 120_000, waehrend?: () => Promise<void>): Promise<SwLauf> {
  const root = await swRoot(cdp);
  await clearNotices(cdp);
  await cdp.evaluate(`delete ${PLUGIN}.lastRuns[${JSON.stringify(id)}]; ${PLUGIN}.runCrew(${JSON.stringify(id)}); return true;`);
  if (waehrend) await waehrend();
  const info = await pollUntil<NonNullable<SwLauf["info"]>>(cdp, `return ${PLUGIN}.lastRuns[${JSON.stringify(id)}] ?? null;`, maxMs, 500);
  const notice = await notices(cdp);
  if (!info) {
    const aktiv = await cdp.evaluate<string>(`return JSON.stringify({ laeuft: ${PLUGIN}.queue.isBusy(), lastRuns: Object.keys(${PLUGIN}.lastRuns), problem: ${PLUGIN}.teamCache.find((t) => t.id === ${JSON.stringify(id)})?.problem ?? null });`);
    console.log(`  (kein Lauf-Ergebnis für ${id} nach ${maxMs} ms: Notices „${swKurz(notice, 200)}" · ${aktiv})`);
    return { info: null, state: null, runMd: "", dateien: [], notice: `${notice} ${aktiv}` };
  }
  const dir = `${root}/runs/${info.runId}`;
  const gelesen = await cdp.evaluate<{ state: string | null; runMd: string; dateien: string[] }>(`
    const a = app.vault.adapter;
    const lies = async (p) => (await a.exists(p)) ? await a.read(p) : null;
    const l = (await a.exists(${JSON.stringify(dir)})) ? await a.list(${JSON.stringify(dir)}) : { files: [] };
    const art = (await a.exists(${JSON.stringify(`${dir}/artifacts`)})) ? (await a.list(${JSON.stringify(`${dir}/artifacts`)})).files : [];
    return { state: await lies(${JSON.stringify(`${dir}/state.json`)}), runMd: (await lies(${JSON.stringify(`${dir}/run.md`)})) ?? "", dateien: [...l.files, ...art] };`);
  return { info, state: gelesen.state ? JSON.parse(gelesen.state) : null, runMd: gelesen.runMd, dateien: gelesen.dateien, notice };
}

interface SwZeile { name: string; haken: boolean | null; desc: string }
interface SwUndo { dialog: string; notice: string; undoable: boolean | null; geklickt: boolean; zeilen: SwZeile[] }

/** Rückgängig über den echten Weg (Befehl, Bestätigungsdialog, Klick auf den Bestätigen-Knopf). */
async function swRueckgaengig(cdp: Cdp, teamId: string): Promise<SwUndo> {
  await clearNotices(cdp);
  await cdp.evaluate(`${PLUGIN}.undoLastRun(); return true;`);
  const dialog = await pollUntil<string>(cdp, `return document.querySelector(".modal-container .modal-button-container") ? document.querySelector(".modal-container .modal")?.innerText ?? "" : null;`, 10_000, 250);
  if (dialog === null) return { dialog: "", notice: await notices(cdp), undoable: null, geklickt: false, zeilen: [] };
  const zeilen = await cdp.evaluate<SwZeile[]>(`return [...document.querySelectorAll(".modal-container .modal .setting-item")].map((z) => { const t = z.querySelector(".checkbox-container"); return { name: z.querySelector(".setting-item-name")?.textContent ?? "", haken: t ? t.classList.contains("is-enabled") : null, desc: z.querySelector(".setting-item-description")?.textContent ?? "" }; });`);
  const geklickt = await cdp.evaluate<boolean>(`
    const b = [...document.querySelectorAll(".modal-container .modal-button-container button")].find((x) => /^(Restore \\d+ files?|\\d+ Dateien? zurückholen)$/.test(x.textContent.trim()));
    if (!b) return false; b.click(); return true;`);
  if (geklickt) await new Promise((r) => setTimeout(r, 2500));
  return { dialog, notice: await notices(cdp), undoable: await cdp.evaluate<boolean | null>(`return ${PLUGIN}.lastRuns[${JSON.stringify(teamId)}]?.undoable ?? null;`), geklickt, zeilen };
}

async function swSchliesseDialoge(cdp: Cdp): Promise<void> {
  await cdp.evaluate(`for (const m of document.querySelectorAll(".modal-container .modal-close-button")) m.click(); return true;`).catch(() => undefined);
}

function swKurz(s: string, n = 200): string { return s.replace(/\s+/g, " ").slice(0, n); }

/** Wo liegt Dritte.md's Verweis gerade? Auflösung im MetadataCache plus Text der Notiz. */
async function swLinkStand(cdp: Cdp, erwartet: string): Promise<{ aufgeloest: string[]; text: string }> {
  await pollUntil(cdp, `const r = app.metadataCache.resolvedLinks["Dritte.md"] ?? {}; return Object.keys(r).includes(${JSON.stringify(erwartet)}) ? true : null;`, 6000, 250);
  return cdp.evaluate(`return { aufgeloest: Object.keys(app.metadataCache.resolvedLinks["Dritte.md"] ?? {}), text: await app.vault.read(app.vault.getAbstractFileByPath("Dritte.md")) };`);
}

const SW_LINKS_TEAM = (modellFrage: string): string => swTeam({
  name: "ZZ SW Verschieben", scope: ["Inbox/**/*.md", "Ziel/**/*.md"], maxWrites: 3,
  tasks: ["  - id: collect", "    kind: collector", "    collector: vault.read", "    params:", "      paths: [Inbox/a.md]",
    "  - id: file", "    kind: llm", `    agent: ${SW_AGENT_ID}`, "    inputs: [collect]", `    instruction: ${modellFrage}`,
    "    output:", "      family: note.file", "      destinations:", "        - { folder: Ziel, when: \"Every note belongs there\" }", "    on_error: abort",
    "  - id: apply", "    kind: actions", "    inputs: [file]", "    allowed_actions: [note.move]"],
});

async function swLinksVorbereiten(cdp: Cdp): Promise<void> {
  await swLoesche(cdp, ["Inbox", "Ziel", "Dritte.md"]);
  await swSchreibe(cdp, {
    "Inbox/a.md": "# Rechnung Stromanbieter\n\nRechnung Nr. 4711 über 83 Euro, zahlbar bis Monatsende.\n",
    "Dritte.md": "Erster Verweis: [[a]]\nZweiter Verweis: [[Inbox/a]]\n",
  });
  await swOrdner(cdp, ["Ziel"]);
  await swCacheBereit(cdp, ["Inbox/a.md", "Dritte.md"]);
  await pollUntil(cdp, `return (app.metadataCache.resolvedLinks["Dritte.md"] ?? {})["Inbox/a.md"] ? true : null;`, 6000, 250);
}

/** Punkt „Verschieben zieht Links nach“. `antwort` ist der Stub (deterministisch) oder `null` (echtes Modell, bis zu dreimal bei `none`). */
async function swLinks(cdp: Cdp, punkt: Punktname, stub: LlmStub | null): Promise<void> {
  const id = stub ? "zz-sw-links-stub" : "zz-sw-links";
  await swLinksVorbereiten(cdp);
  const vorher = await cdp.evaluate<{ aufgeloest: string[]; text: string }>(`return { aufgeloest: Object.keys(app.metadataCache.resolvedLinks["Dritte.md"] ?? {}), text: await app.vault.read(app.vault.getAbstractFileByPath("Dritte.md")) };`);
  const config = await cdp.evaluate<unknown>(`return app.vault.getConfig("alwaysUpdateLinks");`);
  const problem = await swCrew(cdp, id, SW_LINKS_TEAM(stub ? "Lege die Notiz ab." : "Lege die Notiz in den Ordner Ziel ab; wähle nur none, wenn sie dort sicher nicht hingehört."));
  if (problem) { unmeasured(punkt, `Crew ungültig: ${problem}`); return; }
  let lauf: SwLauf | null = null;
  let versuche = 0;
  for (; versuche < (stub ? 1 : 3);) {
    lauf = await swLauf(cdp, id, 240_000);
    versuche += 1;
    const bewegt = await cdp.evaluate<boolean>(`return Boolean(app.vault.getAbstractFileByPath("Ziel/a.md"));`);
    if (bewegt || !lauf.info) break;
  }
  if (!lauf?.info) { unmeasured(punkt, `kein Lauf-Ergebnis (${swKurz(lauf?.notice ?? "", 120)})`); return; }
  const bewegt = await cdp.evaluate<boolean>(`return Boolean(app.vault.getAbstractFileByPath("Ziel/a.md")) && !app.vault.getAbstractFileByPath("Inbox/a.md");`);
  if (!bewegt) {
    unmeasured(punkt, `Notiz nicht verschoben nach ${versuche} Lauf/Läufen (Status ${lauf.info.status}, ${swKurz(JSON.stringify(lauf.state?.tasks.map((t) => t.outcomes) ?? []), 160)}) — das Modell hat none gewählt oder die Aktion scheiterte`);
    return;
  }
  const nach = await swLinkStand(cdp, "Ziel/a.md");
  const u = await swRueckgaengig(cdp, id);
  const zurueck = await cdp.evaluate<boolean>(`return Boolean(app.vault.getAbstractFileByPath("Inbox/a.md")) && !app.vault.getAbstractFileByPath("Ziel/a.md");`);
  const wieder = await swLinkStand(cdp, "Inbox/a.md");
  const nachOk = nach.aufgeloest.includes("Ziel/a.md") && !nach.aufgeloest.includes("Inbox/a.md");
  const wiederOk = zurueck && wieder.aufgeloest.includes("Inbox/a.md") && !wieder.aufgeloest.includes("Ziel/a.md");
  record(punkt, precondOk(vorher.aufgeloest) && nachOk && wiederOk,
    `alwaysUpdateLinks=${String(config)} · Läufe ${versuche} · Status ${lauf.info.status} · vorher ${vorher.aufgeloest.join(",")} · nach dem Lauf ${nach.aufgeloest.join(",")} Text „${swKurz(nach.text, 90)}" · `
    + `nach Rückgängig ${wieder.aufgeloest.join(",")} Text „${swKurz(wieder.text, 90)}" (Notiz zurück: ${String(zurueck)}) · Dialog „${swKurz(u.dialog, 140)}" · Notice „${swKurz(u.notice, 80)}"`);
}
function precondOk(aufgeloest: string[]): boolean { return aufgeloest.includes("Inbox/a.md"); }

/** Gegenprobe: bei ausgeschaltetem „Automatically update internal links“ fragt Obsidian beim Verschieben per Dialog („Update links“), und ein Lauf würde auf den Klick
 *  warten (gemessen in Task 11). Seit der Preflight-Prüfung verweigert das Plugin eine Crew mit `note.move` vorab: erwartet ist ein Lauf `refused`/`links_not_followed`,
 *  kein Dialog, keine Sperre, keine verschobene Notiz, kein hängender Lauf (`queue.isBusy()` falsch). Zum Schluss, mit der Einstellung wieder an, läuft dieselbe Crew durch
 *  (die Verweigerung hinterlässt nichts, das den nächsten Lauf aufhält). „Always update“ wird nie geklickt (es änderte die Einstellung des Vaults). */
async function swLinksAus(cdp: Cdp): Promise<void> {
  const alt = await cdp.evaluate<unknown>(`return app.vault.getConfig("alwaysUpdateLinks");`);
  const id = "zz-sw-links-stub";
  try {
    await swLinksVorbereiten(cdp);
    const problem = await swCrew(cdp, id, SW_LINKS_TEAM("Lege die Notiz ab."));
    if (problem) { unmeasured(P_SW_LINKS_AUS, `Crew ungültig: ${problem}`); return; }
    await cdp.evaluate(`app.vault.setConfig("alwaysUpdateLinks", false); return true;`);
    const lauf = await swLauf(cdp, id, 30_000);
    if (!lauf.info) { unmeasured(P_SW_LINKS_AUS, `kein Lauf-Ergebnis nach 30 s (der Lauf hängt?): ${swKurz(lauf.notice, 200)}`); return; }
    const dialog = await cdp.evaluate<string>(`const m = [...document.querySelectorAll(".modal-container .modal")].find((x) => /Update links/i.test(x.innerText)); return m ? m.innerText.replace(/\\s+/g, " ") : "";`);
    const stand = await cdp.evaluate<{ aktiv: boolean; unberuehrt: boolean; sperre: boolean }>(`
      const root = ${PLUGIN}.settings.crewRoot.replace(/\\/+$/, "");
      return { aktiv: ${PLUGIN}.queue.isBusy() === true,
        unberuehrt: Boolean(app.vault.getAbstractFileByPath("Inbox/a.md")) && !app.vault.getAbstractFileByPath("Ziel/a.md"),
        sperre: (await app.vault.adapter.exists(root + "/runs/run-lock.json")) ? JSON.parse(await app.vault.adapter.read(root + "/runs/run-lock.json")).active === true : false };`);
    const verweigert = lauf.info.status === "refused" && lauf.info.errorKind === "links_not_followed" && lauf.info.writes === 0;
    const meldung = /Automatically update internal links/.test(lauf.notice);
    // Einstellung wieder an: dieselbe Crew läuft jetzt durch und verschiebt.
    await cdp.evaluate(`app.vault.setConfig("alwaysUpdateLinks", true); return true;`);
    const danach = await swLauf(cdp, id, 60_000);
    const bewegt = await cdp.evaluate<boolean>(`return Boolean(app.vault.getAbstractFileByPath("Ziel/a.md")) && !app.vault.getAbstractFileByPath("Inbox/a.md");`);
    if (danach.info?.undoable) await swRueckgaengig(cdp, id);
    const ok = verweigert && meldung && dialog === "" && !stand.aktiv && stand.unberuehrt && !stand.sperre && danach.info?.status === "ok" && bewegt;
    record(P_SW_LINKS_AUS, ok,
      `alwaysUpdateLinks=false (vorher ${String(alt)}) · Lauf ${lauf.info.status}/${String(lauf.info.errorKind)}, ${lauf.info.writes} Schreibvorgänge · Dialog „${swKurz(dialog, 80)}" · runActive ${String(stand.aktiv)} · Notiz unberührt ${String(stand.unberuehrt)} · Sperre aktiv ${String(stand.sperre)} · `
      + `Notice „${swKurz(lauf.notice, 220)}" · danach mit Einstellung an: Lauf ${danach.info?.status ?? "kein Ergebnis"}, verschoben ${String(bewegt)}`);
  } finally {
    await cdp.evaluate(`app.vault.setConfig("alwaysUpdateLinks", ${JSON.stringify(alt === undefined ? true : alt)}); return true;`).catch(() => undefined);
    await swSchliesseDialoge(cdp);
  }
}

/** Gegenprobe: die Einstellung wurde nie berührt, der Schlüssel `alwaysUpdateLinks` fehlt in der Konfiguration (ein frischer Vault). Obsidian fällt dann auf seinen Standard
 *  zurück (gemessen im Bundle von 1.15.1: aus); das Plugin verweigert die Crew mit `note.move`. Der Schlüssel wird im Arbeitsspeicher entfernt (`app.vault.config`), nicht auf der Platte;
 *  liefert `getConfig` danach noch `true`, ist der Fall so nicht herstellbar: nichts gemessen. */
async function swLinksNie(cdp: Cdp): Promise<void> {
  const alt = await cdp.evaluate<unknown>(`return app.vault.getConfig("alwaysUpdateLinks");`);
  const id = "zz-sw-links-stub";
  try {
    await swLinksVorbereiten(cdp);
    const problem = await swCrew(cdp, id, SW_LINKS_TEAM("Lege die Notiz ab."));
    if (problem) { unmeasured(P_SW_LINKS_NIE, `Crew ungültig: ${problem}`); return; }
    const stand = await cdp.evaluate<{ hatte: boolean; nachher: unknown }>(`
      const cfg = app.vault.config; const hatte = Boolean(cfg) && Object.prototype.hasOwnProperty.call(cfg, "alwaysUpdateLinks");
      if (cfg) delete cfg.alwaysUpdateLinks;
      return { hatte, nachher: app.vault.getConfig("alwaysUpdateLinks") };`);
    if (stand.nachher === true) { unmeasured(P_SW_LINKS_NIE, "der Schlüssel ließ sich nicht entfernen (getConfig liefert weiter true)"); return; }
    const lauf = await swLauf(cdp, id, 30_000);
    if (!lauf.info) { unmeasured(P_SW_LINKS_NIE, `kein Lauf-Ergebnis nach 30 s (der Lauf hängt?): ${swKurz(lauf.notice, 200)}`); return; }
    const dialog = await cdp.evaluate<string>(`const m = [...document.querySelectorAll(".modal-container .modal")].find((x) => /Update links/i.test(x.innerText)); return m ? m.innerText.replace(/\\s+/g, " ") : "";`);
    const unberuehrt = await cdp.evaluate<boolean>(`return Boolean(app.vault.getAbstractFileByPath("Inbox/a.md")) && !app.vault.getAbstractFileByPath("Ziel/a.md");`);
    const verweigert = lauf.info.status === "refused" && lauf.info.errorKind === "links_not_followed" && lauf.info.writes === 0;
    record(P_SW_LINKS_NIE, verweigert && dialog === "" && unberuehrt && /off by default|standardmäßig aus/.test(lauf.notice),
      `Schlüssel vorher vorhanden ${String(stand.hatte)} (Wert ${String(alt)}), getConfig nach dem Entfernen ${String(stand.nachher)} · Lauf ${lauf.info.status}/${String(lauf.info.errorKind)}, ${lauf.info.writes} Schreibvorgänge · `
      + `Dialog „${swKurz(dialog, 80)}" · Notiz unberührt ${String(unberuehrt)} · Notice „${swKurz(lauf.notice, 220)}"`);
  } finally {
    await cdp.evaluate(`app.vault.setConfig("alwaysUpdateLinks", ${JSON.stringify(alt === undefined ? true : alt)}); return true;`).catch(() => undefined);
    await swSchliesseDialoge(cdp);
  }
}

/** b) Rückgängig, wenn der alte Ordner inzwischen gelöscht ist. */
async function swUndoOrdnerGeloescht(cdp: Cdp): Promise<void> {
  const id = "zz-sw-links-stub";
  await swLinksVorbereiten(cdp);
  const lauf = await swLauf(cdp, id, 60_000);
  const bewegt = await cdp.evaluate<boolean>(`return Boolean(app.vault.getAbstractFileByPath("Ziel/a.md"));`);
  if (!lauf.info || !bewegt) { unmeasured(P_SW_UNDO_ORDNER, `Vorlauf verschob nichts (Status ${lauf.info?.status ?? "kein Ergebnis"})`); return; }
  await swLoesche(cdp, ["Inbox"]);
  const u1 = await swRueckgaengig(cdp, id);
  const nachEins = await cdp.evaluate<{ ziel: boolean; inbox: boolean; ordner: boolean }>(`return { ziel: Boolean(app.vault.getAbstractFileByPath("Ziel/a.md")), inbox: Boolean(app.vault.getAbstractFileByPath("Inbox/a.md")), ordner: Boolean(app.vault.getAbstractFileByPath("Inbox")) };`);
  let zweiter = "nicht nötig";
  let endOk = false;
  if (nachEins.inbox && !nachEins.ziel) {
    zweiter = "der erste Versuch hat die Notiz zurückgeschoben (Obsidian legt den Ordner an)";
    endOk = true;
  } else if (nachEins.ziel && u1.undoable === true) {
    await swOrdner(cdp, ["Inbox"]);
    const u2 = await swRueckgaengig(cdp, id);
    const nachZwei = await cdp.evaluate<boolean>(`return Boolean(app.vault.getAbstractFileByPath("Inbox/a.md")) && !app.vault.getAbstractFileByPath("Ziel/a.md");`);
    zweiter = `zweiter Versuch nach Neuanlage des Ordners: Notiz zurück ${String(nachZwei)}, Notice „${swKurz(u2.notice, 80)}"`;
    endOk = nachZwei;
  } else {
    zweiter = "Notiz weder zurück noch Lauf rückgängig-fähig";
  }
  record(P_SW_UNDO_ORDNER, endOk,
    `1. Versuch: Notiz zurück ${String(nachEins.inbox)}, Ziel/a.md noch da ${String(nachEins.ziel)}, Ordner Inbox da ${String(nachEins.ordner)}, Lauf danach rückgängig-fähig ${String(u1.undoable)}, Notice „${swKurz(u1.notice, 120)}" · ${zweiter}`);
}

/** a) Titel mit führendem Punkt und Titel nur aus Emoji — am echten Sanitizer (Kit-Regeln, kein filename-sanitizer-Plugin im Wegwerf-Vault). */
async function swTitel(cdp: Cdp, stub: LlmStub): Promise<void> {
  const id = "zz-sw-titel";
  await swLoesche(cdp, ["Neu", "Quelle.md"]);
  await swSchreibe(cdp, { "Quelle.md": "# Quelle\n\nEine Notiz, aus der neue Notizen entstehen.\n" });
  await swOrdner(cdp, ["Neu"]);
  await swCacheBereit(cdp, ["Quelle.md"]);
  const team = swTeam({ name: "ZZ SW Titel", scope: ["Neu/**/*.md"], maxWrites: 10,
    tasks: ["  - id: collect", "    kind: collector", "    collector: vault.read", "    params:", "      paths: [Quelle.md]",
      "  - id: neu", "    kind: llm", `    agent: ${SW_AGENT_ID}`, "    inputs: [collect]", "    per_note: true", "    instruction: Lege Notizen an.",
      "    output:", "      family: notes.create", "      folder: Neu", "      max_items: 5", "      frontmatter: { type: Test }", "      link_source: quelle", "    on_error: abort",
      "  - id: apply", "    kind: actions", "    inputs: [neu]", "    allowed_actions: [note.create]"] });
  const problem = await swCrew(cdp, id, team);
  if (problem) { unmeasured(P_SW_TITEL_PUNKT, `Crew ungültig: ${problem}`); unmeasured(P_SW_TITEL_EMOJI, `Crew ungültig: ${problem}`); return; }
  // (1) Punkt am Anfang, ein Sonderzeichen-Titel, ein normaler Titel
  stub.setzeAntwort(() => "```json\n" + JSON.stringify({ items: [{ title: ".x", body: "Punkt am Anfang" }, { title: "Plan: Q1?", body: "Doppelpunkt und Fragezeichen" }, { title: "Normal", body: "ohne Besonderheit" }] }) + "\n```");
  const l1 = await swLauf(cdp, id, 60_000);
  const dateien = await cdp.evaluate<{ sichtbar: string[]; adapter: string[] }>(`
    const l = await app.vault.adapter.list("Neu");
    return { sichtbar: app.vault.getFiles().filter((f) => f.path.startsWith("Neu/")).map((f) => f.path).sort(), adapter: l.files.sort() };`);
  const aus = l1.state?.tasks.flatMap((t) => t.outcomes).map((o) => `${o.action.path} → ${o.result}${o.reason ? ` (${swKurz(o.reason, 70)})` : ""}`) ?? [];
  const punktPfad = aus.find((z) => z.includes("x.md")) ?? "";
  const punktSichtbar = dateien.sichtbar.some((p) => /x\.md$/.test(p) && p !== "Neu/Normal.md");
  // Der Punkt ist gruen, wenn das Ergebnis in sich stimmig ist: entweder die Notiz entstand UND ist im Vault sichtbar, oder sie wurde mit Grund abgelehnt, nichts blieb unsichtbar liegen.
  const unsichtbarDa = dateien.adapter.length !== dateien.sichtbar.length;
  record(P_SW_TITEL_PUNKT, l1.info !== null && !unsichtbarDa,
    `Status ${l1.info?.status ?? "kein Ergebnis"} · Aktionen: ${aus.join(" ; ")} · im Vault sichtbar: ${dateien.sichtbar.join(", ") || "nichts"} · auf der Platte: ${dateien.adapter.join(", ") || "nichts"}${punktPfad && !punktSichtbar ? " · .x NICHT sichtbar" : ""}`);
  // (2) Titel nur aus Emoji: das Schema lehnt ihn ab; die Reparatur-Runde bekommt dieselbe Antwort, der Lauf endet mit invalid_output
  await swLoesche(cdp, ["Neu"]); await swOrdner(cdp, ["Neu"]);
  stub.setzeAntwort(() => "```json\n" + JSON.stringify({ items: [{ title: "🎉🎉", body: "nur Emoji" }] }) + "\n```");
  const l2 = await swLauf(cdp, id, 60_000);
  const angelegt = await cdp.evaluate<string[]>(`return app.vault.getFiles().filter((f) => f.path.startsWith("Neu/")).map((f) => f.path);`);
  const fehler = l2.state?.tasks.find((t) => t.status === "failed")?.error;
  record(P_SW_TITEL_EMOJI, l2.info !== null && l2.info.status === "failed" && l2.info.errorKind === "invalid_output" && angelegt.length === 0,
    `Status ${l2.info?.status ?? "kein Ergebnis"}/${l2.info?.errorKind ?? "-"} · angelegt: ${angelegt.join(", ") || "nichts"} · Fehler „${swKurz(fehler?.message ?? "", 150)}" · Aufrufe ${l2.state?.llmCalls ?? "?"}`);
  stub.setzeAntwort(undefined);
}

/** Eine Crew läuft ohne Nutzer und liest oft fremden Text; was Koda später als Anweisung liest, darf sie deshalb nicht schreiben, auch wenn ihr `write_scope` es erlaubt. */
async function swKodaGesperrt(cdp: Cdp, stub: LlmStub): Promise<void> {
  const id = "zz-sw-koda";
  // Ohne koda-agent im Staging-Vault gelten die Standardordner `Koda` und `AI`; der dritte Ordner ist die Kontrolle, dass der Schreibbereich wirklich offen ist.
  const ziele = [{ ordner: "Koda/Skills", gesperrt: true }, { ordner: "AI/Roles", gesperrt: true }, { ordner: "Koda/Notes", gesperrt: false }];
  await swLoesche(cdp, ["Koda", "AI", "Quelle.md"]);
  await swSchreibe(cdp, { "Quelle.md": "# Quelle\n\nEine Notiz, aus der eine neue entsteht.\n" });
  await swOrdner(cdp, ["Koda", "AI", ...ziele.map((z) => z.ordner)]);
  await swCacheBereit(cdp, ["Quelle.md"]);
  stub.setzeAntwort(() => "```json\n" + JSON.stringify({ items: [{ title: "Neu", body: "Text der Crew" }] }) + "\n```");
  const befunde: { ok: boolean; text: string }[] = [];
  for (const z of ziele) {
    const problem = await swCrew(cdp, id, swTeam({ name: "ZZ SW Koda", scope: ["Koda/**/*.md", "AI/**/*.md"], maxWrites: 3,
      tasks: ["  - id: collect", "    kind: collector", "    collector: vault.read", "    params:", "      paths: [Quelle.md]",
        "  - id: neu", "    kind: llm", `    agent: ${SW_AGENT_ID}`, "    inputs: [collect]", "    per_note: true", "    instruction: Lege eine Notiz an.",
        "    output:", "      family: notes.create", `      folder: ${z.ordner}`, "      max_items: 1", "      link_source: quelle", "    on_error: abort",
        "  - id: apply", "    kind: actions", "    inputs: [neu]", "    allowed_actions: [note.create]"] }));
    if (problem) { stub.setzeAntwort(undefined); unmeasured(P_SW_KODA, `Crew für ${z.ordner} ungültig: ${problem}`); return; }
    const lauf = await swLauf(cdp, id, 60_000);
    const aus = lauf.state?.tasks.flatMap((x) => x.outcomes) ?? [];
    const dateien = await cdp.evaluate<string[]>(`return (await app.vault.adapter.list(${JSON.stringify(z.ordner)})).files;`);
    const abgelehnt = aus.length === 1 && aus[0]?.result === "rejected" && /off limits for crews/.test(aus[0]?.reason ?? "");
    const ok = lauf.info !== null && (z.gesperrt ? abgelehnt && dateien.length === 0 && lauf.info.writes === 0 : aus[0]?.result === "applied" && dateien.length === 1);
    befunde.push({ ok, text: `${z.ordner}: ${aus.map((o) => `${o.result}${o.reason ? ` (${swKurz(o.reason, 110)})` : ""}`).join(" ; ") || "keine Aktion"}, Status ${lauf.info?.status ?? "kein Ergebnis"}, Dateien ${dateien.join(", ") || "keine"}` });
  }
  stub.setzeAntwort(undefined);
  record(P_SW_KODA, befunde.length === ziele.length && befunde.every((b) => b.ok), befunde.map((b) => b.text).join(" · "));
}

/** c) text.append mit heading. */
async function swAnhaengen(cdp: Cdp, stub: LlmStub): Promise<void> {
  const id = "zz-sw-append";
  const original = "# Journal\n\n## Log\n- 2026-01-01 erster Eintrag\n\n## Ideen\n- eine Idee\n";
  await swSchreibe(cdp, { "Journal.md": original });
  await swCacheBereit(cdp, ["Journal.md"]);
  const crew = (heading: string): string => swTeam({ name: "ZZ SW Append", scope: ["Journal.md"], maxWrites: 3,
    tasks: ["  - id: collect", "    kind: collector", "    collector: vault.read", "    params:", "      paths: [Journal.md]",
      "  - id: txt", "    kind: llm", `    agent: ${SW_AGENT_ID}`, "    inputs: [collect]", "    instruction: Schreibe einen Logeintrag.",
      "    output:", "      family: text.append", `      heading: ${heading}`, "    on_error: abort",
      "  - id: apply", "    kind: actions", "    inputs: [txt]", "    allowed_actions: [note.append]", "    target: Journal.md"] });
  stub.setzeAntwort(() => "- 2026-11-15 angehängter Eintrag");
  const problem = await swCrew(cdp, id, crew("Log"));
  if (problem) { unmeasured(P_SW_APPEND_HEADING, `Crew ungültig: ${problem}`); return; }
  const lauf = await swLauf(cdp, id, 60_000);
  const text = (await swLies(cdp, "Journal.md")) ?? "";
  const iNeu = text.indexOf("angehängter Eintrag");
  const unterLog = iNeu > text.indexOf("## Log") && iNeu < text.indexOf("## Ideen") && iNeu > text.indexOf("erster Eintrag");
  const u = await swRueckgaengig(cdp, id);
  const zurueck = (await swLies(cdp, "Journal.md")) === original;
  // Gegenprobe: eine Überschrift, die es nicht gibt, schreibt nichts
  const problem2 = await swCrew(cdp, id, crew("Fehlt"));
  let fehlt = "nicht gemessen";
  if (!problem2) {
    const l2 = await swLauf(cdp, id, 60_000);
    const aus = l2.state?.tasks.flatMap((t) => t.outcomes).map((o) => `${o.result}${o.reason ? ` (${swKurz(o.reason, 90)})` : ""}`) ?? [];
    fehlt = `Überschrift „Fehlt“: Status ${l2.info?.status ?? "kein Ergebnis"}, ${aus.join(" ; ")}, Notiz unverändert ${String((await swLies(cdp, "Journal.md")) === original)}`;
  }
  record(P_SW_APPEND_HEADING, lauf.info !== null && unterLog && u.undoable === false && zurueck,
    `Status ${lauf.info?.status ?? "kein Ergebnis"} · Eintrag steht unter ## Log vor ## Ideen: ${String(unterLog)} · Rückgängig stellt das Original her: ${String(zurueck)} (Notice „${swKurz(u.notice, 60)}") · ${fehlt}`);
  stub.setzeAntwort(undefined);
}

/** Zwei Schreibschritte; der zweite Modellaufruf antwortet spät, damit sich dazwischen etwas an der ersten Notiz ändern lässt. */
function swZweiSchritte(name: string, scope: string, quelle: string, erstes: string, zweites: string[]): string {
  return swTeam({ name, scope: [scope], maxWrites: 4,
    tasks: ["  - id: collect", "    kind: collector", "    collector: vault.read", "    params:", `      paths: [${quelle}]`,
      "  - id: t1", "    kind: llm", `    agent: ${SW_AGENT_ID}`, "    inputs: [collect]", "    instruction: Ergänze eine Zeile.", "    output:", "      family: text.append", "    on_error: abort",
      "  - id: a1", "    kind: actions", "    inputs: [t1]", "    allowed_actions: [note.append]", `    target: ${erstes}`,
      ...zweites] });
}

/** c2) note.append schreibt nie in eine offene Marke (Opus B6). */
async function swMarke(cdp: Cdp, stub: LlmStub): Promise<void> {
  const faelle = [
    { id: "zz-sw-marke-ende", pfad: "SwMarke/a.md", text: "# J\n\n## Log\n- alt\n{--\n## Ideen\n--}\n- rest\n", erwartet: /open change/ },
    { id: "zz-sw-marke-vorschlag", pfad: "SwMarke/b.md", text: "# J\n{++\n## Log\n- neu\n++}\n", erwartet: /not found/ },
  ];
  await swSchreibe(cdp, Object.fromEntries(faelle.map((f) => [f.pfad, f.text])));
  await swCacheBereit(cdp, faelle.map((f) => f.pfad));
  stub.setzeAntwort(() => "- angehängt");
  const bericht: string[] = []; let ok = true;
  for (const f of faelle) {
    const team = swTeam({ name: `ZZ ${f.id}`, scope: ["SwMarke/**/*.md"], maxWrites: 2,
      tasks: ["  - id: collect", "    kind: collector", "    collector: vault.read", "    params:", `      paths: [${f.pfad}]`,
        "  - id: txt", "    kind: llm", `    agent: ${SW_AGENT_ID}`, "    inputs: [collect]", "    instruction: Schreibe einen Logeintrag.", "    output:", "      family: text.append", "      heading: Log", "    on_error: abort",
        "  - id: apply", "    kind: actions", "    inputs: [txt]", "    allowed_actions: [note.append]", `    target: ${f.pfad}`] });
    const problem = await swCrew(cdp, f.id, team);
    if (problem) { unmeasured(P_SW_MARKE, `Crew ungültig: ${problem}`); stub.setzeAntwort(undefined); return; }
    const lauf = await swLauf(cdp, f.id, 60_000);
    const aus = lauf.state?.tasks.flatMap((t) => t.outcomes ?? []) ?? [];
    const gleich = (await swLies(cdp, f.pfad)) === f.text;
    const gut = aus.length === 1 && aus[0]?.result === "failed" && f.erwartet.test(aus[0]?.reason ?? "") && gleich;
    ok &&= gut;
    bericht.push(`${f.pfad}: Status ${lauf.info?.status ?? "kein Ergebnis"}, ${aus.map((o) => `${o.result} (${swKurz(o.reason ?? "", 90)})`).join(";")}, byte-gleich ${String(gleich)}`);
  }
  stub.setzeAntwort(undefined);
  record(P_SW_MARKE, ok, bericht.join(" · "));
}

/** c3) Was während des Laufs jemand anders an einer schon geschriebenen Notiz ändert, zählt nicht als Ergebnis des Laufs (Opus B4). */
async function swFremd(cdp: Cdp, stub: LlmStub): Promise<void> {
  const id = "zz-sw-fremd";
  await swSchreibe(cdp, { "SwFremd/a.md": "# A\n", "SwFremd/b.md": "# B\n" });
  await swCacheBereit(cdp, ["SwFremd/a.md", "SwFremd/b.md"]);
  let n = 0;
  stub.setzeAntwort(() => (n++ === 0 ? "- vom Lauf" : { text: "## Z\n- zweiter Schritt", verzoegerungMs: 5000 }));
  const problem = await swCrew(cdp, id, swZweiSchritte("ZZ SW Fremd", "SwFremd/**/*.md", "SwFremd/a.md", "SwFremd/a.md",
    ["  - id: t2", "    kind: llm", `    agent: ${SW_AGENT_ID}`, "    inputs: [collect]", "    instruction: Fasse zusammen.", "    output:", "      family: section.write", "    on_error: abort",
      "  - id: a2", "    kind: actions", "    inputs: [t2]", "    allowed_actions: [section.replace]", "    target: SwFremd/b.md"]));
  if (problem) { unmeasured(P_SW_FREMD, `Crew ungültig: ${problem}`); stub.setzeAntwort(undefined); return; }
  let waehrendLauf = false;
  const lauf = await swLauf(cdp, id, 60_000, async () => {
    const da = await pollUntil<boolean>(cdp, `const f = app.vault.getAbstractFileByPath("SwFremd/a.md"); return (await app.vault.read(f)).includes("vom Lauf") ? true : null;`, 20_000, 150);
    if (!da) return;
    waehrendLauf = await cdp.evaluate<boolean>(`const f = app.vault.getAbstractFileByPath("SwFremd/a.md"); await app.vault.modify(f, (await app.vault.read(f)) + "NUTZERZEILE\\n"); return ${PLUGIN}.queue.isBusy();`);
  });
  stub.setzeAntwort(undefined);
  if (!lauf.info || !waehrendLauf) { unmeasured(P_SW_FREMD, `Änderung nicht während des Laufs möglich (Status ${lauf.info?.status ?? "kein Ergebnis"}, während ${String(waehrendLauf)})`); return; }
  const u = await swRueckgaengig(cdp, id);
  const a = (await swLies(cdp, "SwFremd/a.md")) ?? ""; const b = (await swLies(cdp, "SwFremd/b.md")) ?? "";
  const za = u.zeilen.find((z) => z.name === "SwFremd/a.md"); const zb = u.zeilen.find((z) => z.name === "SwFremd/b.md");
  record(P_SW_FREMD, lauf.info.status === "ok" && za?.haken === false && zb?.haken === true && a.includes("NUTZERZEILE") && a.includes("vom Lauf") && b === "# B\n",
    `Status ${lauf.info.status} · Zeilen ${u.zeilen.map((z) => `${z.name} Haken ${String(z.haken)} (${z.desc})`).join("; ")} · a behält Nutzerzeile ${String(a.includes("NUTZERZEILE"))} · b wie vorher ${String(b === "# B\n")} · Notice „${swKurz(u.notice, 80)}"`);
}

/** c4) Gegenprobe zu c3 im echten Obsidian: den Verweis, den der eigene Zug nachzieht, hält das Rückgängig nicht für eine fremde Änderung. */
async function swNachzug(cdp: Cdp, stub: LlmStub): Promise<void> {
  const id = "zz-sw-nachzug";
  await swLoesche(cdp, ["SwNach"]);
  await swSchreibe(cdp, { "SwNach/Inbox/a.md": "# Rechnung\n", "SwNach/Inbox/b.md": "siehe [[SwNach/Inbox/a]]\n", "SwNach/index.md": "Liste:\n" });
  await swOrdner(cdp, ["SwNach/Ziel"]);
  await swCacheBereit(cdp, ["SwNach/Inbox/a.md", "SwNach/Inbox/b.md", "SwNach/index.md"]);
  await pollUntil(cdp, `return (app.metadataCache.resolvedLinks["SwNach/Inbox/b.md"] ?? {})["SwNach/Inbox/a.md"] ? true : null;`, 6000, 250);
  let n = 0;
  stub.setzeAntwort(() => (n++ === 0 ? "- [[SwNach/Inbox/a]]" : "```json\n{\"items\":[{\"path\":\"SwNach/Inbox/a.md\",\"to\":\"SwNach/Ziel\"},{\"path\":\"SwNach/Inbox/b.md\",\"to\":\"SwNach/Ziel\"}]}\n```"));
  const problem = await swCrew(cdp, id, swZweiSchritte("ZZ SW Nachzug", "SwNach/**/*.md", "SwNach/Inbox/a.md, SwNach/Inbox/b.md", "SwNach/index.md",
    ["  - id: t2", "    kind: llm", `    agent: ${SW_AGENT_ID}`, "    inputs: [collect]", "    instruction: Lege die Notiz ab.", "    output:", "      family: note.file", "      destinations:", "        - { folder: SwNach/Ziel }", "    on_error: abort",
      "  - id: a2", "    kind: actions", "    inputs: [t2]", "    allowed_actions: [note.move]"]));
  if (problem) { unmeasured(P_SW_NACHZUG, `Crew ungültig: ${problem}`); stub.setzeAntwort(undefined); return; }
  const lauf = await swLauf(cdp, id, 60_000);
  stub.setzeAntwort(undefined);
  const nach = (await swLies(cdp, "SwNach/index.md")) ?? "";
  if (!lauf.info || (await swLies(cdp, "SwNach/Ziel/a.md")) === null) { unmeasured(P_SW_NACHZUG, `nicht verschoben (Status ${lauf.info?.status ?? "kein Ergebnis"}, ${swKurz(JSON.stringify(lauf.state?.tasks.map((t) => t.outcomes) ?? []), 200)})`); return; }
  const u = await swRueckgaengig(cdp, id);
  // Nach dem Zurückholen prüft die App den Rest nach: hält sie den zurückgeschobenen Zug für belegt, fragt sie „Discard run?“ und die Lauf-Schlange bleibt belegt.
  const danach = await cdp.evaluate<{ verwerfen: boolean; belegt: boolean }>(`return { verwerfen: [...document.querySelectorAll(".modal-container .modal")].some((m) => /Discard run|Lauf verwerfen/.test(m.innerText)), belegt: ${PLUGIN}.queue.isBusy() === true };`);
  if (danach.verwerfen) await swSchliesseDialoge(cdp);
  const index = await swLies(cdp, "SwNach/index.md"); const zurueck = (await swLies(cdp, "SwNach/Inbox/a.md")) === "# Rechnung\n"; const b = await swLies(cdp, "SwNach/Inbox/b.md");
  record(P_SW_NACHZUG, lauf.info.status === "ok" && !nach.includes("Inbox/a") && u.zeilen.length === 3 && u.zeilen.every((z) => z.haken === true) && index === "Liste:\n" && zurueck && b === "siehe [[SwNach/Inbox/a]]\n" && !danach.verwerfen && !danach.belegt && u.undoable === false,
    `Status ${lauf.info.status} · index nach dem Lauf „${swKurz(nach, 80)}" · Zeilen ${u.zeilen.map((z) => `${z.name} Haken ${String(z.haken)} (${z.desc})`).join("; ")} · index wie vorher ${String(index === "Liste:\n")} · a zurück ${String(zurueck)} · b „${swKurz(b ?? "fehlt", 60)}" · Dialog „verwerfen“ ${String(danach.verwerfen)} · Schlange belegt ${String(danach.belegt)} · undoable ${String(u.undoable)} · Notice „${swKurz(u.notice, 160)}"`);
}

/** d) per_note mit values { tags: { from: tags } } und add_to: [tags]: bestehende Tags bleiben, die Tags stehen im MetadataCache. */
async function swTags(cdp: Cdp, stub: LlmStub): Promise<void> {
  const id = "zz-sw-tags";
  await swLoesche(cdp, ["Inbox", "Referenz"]);
  await swSchreibe(cdp, {
    "Inbox/p1.md": "---\ntags: [eingang, alt]\n---\nEine Rechnung für das Projekt Küche.\n",
    "Inbox/p2.md": "---\ntags: [eingang]\n---\nNotizen zum Projekt Garten und eine Rechnung.\n",
    "Inbox/p3.md": "Eine Notiz ganz ohne Frontmatter über eine Rechnung.\n",
    "Referenz/Tags.md": "---\ntags: [projekt, rechnung, alt, eingang]\n---\nVorrat an Tags.\n",
  });
  await swCacheBereit(cdp, ["Inbox/p1.md", "Inbox/p2.md", "Inbox/p3.md", "Referenz/Tags.md"]);
  const team = swTeam({ name: "ZZ SW Tags", scope: ["Inbox/**/*.md"], maxWrites: 5,
    tasks: ["  - id: collect", "    kind: collector", "    collector: tasknotes.query", "    params:", "      folder: Inbox", "      limit: 8", "      fields: [tags]", "      include_content: true",
      "  - id: tag", "    kind: llm", `    agent: ${SW_AGENT_ID}`, "    inputs: [collect]", "    per_note: true", "    instruction: Wähle passende Tags.",
      "    output:", "      family: frontmatter.set", "      allowed_keys: [tags]", "      values:", "        tags: { from: tags }", "      add_to: [tags]", "    on_error: abort",
      "  - id: apply", "    kind: actions", "    inputs: [tag]", "    allowed_actions: [frontmatter.patch]", "    allowed_keys: [tags]"] });
  const problem = await swCrew(cdp, id, team);
  if (problem) { unmeasured(P_SW_PERNOTE_TAGS, `Crew ungültig: ${problem}`); return; }
  const wahl: Record<string, string[]> = { "Inbox/p1.md": ["projekt"], "Inbox/p2.md": ["projekt", "rechnung"], "Inbox/p3.md": ["rechnung"] };
  stub.setzeAntwort((a) => {
    const text = a.body;
    const pfad = Object.keys(wahl).find((p) => text.includes(p));
    return "```json\n" + JSON.stringify({ items: pfad ? [{ path: pfad, set: { tags: wahl[pfad] } }] : [] }) + "\n```";
  });
  const zaehlerVorher = await cdp.evaluate<Record<string, number>>(`return app.metadataCache.getTags();`);
  const lauf = await swLauf(cdp, id, 90_000);
  const erwartet: Record<string, string[]> = { "Inbox/p1.md": ["alt", "eingang", "projekt"], "Inbox/p2.md": ["eingang", "projekt", "rechnung"], "Inbox/p3.md": ["rechnung"] };
  // MetadataCache nach dem Schreiben abwarten (processFrontMatter -> Neuindizierung)
  await pollUntil(cdp, `
    const soll = ${JSON.stringify(erwartet)};
    return Object.entries(soll).every(([p, t]) => { const f = app.vault.getAbstractFileByPath(p); const fm = f && app.metadataCache.getFileCache(f)?.frontmatter; const ist = [].concat(fm?.tags ?? []).map(String).sort(); return JSON.stringify(ist) === JSON.stringify(t); }) ? true : null;`, 8000, 250);
  const ist = await cdp.evaluate<Record<string, { cache: string[]; datei: string }>>(`
    const out = {};
    for (const p of ${JSON.stringify(Object.keys(erwartet))}) {
      const f = app.vault.getAbstractFileByPath(p);
      const fm = f && app.metadataCache.getFileCache(f)?.frontmatter;
      out[p] = { cache: [].concat(fm?.tags ?? []).map(String).sort(), datei: (await app.vault.read(f)).split("\\n").slice(0, 8).join("\\n") };
    }
    return out;`);
  const zaehlerNachher = await cdp.evaluate<Record<string, number>>(`return app.metadataCache.getTags();`);
  const gleich = Object.entries(erwartet).every(([p, t]) => JSON.stringify(ist[p]?.cache ?? []) === JSON.stringify(t));
  // Zähler je Tag = Zahl der Notizen: #projekt = Referenz + p1 + p2, #rechnung = Referenz + p2 + p3, #alt = Referenz + p1, #eingang = Referenz + p1 + p2.
  const zaehlerOk = (zaehlerNachher["#projekt"] ?? 0) === 3 && (zaehlerNachher["#rechnung"] ?? 0) === 3 && (zaehlerNachher["#alt"] ?? 0) === 2 && (zaehlerNachher["#eingang"] ?? 0) === 3;
  record(P_SW_PERNOTE_TAGS, lauf.info !== null && gleich && zaehlerOk,
    `Status ${lauf.info?.status ?? "kein Ergebnis"} · Aufrufe ${lauf.state?.llmCalls ?? "?"} · Tags im Cache: ${Object.entries(ist).map(([p, v]) => `${p.slice(6)} [${v.cache.join(",")}]`).join(" ") } · getTags() vorher ${swKurz(JSON.stringify(zaehlerVorher), 100)} nachher ${swKurz(JSON.stringify(zaehlerNachher), 120)} · p1 auf der Platte „${swKurz(ist["Inbox/p1.md"]?.datei ?? "", 90)}"`);
  stub.setzeAntwort(undefined);
}

/** e) Statusleisten-Schalter: Eintrag ab- und anhängen, Lauf-Zähler während eines Laufs. */
async function swStatusleiste(cdp: Cdp, stub: LlmStub): Promise<void> {
  const id = "zz-sw-status";
  await swLoesche(cdp, ["Sb"]);
  await swSchreibe(cdp, { "Sb/n1.md": "---\npriority: mittel\n---\nx\n" });
  await swCacheBereit(cdp, ["Sb/n1.md"]);
  const team = swTeam({ name: "ZZ SW Status", scope: ["Sb/**/*.md"], maxWrites: 2,
    tasks: ["  - id: collect", "    kind: collector", "    collector: vault.list", "    params:", "      folder: Sb",
      "  - id: a", "    kind: llm", `    agent: ${SW_AGENT_ID}`, "    inputs: [collect]", "    instruction: Tue nichts.", "    output_schema: triage-v1", "    on_error: abort",
      "  - id: b", "    kind: llm", `    agent: ${SW_AGENT_ID}`, "    inputs: [collect]", "    instruction: Tue nichts.", "    output_schema: triage-v1", "    on_error: abort"] });
  const problem = await swCrew(cdp, id, team);
  if (problem) { unmeasured(P_SW_STATUS_AN, `Crew ungültig: ${problem}`); unmeasured(P_SW_STATUS_AUS, `Crew ungültig: ${problem}`); return; }
  stub.setzeAntwort(() => ({ text: "```json\n{\"items\": []}\n```", verzoegerungMs: 2500 }));
  const leiste = `Array.from(document.querySelectorAll(".status-bar .status-bar-item")).filter((e) => !e.classList.contains("is-hidden") && e.offsetParent !== null).map((e) => e.textContent.trim()).filter(Boolean)`;
  const marke = `Array.from(document.querySelectorAll(".status-bar .status-bar-item")).filter((e) => /⚙/.test(e.textContent))`;
  const vorher = await cdp.evaluate<boolean>(`return ${PLUGIN}.settings.showStatusBar !== false;`);
  /** Schalter in den Einstellungen setzen (echter Klick auf den Schalter), danach den Zustand lesen. */
  const schalte = async (an: boolean): Promise<string> => {
    const ui = await einstellungenOeffnen(cdp);
    if (!ui) return "Einstellungen ließen sich nicht öffnen";
    try {
      const r = await ui.evaluate<string>(`
        const zeile = [...document.querySelectorAll(".setting-item")].find((z) => /^(Status bar|Statusleiste)/.test(z.querySelector(".setting-item-name")?.textContent.trim() ?? ""));
        if (!zeile) return "keine Zeile Status bar";
        const t = zeile.querySelector(".checkbox-container");
        if (!t) return "kein Schalter in der Zeile";
        const istAn = t.classList.contains("is-enabled");
        if (istAn !== ${an}) { t.click(); await new Promise((r) => setTimeout(r, 600)); }
        return "ok";`);
      return r;
    } finally { await schliesseEinstellungen(cdp).catch(() => undefined); }
  };
  const messeLauf = async (): Promise<{ markeWaehrend: string[]; leiste: string[]; status: string }> => {
    await cdp.evaluate(`delete ${PLUGIN}.lastRuns[${JSON.stringify(id)}]; ${PLUGIN}.runCrew(${JSON.stringify(id)}); return true;`);
    const waehrend = await pollUntil<string[]>(cdp, `const m = ${marke}.map((e) => e.textContent.trim()); return m.length ? m : null;`, 6000, 150);
    const sichtbar = await cdp.evaluate<string[]>(`return ${leiste};`);
    const info = await pollUntil<{ status: string }>(cdp, `return ${PLUGIN}.lastRuns[${JSON.stringify(id)}] ?? null;`, 60_000, 400);
    return { markeWaehrend: waehrend ?? [], leiste: sichtbar, status: info?.status ?? "kein Ergebnis" };
  };
  try {
    const sAn = await schalte(true);
    const an = await cdp.evaluate<{ gesetzt: boolean; element: boolean }>(`return { gesetzt: ${PLUGIN}.settings.showStatusBar === true, element: Boolean(${PLUGIN}.statusItem?.el && ${PLUGIN}.statusItem.el.isConnected) };`);
    const lAn = await messeLauf();
    const nachLaufAn = await cdp.evaluate<string[]>(`return ${marke}.map((e) => e.textContent.trim());`);
    record(P_SW_STATUS_AN, sAn === "ok" && an.gesetzt && an.element && lAn.markeWaehrend.some((t) => /⚙\s*\d+\/\d+/.test(t)) && nachLaufAn.length === 0,
      `Schalter an (${sAn}) · Einstellung ${String(an.gesetzt)}, Eintrag im DOM ${String(an.element)} · während des Laufs: ${lAn.markeWaehrend.join(" | ") || "nichts"} · nach dem Lauf ⚙-Einträge: ${nachLaufAn.length} · Lauf ${lAn.status}`);
    const sAus = await schalte(false);
    const aus = await cdp.evaluate<{ gesetzt: boolean; element: boolean; angehaengt: boolean }>(`return { gesetzt: ${PLUGIN}.settings.showStatusBar === true, element: Boolean(${PLUGIN}.statusItem?.el), angehaengt: ${marke}.length > 0 };`);
    const lAus = await messeLauf();
    // Gegenprobe zum Wiedereinschalten: der Eintrag steht danach wieder da
    const sWieder = await schalte(true);
    const wieder = await cdp.evaluate<{ element: boolean }>(`return { element: Boolean(${PLUGIN}.statusItem?.el && ${PLUGIN}.statusItem.el.isConnected) };`);
    record(P_SW_STATUS_AUS, sAus === "ok" && !aus.gesetzt && !aus.element && lAus.markeWaehrend.length === 0 && lAus.status !== "kein Ergebnis" && sWieder === "ok" && wieder.element,
      `Schalter aus (${sAus}) · Einstellung ${String(aus.gesetzt)}, Eintrag im DOM ${String(aus.element)} · während des Laufs ⚙-Einträge: ${lAus.markeWaehrend.length} · Lauf ${lAus.status} · wieder an (${sWieder}): Eintrag da ${String(wieder.element)}`);
  } finally {
    await cdp.evaluate(`${PLUGIN}.settings.showStatusBar = ${vorher}; await ${PLUGIN}.saveSettings(); return true;`).catch(() => undefined);
    stub.setzeAntwort(undefined);
  }
}

// --- Beispiel-Crew „Eingangsordner einsortieren“ mit dem lokalen Modell ----------------------------------------------------

/** Acht Notizen mit bekanntem Soll-Ziel (Beschreibungen der mitgelieferten Beispiel-Crew: laufende Projekte / Fertiges). */
const SW_EINGANG: { name: string; soll: "Projects" | "Archive"; text: string }[] = [
  { name: "Kitchen renovation", soll: "Projects", text: "Meeting with the electrician on Thursday to plan the sockets. Order the tiles for the kitchen renovation and check the budget for this month." },
  { name: "Website relaunch", soll: "Projects", text: "Open tasks for the website relaunch of the customer Meyer: finish the new landing page, review the copy with the team, deploy on Friday." },
  { name: "Thesis chapter 3", soll: "Projects", text: "Draft of chapter 3 of my thesis. Still to do: add the interview results, fix the references, send it to my supervisor next week." },
  { name: "Garden shed build", soll: "Projects", text: "Building the garden shed this month: material list done, foundation poured, roof still open, helpers confirmed for Saturday." },
  { name: "Tax return 2019", soll: "Archive", text: "Tax return for 2019, filed and accepted, assessment received. Nothing left to do, kept only for the records." },
  { name: "Concert tickets last year", soll: "Archive", text: "Tickets for the concert last June. The event is over, no action needed." },
  { name: "Old apartment contract", soll: "Archive", text: "Rental contract of my previous apartment, terminated in 2018. Deposit returned. Finished, only for reference." },
  { name: "Conference notes 2021", soll: "Archive", text: "Notes from the 2021 conference in Berlin. The project that followed is completed and closed." },
];

async function swEingangVorbereiten(cdp: Cdp): Promise<void> {
  await swLoesche(cdp, ["Inbox", "Projects", "Archive", "Referenz"]);
  const dateien: Record<string, string> = {
    "Referenz/Tags.md": "---\ntags: [projekt, rechnung, vertrag, steuer, haus, garten, urlaub, konzert, forschung, web, kunde, archiv]\n---\nVorrat an Tags des Vaults.\n",
  };
  for (const n of SW_EINGANG) dateien[`Inbox/${n.name}.md`] = `---\ntags: [eingang]\n---\n${n.text}\n`;
  await swSchreibe(cdp, dateien);
  await swOrdner(cdp, ["Projects", "Archive"]);
  await swCacheBereit(cdp, Object.keys(dateien));
  await pollUntil(cdp, `return (app.metadataCache.getTags()["#projekt"] ?? 0) >= 1 ? true : null;`, 6000, 250);
}

interface SwEingangErgebnis {
  /** Modellantworten dieses Laufs: gestellt (Modellschritte, die liefen), davon gültig ohne Reparatur, gültig erst nach der Reparatur-Runde, am Ende ungültig. */
  antworten: number; sauber: number; repariert: number; ungueltig: number; fehler: string[];
  status: string; errorKind: string | null; llmCalls: number; reparaturen: number; aufgabenOk: number; dauerS: number;
  verschoben: number; richtig: number; falsch: string[]; geblieben: number; verloren: number; tagsErhalten: boolean; tagsNeu: number;
  aufgaben: string; modell: string;
}

let swEingangZaehler = 0;

async function swEingangLauf(cdp: Cdp): Promise<SwEingangErgebnis | null> {
  await swEingangVorbereiten(cdp);
  const t0 = Date.now();
  const lauf = await swLauf(cdp, "sort-inbox", 420_000);
  if (!lauf.info || !lauf.state) return null;
  // Die Tags in den Metadaten ziehen mit Verzug nach: ein zweiter Blick nach dem Schreiben.
  await new Promise((r) => setTimeout(r, 1500));
  const orte2 = await cdp.evaluate<Record<string, { ort: string | null; tags: string[] }>>(`
    const out = {};
    for (const n of ${JSON.stringify(SW_EINGANG.map((n) => n.name))}) {
      out[n] = { ort: null, tags: [] };
      for (const o of ["Inbox", "Projects", "Archive"]) {
        const f = app.vault.getAbstractFileByPath(o + "/" + n + ".md");
        if (f) { out[n] = { ort: o, tags: [].concat(app.metadataCache.getFileCache(f)?.frontmatter?.tags ?? []).map(String) }; break; }
      }
    }
    return out;`);
  let richtig = 0, verschoben = 0, geblieben = 0, verloren = 0, neu = 0; let erhalten = true; const falsch: string[] = [];
  for (const n of SW_EINGANG) {
    const o = orte2[n.name];
    if (!o || o.ort === null) { verloren += 1; continue; }
    if (o.ort === "Inbox") geblieben += 1; else verschoben += 1;
    if (o.ort === n.soll) richtig += 1; else falsch.push(`${n.name}: ${o.ort} statt ${n.soll}`);
    if (!o.tags.includes("eingang")) erhalten = false;
    neu += o.tags.filter((t) => t !== "eingang").length;
  }
  // Je Modellschritt: übersprungene (Kaskade) zählen nicht; `<id>-1.txt` ist die Rohantwort VOR der Reparatur-Runde (oder die letzte ungültige Antwort).
  const gelaufen = lauf.state.tasks.filter((t) => t.kind === "llm" && t.status !== "skipped");
  const hatArtefakt = (id: string): boolean => lauf.dateien.some((f) => f.endsWith(`/artifacts/${id}-1.txt`) || f.endsWith(`/${id}-1.txt`));
  const sauber = gelaufen.filter((t) => t.status === "ok" && !hatArtefakt(t.taskId)).length;
  const repariert = gelaufen.filter((t) => t.status === "ok" && hatArtefakt(t.taskId)).length;
  const ungueltig = gelaufen.filter((t) => t.status === "failed").length;
  const fehler = lauf.state.tasks.filter((t) => t.status === "failed").map((t) => `${t.taskId}: ${t.error ? `${t.error.kind} — ${swKurz(t.error.message, 140)}` : "?"}`);
  if (MESS_DIR) {
    const nr = ++swEingangZaehler;
    writeFileSync(`${MESS_DIR}/lauf-${String(nr).padStart(2, "0")}-run.md`, lauf.runMd);
    for (const f of lauf.dateien.filter((x) => x.endsWith(".txt"))) {
      const roh = await swLies(cdp, f).catch(() => null) ?? await cdp.evaluate<string>(`return await app.vault.adapter.read(${JSON.stringify(f)});`).catch(() => "");
      writeFileSync(`${MESS_DIR}/lauf-${String(nr).padStart(2, "0")}-${f.split("/").pop() ?? "roh.txt"}`, roh);
    }
  }
  const aufgaben = lauf.state.tasks.map((t) => `${t.taskId}:${t.status}${t.error ? `(${t.error.kind})` : ""}`).join(" ");
  const llmAufgaben = lauf.state.tasks.filter((t) => t.kind === "llm");
  return {
    antworten: gelaufen.length, sauber, repariert, ungueltig, fehler,
    status: lauf.info.status, errorKind: lauf.info.errorKind, llmCalls: lauf.state.llmCalls,
    reparaturen: Math.max(0, lauf.state.llmCalls - llmAufgaben.length), aufgabenOk: llmAufgaben.filter((t) => t.status === "ok").length,
    dauerS: Math.round((Date.now() - t0) / 1000), verschoben, richtig, falsch, geblieben, verloren, tagsErhalten: erhalten, tagsNeu: neu, aufgaben,
    modell: await cdp.evaluate<string>(`return ${PLUGIN}.lastRuns["sort-inbox"]?.models?.[0]?.model ?? "?";`),
  };
}

async function swEingangInstallieren(cdp: Cdp): Promise<string | null> {
  const root = await swRoot(cdp);
  await cdp.evaluate(`${PLUGIN}.installExamples(); return true;`);
  const da = await wartetAuf(cdp, `app.vault.getAbstractFileByPath(${JSON.stringify(`${root}/teams/sort-inbox.md`)}) && app.vault.getAbstractFileByPath(${JSON.stringify(`${root}/agents/inbox-sorter.md`)})`, 10_000);
  if (!da) return "Beispiel-Crew sort-inbox wurde nicht installiert";
  await swVorschauSchalter(cdp, false);
  await swCacheBereit(cdp, [`${root}/teams/sort-inbox.md`, `${root}/agents/inbox-sorter.md`]);
  await cdp.evaluate(`await ${PLUGIN}.refreshTeams(); return true;`);
  return cdp.evaluate<string | null>(`return ${PLUGIN}.teamCache.find((t) => t.id === "sort-inbox")?.problem ?? (${PLUGIN}.teamCache.some((t) => t.id === "sort-inbox") ? null : "sort-inbox nicht in der Crew-Liste");`);
}

/** Endpunkt auf LM Studio stellen, Modell prüfen, Beispiel-Crew installieren. Liefert den Grund, wenn der Gegenstand nicht erreichbar ist, sonst `null`. */
async function swEingangBereit(cdp: Cdp): Promise<string | null> {
  if (OHNE_MODELL) return "--ohne-modell (LM-Regel der Welle 20)";
  const modell = MODELL_W11;
  const gelistet = await cdp.evaluate<boolean>(`
    ${PLUGIN}.settings.endpoints = [{ url: "http://localhost:1234", model: ${JSON.stringify(modell)} }];
    try { return (await ${PLUGIN}.buildLlmClient().listModels()).includes(${JSON.stringify(modell)}); } catch { return false; }`);
  if (!gelistet) return `Modell ${modell} nicht am Endpunkt gelistet oder Endpunkt nicht erreichbar`;
  return swEingangInstallieren(cdp);
}

async function swEingang(cdp: Cdp, mitMessung: boolean): Promise<void> {
  const modell = MODELL_W11;
  const nicht = await swEingangBereit(cdp);
  if (nicht) { unmeasured(P_SW_EINGANG, nicht); if (mitMessung) unmeasured(P_SW_MESSUNG, nicht); return; }
  // Bis zu dreimal, solange das Modell keinen brauchbaren Lauf liefert (Status failed oder kein einziger Zug); jeder Versuch steht im Detail.
  let r: SwEingangErgebnis | null = null;
  const versuche: string[] = [];
  for (let i = 0; i < 3; i++) {
    r = await swEingangLauf(cdp);
    versuche.push(r ? `${r.status}${r.fehler.length ? ` [${r.fehler.join("; ")}]` : ""}, ${r.verschoben} verschoben` : "kein Ergebnis");
    if (r && (r.status === "ok" || r.status === "partial") && r.verschoben > 0) break;
  }
  if (!r) { unmeasured(P_SW_EINGANG, `kein Lauf-Ergebnis (${versuche.join(" | ")})`); }
  else {
    record(P_SW_EINGANG, (r.status === "ok" || r.status === "partial") && r.verschoben > 0 && r.verloren === 0 && r.tagsErhalten,
      `${modell} · Versuche: ${versuche.join(" | ")} · letzter Lauf: Status ${r.status} · ${r.aufgaben} · verschoben ${r.verschoben} von 8, richtige Ziele ${r.richtig}, geblieben ${r.geblieben}, verloren ${r.verloren} · Tag „eingang“ erhalten ${String(r.tagsErhalten)} · neue Tags ${r.tagsNeu} · Antworten ${r.antworten}: ${r.sauber} ohne Reparatur, ${r.repariert} nach Reparatur, ${r.ungueltig} ungültig · ${r.dauerS} s${r.falsch.length ? ` · Abweichungen: ${r.falsch.join("; ")}` : ""}`);
  }
  if (mitMessung) await swMessung(cdp);
}

/** Messung: dieselbe Crew n-mal auf demselben Satz von acht Notizen (Crew muss installiert sein, siehe `swEingangBereit`). */
async function swMessung(cdp: Cdp): Promise<void> {
  const modell = MODELL_W11;
  if (MESS_N === 0) { skipped(P_SW_MESSUNG, "--messung 0"); return; }
  const reihe: (SwEingangErgebnis | null)[] = [];
  for (let i = 0; i < MESS_N; i++) {
    const e = await swEingangLauf(cdp);
    reihe.push(e);
    console.log(`  Messung ${i + 1}/${MESS_N}: ${e ? `${e.status} · richtig ${e.richtig}/8 · verschoben ${e.verschoben} · Antworten ${e.sauber}/${e.repariert}/${e.ungueltig} (sauber/repariert/ungültig) · ${e.aufgaben} · ${e.dauerS} s${e.fehler.length ? ` · ${e.fehler.join("; ")}` : ""}` : "kein Ergebnis"}`);
  }
  const gueltig = reihe.filter((e): e is SwEingangErgebnis => e !== null);
  const summe = (f: (e: SwEingangErgebnis) => number): number => gueltig.reduce((s, e) => s + f(e), 0);
  const richtig = summe((e) => e.richtig);
  const verloren = summe((e) => e.verloren);
  const zusammen = `${modell} · ${gueltig.length} von ${MESS_N} Läufen mit Ergebnis · Antworten ${summe((e) => e.antworten)}: ${summe((e) => e.sauber)} gültig ohne Reparatur, ${summe((e) => e.repariert)} gültig nach Reparatur, ${summe((e) => e.ungueltig)} ungültig · richtige Ziele ${richtig} von ${MESS_N * 8} (verschoben ${summe((e) => e.verschoben)}, geblieben ${summe((e) => e.geblieben)}) · verloren ${verloren} · Status ${gueltig.map((e) => e.status).join(",")}`;
  if (MESS_DIR) writeFileSync(`${MESS_DIR}/messung-eingang.json`, JSON.stringify({ modell, n: MESS_N, reihe, zusammen }, null, 2));
  if (gueltig.length < MESS_N) unmeasured(P_SW_MESSUNG, `nur ${gueltig.length} von ${MESS_N} Läufen mit Ergebnis · ${zusammen}`);
  else record(P_SW_MESSUNG, verloren === 0, zusammen);
}

async function abschnittMessung(cdp: Cdp): Promise<void> {
  const gesichert = await cdp.evaluate<unknown>(`return JSON.parse(JSON.stringify(${PLUGIN}.settings.endpoints));`);
  const dateienVorher = await cdp.evaluate<string[]>(`return app.vault.getAllLoadedFiles().map((f) => f.path);`);
  try {
    const nicht = await swEingangBereit(cdp);
    if (nicht) unmeasured(P_SW_MESSUNG, nicht);
    else await swMessung(cdp);
  } finally {
    await cdp.evaluate(`
      ${PLUGIN}.settings.endpoints = ${JSON.stringify(gesichert)};
      const vorher = new Set(${JSON.stringify(dateienVorher)});
      const neu = app.vault.getAllLoadedFiles().filter((f) => f.path !== "/" && !vorher.has(f.path)).map((f) => f.path).sort((a, b) => b.length - a.length);
      for (const p of neu) { const f = app.vault.getAbstractFileByPath(p); if (f) await app.vault.delete(f, true); }
      return true;`).catch(() => undefined);
  }
}

async function abschnittSchreiben(cdp: Cdp): Promise<void> {
  const gesichert = await cdp.evaluate<{ endpoints: unknown; show: boolean }>(`return { endpoints: JSON.parse(JSON.stringify(${PLUGIN}.settings.endpoints)), show: ${PLUGIN}.settings.showStatusBar !== false };`);
  const stub = await startLlmStub({ models: ["fake-modell"] });
  const dateienVorher = await cdp.evaluate<string[]>(`return app.vault.getAllLoadedFiles().map((f) => f.path);`);
  try {
    await cdp.evaluate(`${PLUGIN}.settings.endpoints = [{ url: "http://127.0.0.1:${stub.port}/v1", model: "fake-modell" }]; return true;`);
    const einProbe = async (name: Punktname, fn: () => Promise<void>): Promise<void> => {
      try { await fn(); } catch (e) {
        await swSchliesseDialoge(cdp);
        unmeasured(name, `Treiberfehler: ${swKurz(e instanceof Error ? e.message : String(e), 200)}`);
      }
    };
    stub.setzeAntwort(() => "```json\n{\"items\":[{\"path\":\"Inbox/a.md\",\"to\":\"Ziel\"}]}\n```");
    await einProbe(P_SW_LINKS_STUB, () => swLinks(cdp, P_SW_LINKS_STUB, stub));
    await einProbe(P_SW_LINKS_AUS, () => swLinksAus(cdp));
    await einProbe(P_SW_LINKS_NIE, () => swLinksNie(cdp));
    await einProbe(P_SW_UNDO_ORDNER, () => swUndoOrdnerGeloescht(cdp));
    stub.setzeAntwort(undefined);
    await einProbe(P_SW_TITEL_PUNKT, () => swTitel(cdp, stub));
    await einProbe(P_SW_KODA, () => swKodaGesperrt(cdp, stub));
    await einProbe(P_SW_APPEND_HEADING, () => swAnhaengen(cdp, stub));
    await einProbe(P_SW_MARKE, () => swMarke(cdp, stub));
    await einProbe(P_SW_FREMD, () => swFremd(cdp, stub));
    await einProbe(P_SW_NACHZUG, () => swNachzug(cdp, stub));
    await einProbe(P_SW_PERNOTE_TAGS, () => swTags(cdp, stub));
    await einProbe(P_SW_STATUS_AN, () => swStatusleiste(cdp, stub));
    // Punkte, die nur zusammen mit ihrem Partner gemessen werden, aber ausfielen: nichts gemessen statt stiller Lücke
    for (const n of [P_SW_TITEL_EMOJI, P_SW_STATUS_AUS] as const) {
      if (!bilanz.eintraege().some((p) => p.name === n)) unmeasured(n, "Partnerpunkt wurde nicht erreicht");
    }
    // Modell: echtes LM Studio
    if (OHNE_MODELL) {
      unmeasured(P_SW_LINKS, "--ohne-modell (LM-Regel der Welle 20)");
    } else {
      const modell = MODELL_W11;
      const gelistet = await cdp.evaluate<boolean>(`
        ${PLUGIN}.settings.endpoints = [{ url: "http://localhost:1234", model: ${JSON.stringify(modell)} }];
        try { return (await ${PLUGIN}.buildLlmClient().listModels()).includes(${JSON.stringify(modell)}); } catch { return false; }`);
      if (!gelistet) unmeasured(P_SW_LINKS, `Modell ${modell} nicht am Endpunkt gelistet`);
      else await einProbe(P_SW_LINKS, () => swLinks(cdp, P_SW_LINKS, null));
    }
    await einProbe(P_SW_EINGANG, () => swEingang(cdp, true));
    for (const n of [P_SW_MESSUNG] as const) {
      if (!bilanz.eintraege().some((p) => p.name === n)) unmeasured(n, "Messung wurde nicht erreicht");
    }
    record(P_SW_ENDE, true, "Abschnitt lief bis zum Ende");
  } finally {
    await stub.stop();
    await swSchliesseDialoge(cdp);
    await cdp.evaluate(`
      ${PLUGIN}.settings.endpoints = ${JSON.stringify(gesichert.endpoints)};
      ${PLUGIN}.settings.showStatusBar = ${gesichert.show}; await ${PLUGIN}.saveSettings();
      const vorher = new Set(${JSON.stringify(dateienVorher)});
      const neu = app.vault.getAllLoadedFiles().filter((f) => f.path !== "/" && !vorher.has(f.path)).map((f) => f.path).sort((a, b) => b.length - a.length);
      for (const p of neu) { const f = app.vault.getAbstractFileByPath(p); if (f) await app.vault.delete(f, true); }
      return true;`).catch(() => undefined);
  }
}

// --- Abschnitt: Ergebnis-Karte und Crew-Karte (Welle 50) --------------------------------------------------------------------
// Beide Punkte fahren die Karten im Panel gegen den zentralen Stub. Die Texte stehen in der Sprache des Treibers (en, `strings.ts`).
// Fehlt das Feature, werden sie rot; „nichts gemessen“ heißt nur: Crew ungültig, Lauf ohne Ergebnis oder Panel zu.

/** Die Zeile der Crew-Liste mit genau diesem Namen (Ausdruck im Renderer). */
const w50Zeile = (name: string): string =>
  `[...(${PANEL})?.querySelectorAll(".vault-crews-team-row") ?? []].find((r) => r.querySelector(".vault-crews-team-name")?.textContent.trim() === ${JSON.stringify(name)})`;

/** Ein frisch geöffnetes Panel (ein altes zeigt noch das Ergebnis eines früheren Laufs). */
async function w50Panel(cdp: Cdp): Promise<boolean> {
  await cdp.evaluate(`app.workspace.detachLeavesOfType("vault-crews-panel"); await ${PLUGIN}.activatePanel(); return true;`);
  return wartetAuf(cdp, `(${PANEL})?.querySelector(".vault-crews-team-list, .vault-crews-empty")`);
}

/** Liegt `pfad` in einem Markdown-Blatt des Hauptbereichs? */
const w50ImHauptbereich = (pfad: string): string =>
  `app.workspace.getLeavesOfType("markdown").some((l) => l.view.file?.path === ${JSON.stringify(pfad)} && l.getRoot() === app.workspace.rootSplit)`;

async function w50Ergebnis(cdp: Cdp, stub: LlmStub): Promise<void> {
  const id = "zz-w50-ergebnis";
  const AENDERN = "zz-w50/aendern.md";
  const GLEICH = "zz-w50/gleich.md";
  await swSchreibe(cdp, { [AENDERN]: "---\ntype: old\n---\nText A\n", [GLEICH]: "---\ntype: letter\n---\nText B\n" });
  await swOrdner(cdp, ["zz-w50/neu"]);
  await swCacheBereit(cdp, [AENDERN, GLEICH]);
  const problem = await swCrew(cdp, id, swTeam({ name: "ZZ W50 Ergebnis", scope: ["zz-w50/**/*.md"], maxWrites: 5,
    tasks: ["  - id: collect", "    kind: collector", "    collector: vault.read", "    params:", `      paths: [${AENDERN}, ${GLEICH}]`,
      "  - id: neu", "    kind: llm", `    agent: ${SW_AGENT_ID}`, "    inputs: [collect]", "    instruction: ZZW50NEU Lege eine Notiz an.",
      "    output:", "      family: notes.create", "      folder: zz-w50/neu", "      max_items: 1", "    on_error: abort",
      "  - id: anlegen", "    kind: actions", "    inputs: [neu]", "    allowed_actions: [note.create]",
      "  - id: set", "    kind: llm", `    agent: ${SW_AGENT_ID}`, "    inputs: [collect]", "    instruction: ZZW50SET Setze den Typ.",
      "    output:", "      family: frontmatter.set", "      allowed_keys: [type]", "    on_error: abort",
      "  - id: apply", "    kind: actions", "    inputs: [set]", "    allowed_actions: [frontmatter.patch]", "    allowed_keys: [type]"] }));
  if (problem) { unmeasured(P_W50_ERGEBNIS, `Crew ungültig: ${problem}`); return; }
  stub.setzeAntwort((a) => "```json\n" + JSON.stringify({ items: a.body.includes("ZZW50NEU")
    ? [{ title: "zz-w50-neu", body: "Neue Notiz." }]
    : [{ path: AENDERN, set: { type: "letter" } }, { path: GLEICH, set: { type: "letter" } }] }) + "\n```");
  if (!(await w50Panel(cdp))) { unmeasured(P_W50_ERGEBNIS, `Panel zeigt keine Crew-Liste · ${await panelBefund(cdp)}`); return; }
  const lauf = await swLauf(cdp, id, 60_000);
  if (!lauf.info || !(await wartetAuf(cdp, `(${PANEL})?.querySelector(".vault-crews-summary-files")`, 8000))) {
    unmeasured(P_W50_ERGEBNIS, `kein Ergebnis oder keine Ergebnis-Karte (Status ${lauf.info?.status ?? "keiner"}) · ${swKurz(lauf.notice, 120)}`);
    return;
  }
  const karte = await cdp.evaluate<{ dateien: string; zeilen: { pfad: string; zusatz: string | null; knopf: string | null }[] }>(`
    const p = ${PANEL};
    return { dateien: p.querySelector(".vault-crews-summary-files")?.textContent ?? "",
      zeilen: [...p.querySelectorAll(".vault-crews-file")].map((z) => ({ pfad: z.querySelector("a")?.textContent ?? "",
        zusatz: z.querySelector(".vault-crews-file-note")?.textContent ?? null, knopf: z.querySelector(".vault-crews-file-change > summary")?.textContent ?? null })) };`);
  const zeile = (teil: string): { pfad: string; zusatz: string | null; knopf: string | null } | undefined => karte.zeilen.find((z) => z.pfad.includes(teil));
  const neu = zeile("zz-w50/neu/");
  const geaendert = zeile(AENDERN);
  const gleich = zeile(GLEICH);
  const zeilenOk = karte.zeilen.length === 3 && neu?.zusatz === "new" && geaendert?.zusatz === "changed" && gleich?.zusatz === "unchanged"
    && geaendert.knopf === "Show change" && neu.knopf === null && gleich.knopf === null;
  const zaehlerOk = karte.dateien === "2 file(s) written";
  // „Show change“: erst nach dem Aufklappen steht der Vergleich da.
  const AUFKLAPPEN = `[...(${PANEL})?.querySelectorAll(".vault-crews-file") ?? []].find((z) => z.querySelector("a")?.textContent === ${JSON.stringify(AENDERN)})?.querySelector(".vault-crews-file-change")`;
  await cdp.evaluate(`(${AUFKLAPPEN})?.querySelector("summary")?.click(); return true;`);
  await wartetAuf(cdp, `(${AUFKLAPPEN})?.querySelector(".okit-redline")`, 4000);
  const vergleich = await cdp.evaluate<{ offen: boolean; weg: string; dazu: string }>(`
    const d = ${AUFKLAPPEN};
    const text = (s) => [...(d?.querySelectorAll(s) ?? [])].map((e) => e.textContent).join("|");
    return { offen: Boolean(d?.open), weg: text(".okit-redline-del"), dazu: text(".okit-redline-ins") };`);
  const vergleichOk = vergleich.offen && vergleich.weg.includes("old") && vergleich.dazu.includes("letter");
  await vsBild(cdp, "w50-ergebnis-karte");
  // Klick auf den Namen: vorher ist die Notiz nirgends offen, der Fokus liegt im Panel.
  await cdp.evaluate(`app.workspace.detachLeavesOfType("markdown"); const l = app.workspace.getLeavesOfType("vault-crews-panel")[0]; if (l) app.workspace.setActiveLeaf(l, { focus: true }); return true;`);
  await cdp.evaluate(`[...(${PANEL})?.querySelectorAll(".vault-crews-file a") ?? []].find((a) => a.textContent === ${JSON.stringify(AENDERN)})?.click(); return true;`);
  const geoeffnet = await wartetAuf(cdp, w50ImHauptbereich(AENDERN), 5000);
  record(P_W50_ERGEBNIS, zeilenOk && zaehlerOk && vergleichOk && geoeffnet,
    `Zeilen ${JSON.stringify(karte.zeilen)} · Zähler „${karte.dateien}“ · Vergleich offen ${String(vergleich.offen)}, entfernt „${swKurz(vergleich.weg, 40)}“, eingefügt „${swKurz(vergleich.dazu, 40)}“ · Notiz im Hauptbereich offen: ${String(geoeffnet)}`);
}

async function w50Crewkarte(cdp: Cdp, stub: LlmStub): Promise<void> {
  const root = await swRoot(cdp);
  const FEHLT = "zz-w50-gibt-es-nicht";
  const team = (name: string, collector: string[]): string => swTeam({ name, scope: ["zz-w50/**/*.md"],
    tasks: ["  - id: collect", "    kind: collector", ...collector,
      "  - id: set", "    kind: llm", `    agent: ${SW_AGENT_ID}`, "    inputs: [collect]", "    instruction: Setze den Typ.",
      "    output:", "      family: frontmatter.set", "      allowed_keys: [type]", "    on_error: abort",
      "  - id: apply", "    kind: actions", "    inputs: [set]", "    allowed_actions: [frontmatter.patch]", "    allowed_keys: [type]"] });
  await swSchreibe(cdp, { "zz-w50/quelle.md": "Quelle\n" });
  const gutProblem = await swCrew(cdp, "zz-w50-karte", team("ZZ W50 Karte", ["    collector: vault.read", "    params:", "      paths: [zz-w50/quelle.md]"]));
  const fehltProblem = await swCrew(cdp, "zz-w50-ordner", team("ZZ W50 Ordner", ["    collector: tasknotes.query", "    params:", `      folder: ${FEHLT}`]));
  if (gutProblem || fehltProblem) { unmeasured(P_W50_CREWKARTE, `Crew ungültig: ${gutProblem ?? fehltProblem}`); return; }
  if (!(await w50Panel(cdp)) || !(await wartetAuf(cdp, `${w50Zeile("ZZ W50 Karte")} && ${w50Zeile("ZZ W50 Ordner")}`))) {
    unmeasured(P_W50_CREWKARTE, `die beiden Crews stehen nicht in der Liste · ${await panelBefund(cdp)}`);
    return;
  }
  const meldung = await cdp.evaluate<{ fehlt: string | null; gut: string | null }>(`
    return { fehlt: ${w50Zeile("ZZ W50 Ordner")}.querySelector(".vault-crews-team-problem-text")?.textContent ?? null,
      gut: ${w50Zeile("ZZ W50 Karte")}.querySelector(".vault-crews-team-problem-text")?.textContent ?? null };`);
  const meldungOk = meldung.fehlt === `The folder ${FEHLT} does not exist.` && meldung.gut === null;
  await cdp.evaluate(`${w50Zeile("ZZ W50 Ordner")}.scrollIntoView({ block: "center" }); return true;`);
  await vsBild(cdp, "w50-crew-karte");
  const datei = `${root}/teams/zz-w50-karte.md`;
  const anfragenVorher = stub.anfragen().filter((a) => a.route === "chat").length;
  await cdp.evaluate(`app.workspace.detachLeavesOfType("markdown"); delete ${PLUGIN}.lastRuns["zz-w50-karte"]; return true;`);
  const geklickt = await cdp.evaluate<boolean>(`const b = ${w50Zeile("ZZ W50 Karte")}.querySelector("button.vault-crews-edit"); if (!b || b.textContent.trim() !== "Edit") return false; b.click(); return true;`);
  const geoeffnet = geklickt && await wartetAuf(cdp, w50ImHauptbereich(datei), 5000);
  // Ein Lauf, den der Klick doch anstieße, wäre nach dieser Frist in der Schlange oder am Stub.
  await new Promise((r) => setTimeout(r, 1500));
  const lief = await cdp.evaluate<boolean>(`return ${PLUGIN}.queue.isBusy() === true || Boolean(${PLUGIN}.lastRuns["zz-w50-karte"]);`);
  const anfragen = stub.anfragen().filter((a) => a.route === "chat").length - anfragenVorher;
  record(P_W50_CREWKARTE, meldungOk && geoeffnet && !lief && anfragen === 0,
    `Meldung auf der Karte mit fehlendem Ordner: ${JSON.stringify(meldung.fehlt)} (Gegenprobe ohne Fehler: ${JSON.stringify(meldung.gut)}) · Knopf „Edit“ da: ${String(geklickt)} · Crew-Datei offen: ${String(geoeffnet)} · Lauf gestartet: ${String(lief)}, Modellanfragen ${anfragen}`);
}

async function abschnittW50(cdp: Cdp): Promise<void> {
  const gesichert = await cdp.evaluate<unknown>(`return JSON.parse(JSON.stringify(${PLUGIN}.settings.endpoints));`);
  const stub = await startLlmStub({ models: ["fake-modell"] });
  const dateienVorher = await cdp.evaluate<string[]>(`return app.vault.getAllLoadedFiles().map((f) => f.path);`);
  try {
    await cdp.evaluate(`${PLUGIN}.settings.endpoints = [{ url: "http://127.0.0.1:${stub.port}/v1", model: "fake-modell" }]; return true;`);
    for (const [name, punkt] of [[P_W50_ERGEBNIS, w50Ergebnis], [P_W50_CREWKARTE, w50Crewkarte]] as const) {
      try { await punkt(cdp, stub); } catch (e) {
        if (e instanceof AbbruchAusnahme || istAbgebrochen()) throw e;
        unmeasured(name, `Treiberfehler: ${swKurz(e instanceof Error ? e.message : String(e), 200)}`);
      }
    }
  } finally {
    await stub.stop();
    await swSchliesseDialoge(cdp);
    await cdp.evaluate(`
      app.workspace.detachLeavesOfType("markdown"); app.workspace.detachLeavesOfType("vault-crews-panel");
      ${PLUGIN}.settings.endpoints = ${JSON.stringify(gesichert)}; await ${PLUGIN}.saveSettings();
      const vorher = new Set(${JSON.stringify(dateienVorher)});
      const neu = app.vault.getAllLoadedFiles().filter((f) => f.path !== "/" && !vorher.has(f.path)).map((f) => f.path).sort((a, b) => b.length - a.length);
      for (const p of neu) { const f = app.vault.getAbstractFileByPath(p); if (f) await app.vault.delete(f, true); }
      await ${PLUGIN}.refreshTeams();
      return true;`).catch(() => undefined);
  }
}

// --- Abschnitt: Offene Notiz (Welle 50) --------------------------------------------------------------------------------------
// Obsidian sichert eine offene Notiz erst zwei Sekunden nach dem letzten Tastendruck. In dieser Zeit steht auf der Platte der alte Text, und genau dann startet hier der Lauf (Stub, Antwort
// sofort). Getipptes und eine fremde Änderung führt Obsidian meist selbst zusammen (die Punkte „Anhängen“ und „Eigenschaft setzen“ sind auch an 0.39.0 grün). Verloren geht etwas, wenn es die Notiz im
// selben Moment sichert, in dem die Crew schreibt, vor allem beim Wechsel zu einer anderen Notiz; das stellen die Punkte „Notizwechsel“ her. Jeder Punkt prüft seine Voraussetzung selbst: War das Getippte beim Start schon gesichert, gilt der Punkt als nicht gemessen (CORE-TEST-22). Gegenprobe: 0.39.0.

const ON_TIPP = "EBEN GETIPPT";

/** Öffnet die Notiz in einem eigenen Tab im Quelltext-Editor und wartet, bis sie dort steht. */
async function onOeffne(cdp: Cdp, pfad: string): Promise<boolean> {
  await cdp.evaluate(`
    const f = app.vault.getAbstractFileByPath(${JSON.stringify(pfad)});
    const leaf = app.workspace.getLeaf("tab");
    await leaf.openFile(f, { state: { mode: "source", source: true }, active: true });
    window.__zzOffen = leaf;
    return true;`);
  return wartetAuf(cdp, `window.__zzOffen?.view?.file?.path === ${JSON.stringify(pfad)} && window.__zzOffen.view.editor`, 6000);
}

async function onSchliesse(cdp: Cdp): Promise<void> {
  await cdp.evaluate(`window.__zzOffen?.detach(); delete window.__zzOffen; return true;`).catch(() => undefined);
}

/** Tippt in den offenen Editor (ersetzt `alt` durch `neu`) und startet im selben Zug den Lauf. Liefert, ob die Platte da noch den alten Stand hatte. */
async function onTippeUndStarte(cdp: Cdp, crew: string, pfad: string, alt: string, neu: string): Promise<boolean> {
  return cdp.evaluate<boolean>(`
    const ed = window.__zzOffen.view.editor;
    const text = ed.getValue(); const i = text.indexOf(${JSON.stringify(alt)});
    if (i < 0) throw new Error("Stelle zum Tippen fehlt");
    ed.replaceRange(${JSON.stringify(neu)}, ed.offsetToPos(i), ed.offsetToPos(i + ${alt.length}));
    const platte = await app.vault.adapter.read(${JSON.stringify(pfad)});
    delete ${PLUGIN}.lastRuns[${JSON.stringify(crew)}]; ${PLUGIN}.runCrew(${JSON.stringify(crew)});
    return !platte.includes(${JSON.stringify(neu)}) && ed.getValue().includes(${JSON.stringify(neu)});`);
}

/** Wartet auf das Ende des Laufs und danach länger als Obsidians Sicherungsfrist: erst dann zeigt die Platte, wer gewonnen hat. */
async function onErgebnis(cdp: Cdp, crew: string): Promise<{ status: string; aktionen: string[]; runId: string }> {
  const info = await pollUntil<{ runId: string; status: string }>(cdp, `return ${PLUGIN}.lastRuns[${JSON.stringify(crew)}] ?? null;`, 40_000, 200);
  await new Promise((r) => setTimeout(r, 3500));
  if (!info) return { status: "kein Ergebnis", aktionen: [], runId: "" };
  const root = await swRoot(cdp);
  const state = await cdp.evaluate<string | null>(`const p = ${JSON.stringify(`${root}/runs/${info.runId}/state.json`)}; return (await app.vault.adapter.exists(p)) ? await app.vault.adapter.read(p) : null;`);
  const tasks = state ? (JSON.parse(state) as NonNullable<SwLauf["state"]>).tasks : [];
  return { status: info.status, runId: info.runId, aktionen: tasks.flatMap((t) => t.outcomes ?? []).map((o) => `${o.result}${o.reason ? ` (${swKurz(o.reason, 160)})` : ""}`) };
}

const onPlatte = (cdp: Cdp, pfad: string): Promise<string> => cdp.evaluate<string>(`return app.vault.adapter.read(${JSON.stringify(pfad)});`);

function onCrewAnhaengen(name: string, pfad: string): string {
  return swTeam({ name, scope: ["Offen/**/*.md"], maxWrites: 2,
    tasks: ["  - id: collect", "    kind: collector", "    collector: vault.read", "    params:", `      paths: [${pfad}]`,
      "  - id: txt", "    kind: llm", `    agent: ${SW_AGENT_ID}`, "    inputs: [collect]", "    instruction: Schreibe eine Zeile.", "    output:", "      family: text.append", "    on_error: abort",
      "  - id: apply", "    kind: actions", "    inputs: [txt]", "    allowed_actions: [note.append]", `    target: ${pfad}`] });
}

/** Setzt `status` auf den Notizen eines Ordners, die laut Eigenschaft noch offen sind. */
function onCrewFeld(name: string, ordner: string, wo: string[] = []): string {
  return swTeam({ name, scope: ["Offen/**/*.md"], maxWrites: 2,
    tasks: ["  - id: collect", "    kind: collector", "    collector: tasknotes.query", "    params:", `      folder: ${ordner}`, "      limit: 5", "      fields: [status]", ...wo, "      include_content: true",
      "  - id: setze", "    kind: llm", `    agent: ${SW_AGENT_ID}`, "    inputs: [collect]", "    instruction: Setze den Status.", "    output:", "      family: frontmatter.set", "      allowed_keys: [status]",
      "      values:", "        status: { from: list, list: [offen, laeuft, fertig] }", "    on_error: abort",
      "  - id: apply", "    kind: actions", "    inputs: [setze]", "    allowed_actions: [frontmatter.patch]", "    allowed_keys: [status]"] });
}

const onAntwortFeld = (pfad: string) => () => "```json\n" + JSON.stringify({ items: [{ path: pfad, set: { status: "laeuft" } }] }) + "\n```";

/** Legt Notiz und Crew an, öffnet die Notiz. `null` heißt bereit, sonst der Grund, warum nicht gemessen wird. */
async function onBereit(cdp: Cdp, crew: string, team: string, pfad: string, text: string): Promise<string | null> {
  await swSchreibe(cdp, { [pfad]: text });
  await swCacheBereit(cdp, [pfad]);
  const problem = await swCrew(cdp, crew, team);
  if (problem) return `Crew ungültig: ${problem}`;
  return (await onOeffne(cdp, pfad)) ? null : "Notiz ließ sich nicht öffnen";
}

async function onAnhaengen(cdp: Cdp, stub: LlmStub): Promise<void> {
  const id = "zz-on-append", pfad = "Offen/append.md", original = "# Offen\n\nerste Zeile\n";
  stub.setzeAntwort(() => "- vom Lauf angehängt");
  const grund = await onBereit(cdp, id, onCrewAnhaengen("ZZ ON Append", pfad), pfad, original);
  if (grund) { unmeasured(P_ON_APPEND, grund); return; }
  const ungesichert = await onTippeUndStarte(cdp, id, pfad, "erste Zeile", `erste Zeile ${ON_TIPP}`);
  const r = await onErgebnis(cdp, id); const text = await onPlatte(cdp, pfad);
  if (!ungesichert) { unmeasured(P_ON_APPEND, "das Getippte war beim Start schon gesichert"); return; }
  record(P_ON_APPEND, text.includes(ON_TIPP) && text.includes("vom Lauf angehängt"), `Status ${r.status}, ${r.aktionen.join(" ; ")} · Getipptes ${String(text.includes(ON_TIPP))}, Angehängtes ${String(text.includes("vom Lauf angehängt"))} · Platte „${swKurz(text, 120)}“`);
  // Rückgängig: Getippt wurde VOR dem Lauf, also gehört es zum Stand, der zurückkommt.
  if (r.status !== "ok") { unmeasured(P_ON_UNDO, `Lauf ${r.status}`); return; }
  const u = await swRueckgaengig(cdp, id); await new Promise((f) => setTimeout(f, 2500));
  const danach = await onPlatte(cdp, pfad);
  record(P_ON_UNDO, danach === original.replace("erste Zeile", `erste Zeile ${ON_TIPP}`), `geklickt ${String(u.geklickt)}, Zeilen ${u.zeilen.map((z) => `${z.name} Haken ${String(z.haken)}`).join("; ")} · Platte danach „${swKurz(danach, 120)}“`);
}

async function onFeld(cdp: Cdp, stub: LlmStub): Promise<void> {
  const id = "zz-on-feld", pfad = "Offen/feld/a.md";
  stub.setzeAntwort(onAntwortFeld(pfad));
  const grund = await onBereit(cdp, id, onCrewFeld("ZZ ON Feld", "Offen/feld"), pfad, "---\nstatus: offen\n---\nText der Notiz\n");
  if (grund) { unmeasured(P_ON_FELD, grund); return; }
  const ungesichert = await onTippeUndStarte(cdp, id, pfad, "Text der Notiz", `Text der Notiz ${ON_TIPP}`);
  const r = await onErgebnis(cdp, id); const text = await onPlatte(cdp, pfad);
  if (!ungesichert) { unmeasured(P_ON_FELD, "das Getippte war beim Start schon gesichert"); return; }
  record(P_ON_FELD, text.includes(ON_TIPP) && /^status: laeuft$/m.test(text), `Status ${r.status}, ${r.aktionen.join(" ; ")} · Platte „${swKurz(text, 120)}“`);
}

/** Der Lauf nimmt nur offene Notizen. Wer eben „fertig“ eingetragen hat, darf nicht auf „laeuft“ zurückgesetzt werden. */
async function onWert(cdp: Cdp, stub: LlmStub): Promise<void> {
  const id = "zz-on-wert", pfad = "Offen/wert/a.md";
  stub.setzeAntwort(onAntwortFeld(pfad));
  const grund = await onBereit(cdp, id, onCrewFeld("ZZ ON Wert", "Offen/wert", ["      where: { status: [offen] }"]), pfad, "---\nstatus: offen\n---\nText\n");
  if (grund) { unmeasured(P_ON_WERT, grund); return; }
  const ungesichert = await onTippeUndStarte(cdp, id, pfad, "status: offen", "status: fertig");
  const r = await onErgebnis(cdp, id); const text = await onPlatte(cdp, pfad);
  if (!ungesichert) { unmeasured(P_ON_WERT, "die Änderung war beim Start schon gesichert"); return; }
  record(P_ON_WERT, /^status: fertig$/m.test(text) && !r.aktionen.some((a) => a.startsWith("applied")), `Status ${r.status}, ${r.aktionen.join(" ; ") || "keine Aktion"} · Platte „${swKurz(text, 80)}“`);
}

/** Hängt sich in Obsidians Dateizugriff: bremst jedes Schreiben dieser Notiz (wie ein Vault auf einer langsameren Platte) und ruft `dann`, sobald ein Schreiben beginnt, dessen Pfad und Text passen. */
async function onHaken(cdp: Cdp, o: { pfad: string; bremse: number; ende: string; marke: string; versatz: number; dann: string }): Promise<void> {
  await cdp.evaluate(`
    const a = app.vault.adapter, echt = a.fsPromises, voll = a.getFullPath(${JSON.stringify(o.pfad)});
    window.__zzHaken = { weg: () => { a.fsPromises = echt; }, ausgeloest: false };
    a.fsPromises = new Proxy(echt, { get: (z, k) => k !== "writeFile" ? Reflect.get(z, k) : async (p, inhalt, ...rest) => {
      if (!window.__zzHaken.ausgeloest && String(p).endsWith(${JSON.stringify(o.ende)}) && String(inhalt).includes(${JSON.stringify(o.marke)})) {
        window.__zzHaken.ausgeloest = true;
        window.setTimeout(() => { ${o.dann} }, ${o.versatz});
      }
      if (p === voll) await new Promise((r) => window.setTimeout(r, ${o.bremse}));
      return z.writeFile(p, inhalt, ...rest);
    } });
    return true;`);
}

async function onHakenWeg(cdp: Cdp): Promise<boolean> {
  return cdp.evaluate<boolean>(`const h = window.__zzHaken; h?.weg(); delete window.__zzHaken; return h?.ausgeloest === true;`);
}

const ON_VERSATZ = [0, 4, 8, 12] as const;

/** Tippen, Lauf starten, und in dem Moment, in dem die Crew schreibt, im selben Tab eine andere Notiz öffnen: Obsidian sichert dabei die alte Notiz mit dem Stand, den ihr Editor kennt. */
async function onWechsel(cdp: Cdp, stub: LlmStub, punkt: Punktname, art: "append" | "feld"): Promise<void> {
  const id = `zz-on-wechsel-${art}`, pfad = `Offen/wechsel-${art}/a.md`, marke = art === "append" ? "vom Lauf angehängt" : "status: laeuft";
  const original = "---\nstatus: offen\n---\nText der Notiz\n";
  stub.setzeAntwort(art === "append" ? () => "- vom Lauf angehängt" : onAntwortFeld(pfad));
  await swSchreibe(cdp, { "Offen/andere.md": "# Andere\n" });
  const bericht: string[] = []; let verloren = 0, gemessen = 0;
  for (const versatz of ON_VERSATZ) {
    const grund = await onBereit(cdp, id, art === "append" ? onCrewAnhaengen("ZZ ON Wechsel", pfad) : onCrewFeld("ZZ ON Wechsel", `Offen/wechsel-${art}`), pfad, original);
    if (grund) { unmeasured(punkt, grund); return; }
    await onHaken(cdp, { pfad, bremse: 15, ende: pfad, marke, versatz, dann: `window.__zzOffen.openFile(app.vault.getAbstractFileByPath("Offen/andere.md"));` });
    let r: Awaited<ReturnType<typeof onErgebnis>>; let ausgeloest = false; let ungesichert = false;
    try {
      ungesichert = await onTippeUndStarte(cdp, id, pfad, "Text der Notiz", `Text der Notiz ${ON_TIPP}`);
      r = await onErgebnis(cdp, id);
    } finally { ausgeloest = await onHakenWeg(cdp); }
    const text = await onPlatte(cdp, pfad);
    await onSchliesse(cdp);
    if (!ausgeloest || !ungesichert) { bericht.push(`${versatz} ms: nicht gültig (gewechselt ${String(ausgeloest)}, ungesichert ${String(ungesichert)})`); continue; }
    gemessen++;
    const da = text.includes(marke), getippt = text.includes(ON_TIPP);
    if (!da || !getippt) verloren++;
    bericht.push(`${versatz} ms: ${r.status}${da ? "" : `, Änderung der Crew FEHLT (${r.aktionen.join(" ; ")})`}${getippt ? "" : ", Getipptes FEHLT"}`);
  }
  if (gemessen === 0) { unmeasured(punkt, bericht.join(" · ")); return; }
  record(punkt, verloren === 0, `${verloren} von ${gemessen} Läufen mit Verlust · ${bericht.join(" · ")}`);
}

/** Ein anderer Schreiber (Abgleich, anderes Plugin) setzt „fertig“, während der Lauf seine Notizen einsammelt: Obsidians Index kennt dann noch „offen“, der Text schon „fertig“. */
async function onIndex(cdp: Cdp, stub: LlmStub): Promise<void> {
  const id = "zz-on-index", pfad = "Offen/index/a.md";
  stub.setzeAntwort(onAntwortFeld(pfad));
  const bericht: string[] = []; let ueberschrieben = 0, gemessen = 0;
  for (const versatz of [0, 2, 5, 10]) {
    await swSchreibe(cdp, { [pfad]: "---\nstatus: offen\n---\nText\n" });
    await wartetAuf(cdp, `app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(${JSON.stringify(pfad)}))?.frontmatter?.status === "offen"`, 8000);
    const problem = await swCrew(cdp, id, onCrewFeld("ZZ ON Index", "Offen/index", ["      where: { status: [offen] }"]));
    if (problem) { unmeasured(P_ON_LISTE, `Crew ungültig: ${problem}`); return; }
    await onHaken(cdp, { pfad, bremse: 0, ende: "/state.json", marke: "", versatz, dann: `app.vault.modify(app.vault.getAbstractFileByPath(${JSON.stringify(pfad)}), "---\\nstatus: fertig\\n---\\nText\\n");` });
    let r: Awaited<ReturnType<typeof onErgebnis>>; let ausgeloest = false;
    try {
      await cdp.evaluate(`delete ${PLUGIN}.lastRuns[${JSON.stringify(id)}]; ${PLUGIN}.runCrew(${JSON.stringify(id)}); return true;`);
      r = await onErgebnis(cdp, id);
    } finally { ausgeloest = await onHakenWeg(cdp); }
    const text = await onPlatte(cdp, pfad);
    if (!ausgeloest) { bericht.push(`${versatz} ms: nicht gültig`); continue; }
    gemessen++;
    const bleibt = /^status: fertig$/m.test(text);
    if (!bleibt) ueberschrieben++;
    bericht.push(`${versatz} ms: ${r.status}, ${r.aktionen.map((a) => a.slice(0, 60)).join(" ; ") || "keine Aktion"}${bleibt ? "" : ", neuer Wert ÜBERSCHRIEBEN"}`);
  }
  if (gemessen === 0) { unmeasured(P_ON_LISTE, bericht.join(" · ")); return; }
  record(P_ON_LISTE, ueberschrieben === 0, `${ueberschrieben} von ${gemessen} Läufen überschreiben · ${bericht.join(" · ")}`);
}

async function onLatin1(cdp: Cdp, stub: LlmStub, basis: string): Promise<void> {
  const id = "zz-on-latin1", pfad = "Offen/latin1.md";
  stub.setzeAntwort(() => "- vom Lauf angehängt");
  await swSchreibe(cdp, { [pfad]: "Platzhalter\n" });
  const bytes = Buffer.from("# Größe\n\nÜbermäßig schön\n", "latin1");
  writeFileSync(join(basis, pfad), bytes);
  await wartetAuf(cdp, `(await app.vault.adapter.stat(${JSON.stringify(pfad)}))?.size === ${bytes.length} && app.vault.getAbstractFileByPath(${JSON.stringify(pfad)}).stat.size === ${bytes.length}`, 8000);
  const problem = await swCrew(cdp, id, onCrewAnhaengen("ZZ ON Latin1", pfad));
  if (problem) { unmeasured(P_ON_LATIN1, `Crew ungültig: ${problem}`); return; }
  await cdp.evaluate(`delete ${PLUGIN}.lastRuns[${JSON.stringify(id)}]; ${PLUGIN}.runCrew(${JSON.stringify(id)}); return true;`);
  const r = await onErgebnis(cdp, id);
  const danach = readFileSync(join(basis, pfad));
  record(P_ON_LATIN1, danach.equals(bytes), `Status ${r.status}, ${r.aktionen.join(" ; ")} · ${bytes.length} Bytes vorher, ${danach.length} nachher, gleich ${String(danach.equals(bytes))}`);
}

/** Die Datei ist während des Laufs schreibgeschützt, das Sichern scheitert also wirklich. Danach wird sie wieder frei, und Rückgängig muss die Zeile auch aus dem Editor nehmen. */
async function onGesperrt(cdp: Cdp, stub: LlmStub, basis: string): Promise<void> {
  const id = "zz-on-gesperrt", pfad = "Offen/gesperrt.md", original = "# Gesperrt\n\nText\n";
  stub.setzeAntwort(() => "- vom Lauf angehängt");
  const grund = await onBereit(cdp, id, onCrewAnhaengen("ZZ ON Gesperrt", pfad), pfad, original);
  if (grund) { unmeasured(P_ON_GESPERRT, grund); return; }
  const datei = join(basis, pfad);
  chmodSync(datei, 0o444);
  let r: Awaited<ReturnType<typeof onErgebnis>>; let imEditor = "";
  try {
    await cdp.evaluate(`delete ${PLUGIN}.lastRuns[${JSON.stringify(id)}]; ${PLUGIN}.runCrew(${JSON.stringify(id)}); return true;`);
    r = await onErgebnis(cdp, id);
    imEditor = await cdp.evaluate<string>(`return window.__zzOffen.view.editor.getValue();`);
  } finally { chmodSync(datei, 0o644); }
  const stehtDa = imEditor.includes("vom Lauf angehängt");
  const u = await swRueckgaengig(cdp, id); await new Promise((f) => setTimeout(f, 2500));
  const danach = await cdp.evaluate<string>(`return window.__zzOffen.view.editor.getValue();`); const platte = await onPlatte(cdp, pfad);
  // Entweder steht der Text im Editor und der Grund sagt es, oder er steht nirgends. Schlecht ist nur: er steht da, und niemand sagt es.
  const gesagt = /open note/i.test(r.aktionen.join(" "));
  record(P_ON_GESPERRT, r.status !== "ok" && stehtDa === gesagt && danach === original && platte === original,
    `Status ${r.status}, ${r.aktionen.join(" ; ")} · im Editor ${String(stehtDa)}, Grund nennt die offene Notiz ${String(gesagt)} · Rückgängig geklickt ${String(u.geklickt)} · danach Editor wie vorher ${String(danach === original)}, Platte ${String(platte === original)}`);
}

async function abschnittOffen(cdp: Cdp, basis: string): Promise<void> {
  const gesichert = await cdp.evaluate<unknown>(`return JSON.parse(JSON.stringify(${PLUGIN}.settings.endpoints));`);
  const stub = await startLlmStub({ models: ["fake-modell"] });
  try {
    await cdp.evaluate(`${PLUGIN}.settings.endpoints = [{ url: "http://127.0.0.1:${stub.port}/v1", model: "fake-modell" }]; return true;`);
    const einProbe = async (namen: readonly Punktname[], fn: () => Promise<void>): Promise<void> => {
      let grund = "Punkt wurde nicht erreicht";
      try { await fn(); } catch (e) { grund = `Treiberfehler: ${swKurz(e instanceof Error ? e.message : String(e), 200)}`; await swSchliesseDialoge(cdp); }
      for (const n of namen) if (!bilanz.eintraege().some((p) => p.name === n)) unmeasured(n, grund);
      stub.setzeAntwort(undefined);
      await onHakenWeg(cdp).catch(() => undefined);
      await onSchliesse(cdp);
    };
    await einProbe([P_ON_APPEND, P_ON_UNDO], () => onAnhaengen(cdp, stub));
    await einProbe([P_ON_FELD], () => onFeld(cdp, stub));
    await einProbe([P_ON_WECHSEL], () => onWechsel(cdp, stub, P_ON_WECHSEL, "append"));
    await einProbe([P_ON_WECHSEL_FELD], () => onWechsel(cdp, stub, P_ON_WECHSEL_FELD, "feld"));
    await einProbe([P_ON_WERT], () => onWert(cdp, stub));
    await einProbe([P_ON_LISTE], () => onIndex(cdp, stub));
    await einProbe([P_ON_LATIN1], () => onLatin1(cdp, stub, basis));
    await einProbe([P_ON_GESPERRT], () => onGesperrt(cdp, stub, basis));
    record(P_ON_ENDE, true, "Abschnitt lief bis zum Ende");
  } finally {
    await stub.stop();
    await swSchliesseDialoge(cdp);
    await onSchliesse(cdp);
    await cdp.evaluate(`${PLUGIN}.settings.endpoints = ${JSON.stringify(gesichert)}; await ${PLUGIN}.saveSettings(); return true;`).catch(() => undefined);
  }
}

// --- Abschnitt: Plugin-API ---------------------------------------------------------------------------------------------------
// Die API wird so gerufen wie von einem Nachbar-Plugin: aus dem Renderer über `app.plugins.plugins["vault-crews"].api`. Das Modell ist der
// zentrale Stub; „hängend“ heißt: Kopfzeilen, dann kein Byte, der Lauf endet erst durch den Abbruch.

const API = `${PLUGIN}.api`;
const API_OHNE_FRAGE = "ZZAPIOHNE";
const API_KLASSE = "classify-transcript";
const API_METHODEN = ["list", "status", "run", "wait", "abort", "on", "validate", "template", "crewFileKind", "tools", "executeTool"] as const;
const API_AUFGABE = "Send the contract";
const API_BEREICH = ["**/* (transcript)*.md", "**/* (PDF transcript)*.md", "Transcripts/**/*.md", "Tasks/**/*.md"];
const API_NOTIZ = "---\ntags: [scan]\n---\nDear Sir, please find the contract attached.\n";

interface ApiZusammenfassung { ticket?: string; runId?: string | null; crewId?: string; caller?: string; status?: string; writes?: number; errorKind?: string | null; error?: string; frist?: boolean }
interface ApiAnnahme { ticket?: string; position?: number; error?: string; frist?: boolean }

/** Ein Ausdruck im Renderer mit `api` und `frist(p)`: kein Versprechen der API darf den Treiber hängen lassen. */
async function apiRuf<T>(cdp: Cdp, koerper: string): Promise<T> {
  return cdp.evaluate<T>(`
    const api = ${API};
    const frist = (p, ms = 20000) => Promise.race([p, new Promise((r) => setTimeout(() => r({ frist: true }), ms))]);
    ${koerper}`);
}
const apiStart = (cdp: Cdp, crew: string, notizen: string[] | null, caller = "gui-smoke"): Promise<ApiAnnahme> =>
  apiRuf<ApiAnnahme>(cdp, `return await frist(api.run(${JSON.stringify(crew)}, ${JSON.stringify(notizen === null ? { caller } : { caller, notes: notizen })}));`);
const apiWarte = (cdp: Cdp, ticket: string): Promise<ApiZusammenfassung> => apiRuf<ApiZusammenfassung>(cdp, `return await frist(api.wait(${JSON.stringify(ticket)}));`);
const apiAbbruch = (cdp: Cdp, ticket: string): Promise<{ aborted?: boolean; error?: string }> => apiRuf(cdp, `return await frist(api.abort(${JSON.stringify(ticket)}));`);
const apiStand = (cdp: Cdp): Promise<{ running: { ticket: string; crewId: string } | null; queued: number }> => apiRuf(cdp, `return api.status();`);

/** Alles Wartende verfällt, der laufende Lauf wird abgebrochen: der nächste Punkt beginnt bei leerer Schlange. */
async function apiLeeren(cdp: Cdp, tickets: string[]): Promise<void> {
  for (const t of [...tickets].reverse()) await apiAbbruch(cdp, t).catch(() => undefined);
  await cdp.evaluate(`${PLUGIN}.abortCurrentRun?.(); return true;`).catch(() => undefined);
  await wartetAuf(cdp, `${PLUGIN}.queue.isBusy() === false`, 10_000).catch(() => undefined);
}

function apiAntwort(a: { body: string }): string {
  const pfad = /(?:Transcripts|Other)\/api-[a-z0-9-]+(?: \(transcript\))?\.md/.exec(a.body)?.[0] ?? "Transcripts/api-a.md";
  if (a.body.includes("Write a summary of at most")) return "## Summary\n- A letter.";
  // Nur der Brief aus `apiAblage` setzt eine Aufgabe; sonst antwortet das Modell wie verlangt mit einer leeren Liste.
  if (a.body.includes("Name the tasks the text explicitly sets")) return "```json\n" + JSON.stringify({ items: pfad.includes("api-brief") ? [{ title: API_AUFGABE, body: "Contract, by Friday." }] : [] }) + "\n```";
  if (a.body.includes("Give the folder it belongs in")) return "```json\n" + JSON.stringify({ items: [{ path: pfad, to: "Transcripts" }] }) + "\n```";
  const set = a.body.includes(API_OHNE_FRAGE) ? { type: "note" } : { type: "letter", tags: ["paper"] };
  return "```json\n" + JSON.stringify({ items: [{ path: pfad, set }] }) + "\n```";
}

async function apiVorbereiten(cdp: Cdp): Promise<string | null> {
  const root = await swRoot(cdp);
  await cdp.evaluate(`${PLUGIN}.installExamples(); return true;`);
  // Der Befehl gibt nichts zurück: erst die Dateien abwarten, dann die Vorschau abschalten.
  const beispiele = [`${root}/teams/${API_KLASSE}.md`, `${root}/teams/sort-inbox.md`, `${root}/agents/transcript-curator.md`];
  if (!await swCacheBereit(cdp, beispiele, 15_000)) return `Beispiel-Crew ${API_KLASSE} wurde nicht installiert`;
  await swVorschauSchalter(cdp, false);
  await swSchreibe(cdp, {
    "Transcripts/api-a.md": API_NOTIZ, "Transcripts/api-b.md": API_NOTIZ, "Transcripts/api-c.md": API_NOTIZ, "Transcripts/api-tool.md": API_NOTIZ,
    "Transcripts/api-ohne.md": API_NOTIZ, "Other/api-out.md": API_NOTIZ, "Other/api-tags.md": "---\ntags: [paper]\n---\nTag list.\n",
    [`${root}/teams/zz-api-kaputt.md`]: "---\ncrew-kind: team\nname: ZZ API broken\n---\n",
  });
  const ohne = await swCrew(cdp, "zz-api-ohne", swTeam({
    name: "ZZ API no input", scope: ["Transcripts/**/*.md"],
    tasks: ["  - id: collect", "    kind: collector", "    collector: vault.read", "    params:", "      paths: [Transcripts/api-ohne.md]",
      "  - id: classify", "    kind: llm", `    agent: ${SW_AGENT_ID}`, "    inputs: [collect]", `    instruction: ${API_OHNE_FRAGE}`,
      "    output:", "      family: frontmatter.set", "      allowed_keys: [type]", "    on_error: abort",
      "  - id: apply", "    kind: actions", "    inputs: [classify]", "    allowed_actions: [frontmatter.patch]", "    allowed_keys: [type]"],
  }));
  if (ohne) return `Crew zz-api-ohne ungültig: ${ohne}`;
  await swCacheBereit(cdp, [`${root}/teams/${API_KLASSE}.md`, `${root}/agents/transcript-curator.md`, `${root}/teams/zz-api-kaputt.md`, "Other/api-tags.md", "Transcripts/api-a.md"]);
  await cdp.evaluate(`await ${PLUGIN}.refreshTeams(); return true;`);
  const problem = await cdp.evaluate<string | null>(`const t = ${PLUGIN}.teamCache.find((x) => x.id === ${JSON.stringify(API_KLASSE)}); return t ? t.problem ?? null : "nicht in der Crew-Liste";`);
  return problem ? `Beispiel-Crew ${API_KLASSE}: ${problem}` : null;
}

async function apiFlaeche(cdp: Cdp): Promise<void> {
  const f = await apiRuf<{ keys: string[]; apiVersion: unknown; version: unknown; funktionen: string[]; defs: unknown }>(cdp, `
    return { keys: Object.keys(api), apiVersion: api.apiVersion, version: api.version,
      funktionen: ${JSON.stringify(API_METHODEN)}.filter((m) => typeof api[m] === "function"), defs: api.tools({ lang: "en" }) };`);
  // Die Wächter der Bibliothek laufen hier im Treiber: Versionen, vorhandene Funktionen und die Werkzeug-Definitionen kommen aus dem Renderer.
  const abbild: Record<string, unknown> = { apiVersion: f.apiVersion, version: f.version };
  for (const m of f.funktionen) abbild[m] = () => f.defs;
  const soll = ["apiVersion", "version", ...API_METHODEN].sort();
  const namen = Array.isArray(f.defs) ? (f.defs as { name: string; writes: boolean }[]).map((d) => `${d.name}:${String(d.writes)}`) : [];
  record(P_API_FLAECHE, JSON.stringify([...f.keys].sort()) === JSON.stringify(soll) && isVaultCrewsApi(abbild) && isToolProviderApi(abbild) && namen.join(",") === "list_crews:false,run_crew:true",
    `Schlüssel ${f.keys.join(",")} · apiVersion ${String(f.apiVersion)}, version ${String(f.version)} · vault-crews-source ${String(isVaultCrewsApi(abbild))}, tool-provider ${String(isToolProviderApi(abbild))} · Werkzeuge ${namen.join(",")}`);
}

async function apiListe(cdp: Cdp): Promise<void> {
  const l = await apiRuf<{ id: string; acceptsNotes: boolean; writeScope: string[]; valid: boolean; review: boolean }[]>(cdp, `return api.list();`);
  const von = (id: string) => l.find((c) => c.id === id);
  const k = von(API_KLASSE); const o = von("zz-api-ohne"); const x = von("zz-api-kaputt");
  record(P_API_LIST,
    k?.acceptsNotes === true && k.valid && k.writeScope.join() === API_BEREICH.join() && o?.acceptsNotes === false && o.valid === true
      && x?.valid === false && x.acceptsNotes === false && x.writeScope.length === 0,
    `${l.length} Crews · ${JSON.stringify([k, o, x])}`);
}

async function apiFehler(cdp: Cdp, stub: LlmStub): Promise<void> {
  const vorher = stub.zaehler().chat;
  const e = await apiRuf<Record<string, string>>(cdp, `
    const wert = async (p) => { try { const r = await frist(p); return r.error ?? JSON.stringify(r); } catch (x) { return "geworfen: " + x; } };
    const viele = Array.from({ length: 21 }, (_, i) => "Transcripts/n" + i + ".md");
    return {
      ohneAufrufer: await wert(api.run(${JSON.stringify(API_KLASSE)}, { caller: "" })),
      pfadRaus: await wert(api.run(${JSON.stringify(API_KLASSE)}, { caller: "x", notes: ["../raus.md"] })),
      zuViele: await wert(api.run(${JSON.stringify(API_KLASSE)}, { caller: "x", notes: viele })),
      unbekannt: await wert(api.run("gibt-es-nicht", { caller: "x" })),
      kaputt: await wert(api.run("zz-api-kaputt", { caller: "x" })),
      nichtAngenommen: await wert(api.run("zz-api-ohne", { caller: "x", notes: ["Transcripts/api-a.md"] })),
      verlangt: await wert(api.run(${JSON.stringify(API_KLASSE)}, { caller: "x" })),
      warten: await wert(api.wait("nix")),
      abbrechen: await wert(api.abort("nix")),
    };`);
  const soll: Record<string, string> = { ohneAufrufer: "invalid-input", pfadRaus: "invalid-input", zuViele: "invalid-input", unbekannt: "unknown-crew", kaputt: "crew-invalid",
    nichtAngenommen: "notes-not-accepted", verlangt: "notes-required", warten: "unknown-ticket", abbrechen: "unknown-ticket" };
  const falsch = Object.keys(soll).filter((k) => e[k] !== soll[k]);
  const stand = await apiStand(cdp);
  record(P_API_FEHLER, falsch.length === 0 && stand.running === null && stand.queued === 0 && stub.zaehler().chat === vorher,
    `${JSON.stringify(e)} · abweichend: ${falsch.join(",") || "keiner"} · Chat-Anfragen dazu: ${stub.zaehler().chat - vorher}`);
}

async function apiLauf(cdp: Cdp): Promise<void> {
  const root = await swRoot(cdp);
  const r = await apiRuf<{ annahme: ApiAnnahme; ende: ApiZusammenfassung; fertig: ApiZusammenfassung[]; fortschritt: { ticket: string; taskIndex: number; taskTotal: number }[] }>(cdp, `
    const fertig = []; const fortschritt = [];
    const ab = [api.on("finished", () => { throw new Error("smoke: werfender Abonnent"); }), api.on("finished", (s) => fertig.push(s)), api.on("progress", (p) => fortschritt.push(p))];
    const annahme = await frist(api.run(${JSON.stringify(API_KLASSE)}, { caller: "gui-smoke", notes: ["Transcripts/api-a.md"] }), 5000);
    const ende = annahme.ticket ? await frist(api.wait(annahme.ticket)) : {};
    ab.forEach((f) => f());
    return { annahme, ende, fertig, fortschritt };`);
  const notiz = (await swLies(cdp, "Transcripts/api-a.md")) ?? "";
  const runMd = r.ende.runId ? await cdp.evaluate<string>(`return await app.vault.adapter.read(${JSON.stringify(root + "/runs/")} + ${JSON.stringify(r.ende.runId)} + "/run.md");`) : "";
  record(P_API_LAUF,
    r.annahme.position === 0 && r.ende.status === "ok" && r.ende.writes === 1 && r.ende.caller === "gui-smoke"
      && /type: letter/.test(notiz) && /scan/.test(notiz) && /paper/.test(notiz) && notiz.includes("- A letter.")
      && runMd.includes("- Caller: gui-smoke") && runMd.includes("Transcripts/api-a.md")
      && r.fertig.some((s) => s.ticket === r.annahme.ticket && s.status === "ok") && r.fortschritt.some((p) => p.ticket === r.annahme.ticket && p.taskIndex >= 1 && p.taskTotal === 9),
    `Annahme ${JSON.stringify(r.annahme)} · Ende ${JSON.stringify(r.ende)} · finished ${r.fertig.length}, progress ${r.fortschritt.length} · Notiz „${swKurz(notiz, 160)}"`);
}

/** Liest von der Platte, nicht aus dem Editor oder dem Zwischenspeicher der App. */
const vonPlatte = (cdp: Cdp, pfad: string): Promise<string | null> =>
  cdp.evaluate<string | null>(`const a = app.vault.adapter; return await a.exists(${JSON.stringify(pfad)}) ? await a.read(${JSON.stringify(pfad)}) : null;`);

async function apiAblage(cdp: Cdp): Promise<void> {
  const alt = "Other/api-brief (transcript).md"; const neu = "Transcripts/api-brief (transcript).md"; const aufgabe = `Tasks/${API_AUFGABE}.md`;
  await swSchreibe(cdp, { [alt]: API_NOTIZ });
  await swCacheBereit(cdp, [alt]);
  const a = await apiStart(cdp, API_KLASSE, [alt]);
  const e = a.ticket ? await apiWarte(cdp, a.ticket) : {} as ApiZusammenfassung;
  // Den Link in der neuen Aufgabe zieht Obsidian nach dem Verschieben selbst nach, das dauert einen Moment.
  const linkZeigt = await wartetAuf(cdp, `(() => { const l = app.metadataCache.getCache(${JSON.stringify(aufgabe)})?.frontmatterLinks?.[0]?.link; return l && app.metadataCache.getFirstLinkpathDest(l, ${JSON.stringify(aufgabe)})?.path === ${JSON.stringify(neu)}; })()`, 8000);
  const [altDa, notiz, text] = [await vonPlatte(cdp, alt), (await vonPlatte(cdp, neu)) ?? "", (await vonPlatte(cdp, aufgabe)) ?? ""];
  record(P_API_ABLAGE, e.status === "ok" && e.writes === 2 && altDa === null && /type: letter/.test(notiz) && notiz.includes("- A letter.") && notiz.includes("please find the contract attached")
      && /type: task/.test(text) && /status: backlog/.test(text) && text.includes("Contract, by Friday.") && linkZeigt,
    `Ende ${e.status}, ${e.writes} geschrieben · alter Ort leer ${String(altDa === null)} · abgelegt „${swKurz(notiz, 130)}“ · Aufgabe „${swKurz(text, 170)}“ · Link zeigt auf das abgelegte Transkript ${String(linkZeigt)}`);
}

/** C-1 aus der Prüfung vom 2026-12-24: Obsidian lässt `[[Name]]` bei eindeutigem Namen stehen, ein Link mit vollem Pfad würde umgeschrieben. */
async function apiSperre(cdp: Cdp): Promise<void> {
  const root = await swRoot(cdp);
  const gesperrt = "Koda/Skills/api-smoke.md"; const kurz = "api-kurz (transcript)"; const voll = "api-voll (transcript)";
  const inhalt = `---\nname: smoke\n---\nSee [[${kurz}]] and [[Other/${voll}]].\n`;
  await swSchreibe(cdp, { [`Other/${kurz}.md`]: API_NOTIZ, [`Other/${voll}.md`]: API_NOTIZ, [gesperrt]: inhalt });
  const bereit = await wartetAuf(cdp, `Object.keys(app.metadataCache.resolvedLinks[${JSON.stringify(gesperrt)}] ?? {}).length === 2`, 10_000);
  if (!bereit) { unmeasured(P_API_SPERRE, "die Links der gesperrten Datei stehen nicht im Zwischenspeicher"); return; }
  const lauf = async (name: string): Promise<{ status: string; ort: string; grund: string }> => {
    const a = await apiStart(cdp, API_KLASSE, [`Other/${name}.md`]);
    const e = a.ticket ? await apiWarte(cdp, a.ticket) : {} as ApiZusammenfassung;
    const md = e.runId ? (await vonPlatte(cdp, `${root}/runs/${e.runId}/run.md`)) ?? "" : "";
    const da = await vonPlatte(cdp, `Other/${name}.md`) !== null; const dort = await vonPlatte(cdp, `Transcripts/${name}.md`) !== null;
    return { status: e.status ?? e.error ?? "?", ort: da && !dort ? "liegen geblieben" : dort && !da ? "verschoben" : `unklar (alt ${String(da)}, neu ${String(dort)})`, grund: md.split("\n").find((z) => /off limits for crews/.test(z)) ?? "" };
  };
  const k = await lauf(kurz); const v = await lauf(voll);
  await new Promise((r) => setTimeout(r, 1500));
  const danach = await vonPlatte(cdp, gesperrt);
  record(P_API_SPERRE, k.ort === "verschoben" && k.grund === "" && v.ort === "liegen geblieben" && v.grund.includes(gesperrt) && danach === inhalt,
    `Kurzform: ${k.ort}, Status ${k.status} · voller Pfad: ${v.ort}, Status ${v.status}, Grund „${swKurz(v.grund, 200)}“ · gesperrte Datei byte-gleich ${String(danach === inhalt)}`);
}

async function apiOhneNotizen(cdp: Cdp): Promise<void> {
  const a = await apiStart(cdp, "zz-api-ohne", null);
  const e = a.ticket ? await apiWarte(cdp, a.ticket) : {} as ApiZusammenfassung;
  const notiz = (await swLies(cdp, "Transcripts/api-ohne.md")) ?? "";
  record(P_API_OHNE, e.status === "ok" && e.writes === 1 && /type: note/.test(notiz), `Annahme ${JSON.stringify(a)} · Ende ${JSON.stringify(e)} · Notiz „${swKurz(notiz, 100)}"`);
}

async function apiAusserhalb(cdp: Cdp): Promise<void> {
  const vorher = await swLies(cdp, "Other/api-out.md");
  await clearNotices(cdp);
  const a = await apiStart(cdp, API_KLASSE, ["Other/api-out.md"]);
  const e = a.ticket ? await apiWarte(cdp, a.ticket) : {} as ApiZusammenfassung;
  await new Promise((r) => setTimeout(r, 300));
  const n = await notices(cdp);
  const nachher = await swLies(cdp, "Other/api-out.md");
  record(P_API_AUSSERHALB, e.status === "failed" && e.errorKind === "consistency" && e.writes === 0 && vorher !== null && vorher === nachher && /Other\/api-out\.md is outside the crew's write_scope/.test(n),
    `Ende ${JSON.stringify(e)} · Notiz unverändert: ${String(vorher === nachher)} · Notice „${swKurz(n, 220)}"`);
}

async function apiSchlange(cdp: Cdp, stub: LlmStub): Promise<void> {
  const tickets: string[] = [];
  try {
    stub.setzeAntwort(() => ({ stille: true }));
    await cdp.evaluate(`await app.commands.executeCommandById("${PLUGIN_ID}:open-crews-panel"); return true;`);
    const anzeige = (): Promise<string> => cdp.evaluate<string>(`return ${PANEL}?.querySelector(".vault-crews-queue")?.textContent?.trim() ?? "";`);
    const a = await apiStart(cdp, API_KLASSE, ["Transcripts/api-a.md"]);
    const b = await apiStart(cdp, API_KLASSE, ["Transcripts/api-b.md"]);
    const eins = (await wartetAuf(cdp, `${PANEL}?.querySelector(".vault-crews-queue")?.textContent?.includes("1 handover waiting")`, 5000), await anzeige());
    const doppel = await apiStart(cdp, API_KLASSE, ["Transcripts/api-b.md"]);
    const c = await apiStart(cdp, "zz-api-ohne", null);
    const zwei = (await wartetAuf(cdp, `${PANEL}?.querySelector(".vault-crews-queue")?.textContent?.includes("2 handovers waiting")`, 5000), await anzeige());
    if (!a.ticket || !b.ticket || !c.ticket) { record(P_API_SCHLANGE, false, `Annahmen ${JSON.stringify([a, b, c])}`); return; }
    const bilder = process.env.SMOKE_SHOT_DIR;
    if (bilder) {
      for (const [name, theme] of [["hell", "moonstone"], ["dunkel", "obsidian"]] as const) {
        await cdp.evaluate(`app.changeTheme(${JSON.stringify(theme)}); await new Promise((r) => setTimeout(r, 500)); return true;`);
        writeFileSync(`${bilder}/panel-warteschlange-${name}.png`, await capture(cdp));
      }
      await cdp.evaluate(`app.changeTheme("moonstone"); return true;`);
    }
    tickets.push(a.ticket, b.ticket, c.ticket);
    const wartend = await apiAbbruch(cdp, b.ticket);
    const bEnde = await apiWarte(cdp, b.ticket);
    const laufend = await apiAbbruch(cdp, a.ticket);
    const aEnde = await apiWarte(cdp, a.ticket);
    const nachgerueckt = await wartetAuf(cdp, `${API}.status().running?.ticket === ${JSON.stringify(c.ticket)}`, 8000);
    await apiAbbruch(cdp, c.ticket);
    const cEnde = await apiWarte(cdp, c.ticket);
    const nochmal = await apiAbbruch(cdp, a.ticket);
    const leer = await anzeige();
    record(P_API_SCHLANGE,
      a.position === 0 && b.position === 1 && doppel.ticket === b.ticket && doppel.position === 1 && c.position === 2
        && eins.includes("1 handover waiting") && zwei.includes("2 handovers waiting") && leer === ""
        && wartend.aborted === true && bEnde.status === "aborted" && bEnde.runId === null
        && laufend.aborted === true && aEnde.status === "aborted" && typeof aEnde.runId === "string" && nachgerueckt && cEnde.status === "aborted" && nochmal.aborted === false,
      `Annahmen ${JSON.stringify([a, b, doppel, c])} · Anzeige „${eins}" / „${zwei}" / danach „${leer}" · wartend ${JSON.stringify(bEnde)} · laufend ${JSON.stringify(aEnde)} · nachgerückt ${String(nachgerueckt)} · zweiter Abbruch ${JSON.stringify(nochmal)}`);
  } finally {
    await apiLeeren(cdp, tickets);
    stub.setzeAntwort(apiAntwort);
  }
}

async function apiVoll(cdp: Cdp, stub: LlmStub): Promise<void> {
  const tickets: string[] = [];
  try {
    stub.setzeAntwort(() => ({ stille: true }));
    const r = await apiRuf<{ annahmen: ApiAnnahme[]; zuviel: ApiAnnahme; stand: { queued: number } }>(cdp, `
      const annahmen = [await frist(api.run(${JSON.stringify(API_KLASSE)}, { caller: "gui-smoke", notes: ["Transcripts/api-a.md"] }), 5000)];
      for (let i = 1; i <= 20; i++) annahmen.push(await frist(api.run(${JSON.stringify(API_KLASSE)}, { caller: "gui-smoke", notes: ["Transcripts/voll-" + i + ".md"] }), 5000));
      const zuviel = await frist(api.run(${JSON.stringify(API_KLASSE)}, { caller: "gui-smoke", notes: ["Transcripts/voll-21.md"] }), 5000);
      return { annahmen, zuviel, stand: api.status() };`);
    for (const a of r.annahmen) if (a.ticket) tickets.push(a.ticket);
    record(P_API_VOLL, tickets.length === 21 && r.annahmen.every((a, i) => a.position === i) && r.zuviel.error === "queue-full" && r.stand.queued === 20,
      `${tickets.length} angenommen, Positionen ${r.annahmen.map((a) => a.position).join(",")} · 21. wartende: ${JSON.stringify(r.zuviel)} · wartend ${r.stand.queued}`);
  } finally {
    await apiLeeren(cdp, tickets);
    stub.setzeAntwort(apiAntwort);
  }
}

async function apiGeschlossen(cdp: Cdp, stub: LlmStub, endpunkt: string): Promise<void> {
  const tickets: string[] = [];
  // Ein Port, an dem sicher niemand lauscht: ein eben angehaltener Stub.
  const tot = await startLlmStub({ models: ["fake-modell"] });
  const totPort = tot.port;
  await tot.stop();
  try {
    stub.setzeAntwort(() => ({ stille: true }));
    const a = await apiStart(cdp, API_KLASSE, ["Transcripts/api-a.md"]);
    const b = await apiStart(cdp, API_KLASSE, ["Transcripts/api-b.md"]);
    const c = await apiStart(cdp, API_KLASSE, ["Transcripts/api-c.md"]);
    if (!a.ticket || !b.ticket || !c.ticket) { record(P_API_ZU, false, `Annahmen ${JSON.stringify([a, b, c])}`); return; }
    tickets.push(a.ticket, b.ticket, c.ticket);
    await cdp.evaluate(`${PLUGIN}.settings.endpoints = [{ url: "http://127.0.0.1:${totPort}/v1", model: "fake-modell" }]; return true;`);
    await clearNotices(cdp);
    await apiAbbruch(cdp, a.ticket);
    const bEnde = await apiWarte(cdp, b.ticket);
    const cEnde = await apiWarte(cdp, c.ticket);
    await new Promise((r) => setTimeout(r, 500));
    const zahl = await cdp.evaluate<number>(`return [...document.querySelectorAll(".notice")].filter((n) => /waiting handover\\(s\\) were not run/.test(n.textContent ?? "")).length;`);
    const n = await notices(cdp);
    record(P_API_ZU, bEnde.status === "refused" && bEnde.errorKind === "endpoint_unreachable" && cEnde.status === "refused" && cEnde.errorKind === "endpoint_unreachable" && cEnde.runId === null && zahl === 1 && /1 waiting handover\(s\) were not run/.test(n),
      `zweiter ${JSON.stringify(bEnde)} · dritter ${JSON.stringify(cEnde)} · zusammengefasste Notices ${zahl} · „${swKurz(n, 240)}"`);
  } finally {
    await cdp.evaluate(`${PLUGIN}.settings.endpoints = ${endpunkt}; return true;`);
    await apiLeeren(cdp, tickets);
    stub.setzeAntwort(apiAntwort);
  }
}

async function apiWerkzeug(cdp: Cdp, stub: LlmStub): Promise<void> {
  const root = await swRoot(cdp);
  const vorher = stub.zaehler().chat;
  const r = await apiRuf<{ liste: { ok: boolean; content?: string }; ohne: { reason?: string }; nein: { reason?: string }; unbekannt: { reason?: string }; stand: { running: unknown; queued: number }; pfade: string[]; ja: { ok: boolean; content?: string; data?: ApiZusammenfassung; reason?: string }; gefragt: number; configDir: string; neinChat: boolean }>(cdp, `
    const args = { crew: ${JSON.stringify(API_KLASSE)}, notes: ["Transcripts/api-tool.md"] };
    const liste = await frist(api.executeTool("list_crews", {}, { lang: "en" }));
    const ohne = await frist(api.executeTool("run_crew", args, { lang: "en" }));
    const nein = await frist(api.executeTool("run_crew", args, { lang: "en", confirm: async () => false }));
    const unbekannt = await frist(api.executeTool("gibt_es_nicht", {}));
    const stand = api.status();
    let pfade = []; let gefragt = 0;
    const ja = await frist(api.executeTool("run_crew", args, { lang: "en", confirm: async (v) => { gefragt += 1; pfade = [...v.paths]; return true; } }), 25000);
    return { liste, ohne, nein, unbekannt, stand, pfade, ja, gefragt, configDir: app.vault.configDir };`);
  const chat = stub.zaehler().chat - vorher;
  // Die letzten zwei: beim Verschieben zieht Obsidian Links in anderen Notizen nach.
  const soll = [...API_BEREICH, `${root}/runs/**`, `${r.configDir}/plugins/${PLUGIN_ID}/**`, "**/*.md", "**/*.canvas"];
  record(P_API_TOOL,
    r.liste.ok && (r.liste.content ?? "").includes(API_KLASSE) && r.ohne.reason === "needs-confirm" && r.nein.reason === "needs-confirm" && r.unbekannt.reason === "unknown-tool"
      && r.stand.running === null && r.gefragt === 1 && JSON.stringify(r.pfade) === JSON.stringify(soll) && r.ja.ok && r.ja.data?.status === "ok" && r.ja.data.caller === "tool-provider" && chat === 4,
    `ohne confirm ${String(r.ohne.reason)}, Nein ${String(r.nein.reason)}, unbekannt ${String(r.unbekannt.reason)} · gefragt ${r.gefragt}× · Pfade ${r.pfade.join(", ")} · mit Ja ${JSON.stringify(r.ja.data ?? r.ja)} · Chat-Anfragen gesamt ${chat} (Soll 4, alle aus dem Ja)`);
}

async function apiEntladen(cdp: Cdp, stub: LlmStub): Promise<void> {
  try {
    stub.setzeAntwort(() => ({ stille: true }));
    const a = await apiStart(cdp, API_KLASSE, ["Transcripts/api-a.md"]);
    if (!a.ticket) { record(P_API_ENTLADEN, false, `Annahme ${JSON.stringify(a)}`); return; }
    const r = await apiRuf<{ offen: ApiZusammenfassung; neu: ApiAnnahme; abbruch: { error?: string }; liste: number; werkzeuge: number; stand: { running: unknown; queued: number }; frisch: boolean; frischStand: { running: unknown; queued: number } | null }>(cdp, `
      const offenesWarten = api.wait(${JSON.stringify(a.ticket)});
      await app.plugins.disablePlugin(${JSON.stringify(PLUGIN_ID)});
      const offen = await frist(offenesWarten, 5000);
      const neu = await frist(api.run(${JSON.stringify(API_KLASSE)}, { caller: "gui-smoke", notes: ["Transcripts/api-b.md"] }), 5000);
      const abbruch = await frist(api.abort(${JSON.stringify(a.ticket)}), 5000);
      const liste = api.list().length; const werkzeuge = api.tools().length; const stand = api.status();
      await new Promise((r) => setTimeout(r, 1500));
      await app.plugins.enablePlugin(${JSON.stringify(PLUGIN_ID)});
      await new Promise((r) => setTimeout(r, 900));
      const jetzt = ${API};
      return { offen, neu, abbruch, liste, werkzeuge, stand, frisch: Boolean(jetzt) && jetzt !== api, frischStand: jetzt ? jetzt.status() : null };`);
    record(P_API_ENTLADEN,
      r.offen.error === "unloaded" && r.neu.error === "unloaded" && r.abbruch.error === "unloaded" && r.liste === 0 && r.werkzeuge === 0 && r.stand.running === null
        && r.frisch && r.frischStand?.running === null && r.frischStand.queued === 0,
      JSON.stringify(r));
  } finally {
    await cdp.evaluate(`if (!app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}]) await app.plugins.enablePlugin(${JSON.stringify(PLUGIN_ID)}); return true;`).catch(() => undefined);
    stub.setzeAntwort(apiAntwort);
  }
}

async function abschnittApi(cdp: Cdp): Promise<void> {
  const gesichert = await cdp.evaluate<unknown>(`return JSON.parse(JSON.stringify(${PLUGIN}.settings.endpoints));`);
  const dateienVorher = await cdp.evaluate<string[]>(`return app.vault.getAllLoadedFiles().map((f) => f.path);`);
  const stub = await startLlmStub({ models: ["fake-modell"] });
  const endpunkt = JSON.stringify([{ url: `http://127.0.0.1:${stub.port}/v1`, model: "fake-modell" }]);
  try {
    stub.setzeAntwort(apiAntwort);
    await cdp.evaluate(`${PLUGIN}.settings.endpoints = ${endpunkt}; return true;`);
    const nicht = await apiVorbereiten(cdp);
    if (nicht) { for (const n of API_PUNKTE) unmeasured(n, nicht); return; }
    const einProbe = async (name: Punktname, fn: () => Promise<void>): Promise<void> => {
      try { await fn(); } catch (e) {
        if (e instanceof AbbruchAusnahme || istAbgebrochen()) throw e;
        await apiLeeren(cdp, []);
        stub.setzeAntwort(apiAntwort);
        unmeasured(name, `Treiberfehler: ${swKurz(e instanceof Error ? e.message : String(e), 200)}`);
      }
    };
    await einProbe(P_API_FLAECHE, () => apiFlaeche(cdp));
    await einProbe(P_API_LIST, () => apiListe(cdp));
    await einProbe(P_API_FEHLER, () => apiFehler(cdp, stub));
    await einProbe(P_API_LAUF, () => apiLauf(cdp));
    await einProbe(P_API_ABLAGE, () => apiAblage(cdp));
    await einProbe(P_API_SPERRE, () => apiSperre(cdp));
    await einProbe(P_API_OHNE, () => apiOhneNotizen(cdp));
    await einProbe(P_API_AUSSERHALB, () => apiAusserhalb(cdp));
    await einProbe(P_API_SCHLANGE, () => apiSchlange(cdp, stub));
    await einProbe(P_API_VOLL, () => apiVoll(cdp, stub));
    await einProbe(P_API_ZU, () => apiGeschlossen(cdp, stub, endpunkt));
    await einProbe(P_API_TOOL, () => apiWerkzeug(cdp, stub));
    // Zuletzt: der Punkt lädt das Plugin neu (die Einstellungen kommen danach aus data.json).
    await einProbe(P_API_ENTLADEN, () => apiEntladen(cdp, stub));
    record(P_API_ENDE, true, "Abschnitt lief bis zum Ende");
  } finally {
    await apiLeeren(cdp, []);
    await stub.stop();
    await cdp.evaluate(`
      ${PLUGIN}.settings.endpoints = ${JSON.stringify(gesichert)}; await ${PLUGIN}.saveSettings();
      const vorher = new Set(${JSON.stringify(dateienVorher)});
      const neu = app.vault.getAllLoadedFiles().filter((f) => f.path !== "/" && !vorher.has(f.path)).map((f) => f.path).sort((a, b) => b.length - a.length);
      for (const p of neu) { const f = app.vault.getAbstractFileByPath(p); if (f) await app.vault.delete(f, true); }
      return true;`).catch(() => undefined);
  }
}

const WARTEND = `document.querySelector(".workspace-leaf-content[data-type='vault-crews-panel'] .vault-crews-waiting-run")`;

/** Karten, Knopftext und Sperren des ersten wartenden Laufs in der Seitenleiste. */
async function vsStand(cdp: Cdp): Promise<{ karten: string[]; apply: string; aus: boolean } | null> {
  return cdp.evaluate(`
    const w = ${WARTEND};
    if (!w) return null;
    w.open = true;
    const b = w.querySelector(".vault-crews-summary-actions button.mod-cta");
    return { karten: [...w.querySelectorAll(".okit-review-card")].map((k) => k.innerText), apply: b.textContent, aus: b.disabled };`);
}

async function vsPanel(cdp: Cdp): Promise<boolean> {
  await cdp.evaluate(`await app.commands.executeCommandById("${PLUGIN_ID}:open-crews-panel"); return true;`);
  return wartetAuf(cdp, WARTEND, 8000);
}

async function vsBild(cdp: Cdp, name: string): Promise<void> {
  if (SHOT_VS) writeFileSync(`${SHOT_VS}/${name}.png`, await capture(cdp));
}

async function vsLauf(cdp: Cdp, notiz: string): Promise<ApiZusammenfassung> {
  const a = await apiStart(cdp, API_KLASSE, [notiz]);
  return apiWarte(cdp, a.ticket ?? "");
}

async function abschnittVorschau(cdp: Cdp): Promise<void> {
  const gesichert = await cdp.evaluate<unknown>(`return JSON.parse(JSON.stringify(${PLUGIN}.settings.endpoints));`);
  const stub = await startLlmStub({ models: ["fake-modell"] });
  try {
    stub.setzeAntwort(apiAntwort);
    await cdp.evaluate(`${PLUGIN}.settings.endpoints = ${JSON.stringify([{ url: `http://127.0.0.1:${stub.port}/v1`, model: "fake-modell" }])}; await ${PLUGIN}.saveSettings(); return true;`);
    const nicht = await apiVorbereiten(cdp);
    if (nicht) { for (const n of VS_PUNKTE) unmeasured(n, nicht); return; }
    await swVorschauSchalter(cdp, true);
    const notiz = "Transcripts/api-a.md";
    const probe = async (name: Punktname, fn: () => Promise<void>): Promise<void> => {
      try { await fn(); } catch (e) {
        if (e instanceof AbbruchAusnahme || istAbgebrochen()) throw e;
        unmeasured(name, `Treiberfehler: ${swKurz(e instanceof Error ? e.message : String(e), 240)}`);
      }
    };
    await probe(P_VS_WARTET, async () => {
      const ende = await vsLauf(cdp, notiz);
      const da = await vsPanel(cdp);
      const stand = await vsStand(cdp);
      const gleich = (await swLies(cdp, notiz)) === API_NOTIZ;
      await vsBild(cdp, "vorschau-wartet");
      record(P_VS_WARTET, ende.status === "pending" && ende.writes === 0 && da && gleich && stand?.karten.length === 2 && stand.apply === "Apply (2)" && !stand.aus,
        `Ende ${ende.status}, ${ende.writes} geschrieben · Notiz unverändert ${String(gleich)} · Karten ${stand?.karten.length} · Knopf „${stand?.apply}“ · ${swKurz((stand?.karten ?? []).join(" | "), 240)}`);
    });
    await probe(P_VS_NEUSTART, async () => {
      await pluginNeuLaden(cdp);
      await cdp.evaluate(`${PLUGIN}.settings.endpoints = ${JSON.stringify([{ url: `http://127.0.0.1:${stub.port}/v1`, model: "fake-modell" }])}; return true;`);
      const da = await vsPanel(cdp);
      const stand = await vsStand(cdp);
      record(P_VS_NEUSTART, da && stand?.apply === "Apply (2)", `Lauf sichtbar ${String(da)} · Knopf „${stand?.apply}“`);
    });
    await probe(P_VS_TEIL, async () => {
      await vsPanel(cdp);
      await cdp.evaluate(`
        const k = [...${WARTEND}.querySelectorAll(".okit-review-card")].at(-1);
        [...k.querySelectorAll("button")].find((b) => b.textContent.trim() === "Leave out").click(); return true;`);
      await new Promise((r) => setTimeout(r, 500));
      const vorher = await vsStand(cdp);
      await vsBild(cdp, "vorschau-abgewaehlt");
      await cdp.evaluate(`${WARTEND}.querySelector(".vault-crews-summary-actions button.mod-cta").click(); return true;`);
      await wartetAuf(cdp, `!${WARTEND}`, 15_000);
      const danach = (await swLies(cdp, notiz)) ?? "";
      const u = await swRueckgaengig(cdp, API_KLASSE);
      const zurueck = (await swLies(cdp, notiz)) === API_NOTIZ;
      record(P_VS_TEIL, vorher?.apply === "Apply (1)" && /type: letter/.test(danach) && !danach.includes("- A letter.") && u.geklickt && zurueck,
        `Knopf „${vorher?.apply}“ · danach „${swKurz(danach, 120)}“ · Rückgängig geklickt ${String(u.geklickt)}, byte-gleich ${String(zurueck)}`);
    });
    await probe(P_VS_VERALTET, async () => {
      await vsLauf(cdp, notiz);
      await vsPanel(cdp);
      const fremd = `${API_NOTIZ}Nachtrag von Hand.\n`;
      await swSchreibe(cdp, { [notiz]: fremd });
      await wartetAuf(cdp, `${WARTEND}?.querySelector(".vault-crews-summary-actions button.mod-cta")?.disabled === true`, 8000);
      const stand = await vsStand(cdp);
      await vsBild(cdp, "vorschau-veraltet");
      await cdp.evaluate(`[...${WARTEND}.querySelectorAll(".vault-crews-summary-actions button")].at(-1).click(); return true;`);
      const weg = await wartetAuf(cdp, `!${WARTEND}`, 10_000);
      record(P_VS_VERALTET, stand?.aus === true && weg && (await swLies(cdp, notiz)) === fremd, `Knopf „${stand?.apply}“ aus ${String(stand?.aus)} · verworfen ${String(weg)} · ${swKurz((stand?.karten ?? []).join(" | "), 160)}`);
    });
    await probe(P_VS_KNOPF, async () => {
      await swVorschauSchalter(cdp, false);
      await swSchreibe(cdp, { [notiz]: API_NOTIZ });
      await cdp.evaluate(`await app.commands.executeCommandById("${PLUGIN_ID}:open-crews-panel"); return true;`);
      await vsLauf(cdp, notiz);
      const knopf = `[...document.querySelectorAll(".workspace-leaf-content[data-type='vault-crews-panel'] button")].find((b) => b.textContent.trim().startsWith("Undo"))`;
      const vorher = await wartetAuf(cdp, `Boolean(${knopf})`, 8000);
      await cdp.evaluate(`${knopf}?.click(); return true;`);
      await wartetAuf(cdp, `Boolean(document.querySelector(".modal-container .modal-button-container"))`, 8000);
      await cdp.evaluate(`[...document.querySelectorAll(".modal-container .modal-button-container button")].find((x) => /^Restore \\d+ files?$/.test(x.textContent.trim()))?.click(); return true;`);
      const weg = await wartetAuf(cdp, `!${knopf}`, 8000);
      const zurueck = (await swLies(cdp, notiz)) === API_NOTIZ;
      await vsBild(cdp, "ergebniskarte-nach-undo");
      record(P_VS_KNOPF, vorher && weg && zurueck, `Knopf vorher ${String(vorher)}, danach weg ${String(weg)} · Notiz byte-gleich ${String(zurueck)}`);
      await swVorschauSchalter(cdp, true);
    });
    // Kein Aufruf des rohen Obsidian-Programms als Kindprozess: er kann die reguläre App mit dem echten Profil starten
    // (Dach-Task „Roher CLI-Aufruf aus Skripten …“). Bis es einen sicheren Weg gibt, bleiben die CLI-Punkte ungemessen.
    const grund = "CLI-Aufruf abgeschaltet: das rohe Programm kann die reguläre App starten";
    unmeasured(P_CLI_BEISPIELE, grund); unmeasured(P_CLI_RUN, grund);
    record(P_VS_ENDE, true, "Abschnitt lief bis zum Ende");
  } finally {
    await apiLeeren(cdp, []);
    await stub.stop();
    await cdp.evaluate(`${PLUGIN}.settings.endpoints = ${JSON.stringify(gesichert)}; await ${PLUGIN}.saveSettings(); return true;`).catch(() => undefined);
  }
}

async function main(): Promise<void> {
  if (!Number.isInteger(PORT) || PORT <= 0) {
    throw new Vorbedingung("--port <port> ist Pflicht (Zweitinstanz, siehe Kopf dieser Datei); kein Standardport.");
  }
  const cdp = await attachTo("workspace", PORT, VAULT);
  if (!cdp) {
    console.error(
      `Kein Obsidian-Fenster${VAULT ? ` fuer Vault „${VAULT}"` : ""} am Port ${PORT}.\n`
      + "Zweitinstanz starten (Rezept im Kopf dieser Datei), nicht die regulaere Instanz neu starten.",
    );
    process.exitCode = 1;
    return;
  }

  let aktiv = await cdp.evaluate<boolean>(
    `return Boolean(app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}]);`,
  );
  // Ein frisch gebauter Staging-Vault startet im Restricted Mode (und ein frisches Profil fragt
  // „Dem Ersteller vertrauen"): `bereiteInstanzVor` der zentralen Brücke bestätigt den Dialog und
  // schaltet frei — aber NUR im eigenen Staging-Vault (heißt wie das Repo oder `<repo>-<sitzung>`, `nurVault`); in einem
  // fremden Vault wäre das ein Eingriff in den Wirt, dort bleibt es beim Abbruch mit Ansage.
  if (!aktiv) {
    const r = await bereiteInstanzVor(cdp, { pluginIds: [PLUGIN_ID], nurVault: VAULT?.startsWith(`${PLUGIN_ID}-`) ? VAULT : PLUGIN_ID, sprache: "en" });
    console.log(`Instanz vorbereitet: ${r.hinweis}`);
    aktiv = r.plugins[PLUGIN_ID] === "geladen";
  }
  if (!aktiv) {
    console.error(
      `Plugin „${PLUGIN_ID}" ist im geoeffneten Vault nicht aktiv.\n`
      + `Frischer Vault im Restricted Mode? Der Treiber schaltet nur im Staging-Vault „${PLUGIN_ID}" selbst frei.`,
    );
    cdp.close();
    process.exitCode = 1;
    return;
  }

  // Die Prüfung liegt in der zentralen Brücke — sie gilt für jeden Treiber, der DOM misst.
  // Die Verbindung MUSS dabei geschlossen werden: ein offener WebSocket hält den
  // Node-Event-Loop am Leben, und der Treiber gäbe seine Abbruch-Meldung aus und liefe
  // dann ewig weiter — nach außen ununterscheidbar von einem hängenden Lauf.
  try {
    await requireVisible(cdp);
  } catch (e) {
    cdp.close();
    if (e instanceof AbbruchAusnahme) throw e;
    throw new Vorbedingung(e instanceof Error ? e.message : String(e));
  }

  // Läuft dieser Lauf gegen den eigenen Stand? Der Store-Build trägt dieselbe Versionsnummer; `ladePluginNeu` prüft mit
  // `repoMainJs` vor dem Reload, dass `main.js` im Vault der frisch gebaute Repo-Stand ist (CORE-TEST-08 a), und stellt
  // danach die Version auf der Platte neben die im Speicher (Obsidian hält den zuvor geladenen Stand).
  // Die Prüfpunkte erwarten die englische Oberfläche („Running“, nicht „Läuft“). Die Sprache setzt die Brücke (`sprache: "en"`), an BEIDEN Stellen:
  // `bereiteInstanzVor` (frisches Profil) und `ladePluginNeu` (Plugin schon aktiv, dann läuft der erste Zweig nicht).
  try {
    const neu = await ladePluginNeu(cdp, PLUGIN_ID, { repoMainJs: join(cwd(), "main.js"), sprache: "en" });
    console.log(neu.hinweis);
    if (!neu.geladen || !neu.aktuell) throw new Error(neu.hinweis);
  } catch (e) {
    cdp.close();
    if (e instanceof AbbruchAusnahme) throw e;
    throw new Vorbedingung(e instanceof Error ? e.message : String(e));
  }

  const basis = await cdp.evaluate<string>(`return app.vault.adapter.basePath;`);
  const dataPfad = `${basis}/${await cdp.evaluate<string>("return app.vault.configDir;")}/plugins/${PLUGIN_ID}/data.json`;
  const rettung = `${dataPfad}.smoke-rettung`;

  // Eine Rettungskopie aus einem VORLAUF (SIGKILL oder Absturz vor diesem Handler existierte)
  // waere sonst still gefaehrlich: weicht sie vom aktuellen data.json ab, steht dort noch die
  // Migrations-Fixtur eines fruehen Laufs — und DIESER Lauf wuerde sie gleich als "vorwert"
  // (Original) capturen und am Ende treu auf sich selbst zurueckschreiben, statt die echten
  // Einstellungen wiederherzustellen. Deshalb: vor dem Lesen von `vorwert` erst pruefen und
  // im Zweifel aus der Rettungskopie restaurieren.
  const rettungVorher = existsSync(rettung) ? readFileSync(rettung) : null;
  const aktuellVorRestore = existsSync(dataPfad) ? readFileSync(dataPfad) : null;
  const rettungWeichtAb = rettungVorher !== null
    && (aktuellVorRestore === null || !rettungVorher.equals(aktuellVorRestore));
  if (!NUR_SCHREIBEN && !NUR_MESSUNG && !NUR_API && !NUR_VORSCHAU && !NUR_W50 && !NUR_OFFEN) record(
    "Keine liegen gebliebene Rettungskopie aus einem abgebrochenen Vorlauf",
    !rettungWeichtAb,
    rettungWeichtAb
      ? `${rettung} weicht vom aktuellen data.json ab — data.json daraus wiederhergestellt`
      : "kein abweichender Rest gefunden",
  );
  if (rettungWeichtAb && rettungVorher) writeFileSync(dataPfad, rettungVorher);

  // Ein frisch aus dem Fixture gebauter Vault (`npm run shots -- --setup` entfernt data.json) hat noch keine Einstellungsdatei, und ohne
  // sie entfielen die fünf Migrationspunkte (Welle 42). Das Plugin schreibt sie selbst, mit seinen Standardwerten.
  if (!existsSync(dataPfad)) await cdp.evaluate(`await app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].saveSettings(); return true;`);

  // Der Vorwert wird VOR dem try gelesen und liegt zusaetzlich als Datei neben dem
  // Original: das `finally` laeuft bei Ctrl-C oder einem Absturz des Node-Prozesses
  // nicht mehr — und was dann im produktiven Vault stuende, waere eine Testfixtur.
  const vorwert = existsSync(dataPfad) ? readFileSync(dataPfad) : null;
  if (vorwert) copyFileSync(dataPfad, rettung);

  // Alles, was dieser Lauf am Wirt verändert, räumt EIN Schritt zurück: der Normalweg im `finally` (`zustand.schliesse()`),
  // Ctrl-C/SIGTERM über das Abbruch-Modul der Brücke (Hauptzweig gesperrt, dieser Schritt darf noch senden, danach Bilanz,
  // Exit 130). Die Rettungskopie oben bleibt die Absicherung GEGEN SIGKILL/Absturz (von Hand einspielbar).
  // Vier Sorten Zustand: data.json (Node-Seite, Migrations-Fixtur), Plugin-Einstellungen im Speicher (der Reload aus der
  // zurückgeschriebenen data.json), neue Dateien und Ordner im Vault (alles, was nach dem Start dazukam: Teams, Agents,
  // Notizen, Läufe) und der Fake-Manager im Slot. Der Hauptzweig kann nach dem Signal nicht mehr schreiben (Sperre), der alte
  // zweite Vergleich „NACH dem Reload“ entfällt. Im Abbruch wird nicht gewartet (Frist je Schritt 1 s).
  const dateienVorher = await cdp.evaluate<string[]>(`return app.vault.getAllLoadedFiles().map((f) => f.path);`);
  const zustandZurueck = async (): Promise<void> => {
    const imAbbruch = istAbgebrochen();
    await entferneFakeManager(cdp).catch(() => undefined);
    // Ein Crew-Lauf, der beim Signal im Plugin läuft, schreibt nach dem Ende des Treibers weiter (run.md, `lastRuns` und, über
    // `saveSettings` der alten Instanz, die Stub-Endpunkte in data.json) und überschriebe die Rückstellung. Gemessen 2026-10-14:
    // kill -INT im Strom-Abschnitt, danach stand `lastRuns.zz-w20` und die Stub-URL in data.json. Deshalb zuerst abbrechen und
    // höchstens 400 ms auf das Ende des Laufs warten (Frist des Schritts 1 s).
    await cdp.evaluate(`
      const p = ${PLUGIN};
      if (p && p.queue.isBusy()) {
        p.abortCurrentRun();
        for (let i = 0; i < 16 && p.queue.isBusy(); i++) await new Promise((r) => setTimeout(r, 25));
      }
      return true;`).catch(() => undefined);
    await cdp.evaluate(`
      const vorher = new Set(${JSON.stringify(dateienVorher)});
      const neu = app.vault.getAllLoadedFiles().filter((f) => f.path !== "/" && !vorher.has(f.path)).map((f) => f.path)
        .sort((a, b) => b.length - a.length);
      for (const p of neu) {
        const f = app.vault.getAbstractFileByPath(p);
        if (f) await app.vault.delete(f, true);
      }
      return neu.length;`).catch(() => undefined);
    await schliesseEinstellungen(cdp).catch(() => undefined);
    if (vorwert) {
      writeFileSync(dataPfad, vorwert);
      await pluginNeuLaden(cdp, imAbbruch ? 0 : 900).catch(() => undefined);
      const gleich = existsSync(dataPfad) && readFileSync(dataPfad).equals(vorwert);
      console.log(gleich ? "\ndata.json zurueckgeschrieben: byte-gleich" : "\ndata.json ABWEICHUNG — Rettungskopie bleibt liegen: " + rettung);
      if (gleich && !KEEP && existsSync(rettung)) rmSync(rettung);
    }
  };
  const zustand = beimAbbruch(zustandZurueck, "Wirt-Zustand zurücksetzen (data.json, Plugin neu laden, neue Vault-Dateien, Fake-Manager)");

  try {
    if (NUR_W50) {
      await abschnittW50(cdp);
    } else if (NUR_VORSCHAU) {
      await abschnittVorschau(cdp);
    } else if (NUR_OFFEN) {
      await abschnittOffen(cdp, basis);
    } else if (NUR_MESSUNG) {
      await abschnittMessung(cdp);
    } else if (NUR_API) {
      await abschnittApi(cdp);
    } else if (NUR_SCHREIBEN) {
      // Nur der Abschnitt „Schreiben“: die älteren Abschnitte (Migration, Einstellungen, Panel, Wellen) laufen im Gesamtlauf.
      await abschnittSchreiben(cdp);
    } else {
      if (vorwert) {
        await abschnittMigration(cdp, dataPfad);
      } else {
        alleUebersprungen([
          "Alte Endpunkt-Liste wird zu genau einem Eintrag",
          "Das alte globale Modell landet in der Zeile und geht nicht verloren",
          "Das globale Modellfeld existiert nicht mehr",
          "Die übrigen Einstellungen überstehen die Migration",
          "Ein kaputtes data.json-Feld reisst den Plugin-Start nicht mit",
        ], "keine data.json vorhanden");
      }

      // Ab hier gegen den ECHTEN Stand messen, nicht gegen die Migrations-Fixtur.
      if (vorwert) {
        writeFileSync(dataPfad, vorwert);
        await pluginNeuLaden(cdp);
      }
      await abschnittEinstellungen(cdp);
      await abschnittDeklarativ(cdp);
      await abschnittDrittanbieter(cdp);
      await abschnittZahlenfeld(cdp, dataPfad);
      await abschnittWelle36(cdp);
      await abschnittPanel(cdp);
      await abschnittWelle8(cdp);
      await abschnittWelle14(cdp);
      await abschnittWelle15(cdp, dataPfad);
      await abschnittWelle20(cdp);
      await abschnittModelle(cdp);
      await abschnittSchreiben(cdp);
      await abschnittApi(cdp);
      await abschnittVorschau(cdp);
      await abschnittW50(cdp);
      await abschnittOffen(cdp, basis);
    }
  } finally {
    // Zurueckschreiben und das Ergebnis MESSEN statt darauf vertrauen; nach einem Abbruch räumt das Modul auf.
    await zustand.schliesse();
    if (istAbgebrochen()) return;

    // Die Abschlusszeile trägt alle vier Zustände: ein übersprungener oder nie gemessener Punkt
    // gehört IN sie, sonst wird aus „13/13 grün" beim Zitieren ein bestandener Smoke, obwohl ein
    // Teil nie gemessen wurde. `abschluss()` setzt Exit 1 bei Rot ODER nichts gemessen.
    const ende = bilanz.abschluss();
    for (const p of bilanz.eintraege()) {
      if (p.zustand === "rot" || p.zustand === "nichts-gemessen") console.log(`  ${p.name} — ${p.detail}`);
    }
    void ende;
    cdp.close();
  }
}

runDriver(async () => {
  try {
    await main();
  } catch (e) {
    if (e instanceof Vorbedingung) {
      console.error(`\nAbbruch — Umgebungsbedingung nicht erfüllt:\n${e.message}`);
      process.exitCode = 2;   // eigener Code: nicht gemessen ist nicht dasselbe wie durchgefallen
    } else {
      throw e;
    }
  }
});
