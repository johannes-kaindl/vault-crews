---
plugin: vault-crews
bereich: internal
summary: "Zwei Teile: was der Treiber npm run smoke:gui misst, und was Hand und Auge vorbehalten bleibt."
---

# Smoke-Checkliste

Zwei Teile: was der Treiber `npm run smoke:gui` **misst**, und was Hand und Auge vorbehalten bleibt. Die Aufteilung ist keine Bequemlichkeit — automatisiert wird, was mechanisch entscheidbar ist; „sieht gut aus" bleibt beim Menschen.

## Automatisiert — `npm run smoke:gui -- --vault <name>`

⚠️ **Der Smoke läuft in einer Zweitinstanz, nie in der regulären Instanz.** Obsidian ist geteilte Infrastruktur: ein `quit` oder `activate` trifft die Instanz, an der möglicherweise eine andere Session arbeitet. Das Startrezept (eigenes `--user-data-dir`, eigener Port, aktuelle `.asar`, Vertrauensdialog) steht im Kopf von `tools/obsidian-cdp/cdp.ts`, in der `AGENTS.md` des Dachs (§ Staging-Vaults) und in der README der Brücke (§ Zweitinstanz und Obsidian-CLI) und wird hier nicht kopiert. Der Treiber (`scripts/gui-smoke.ts`) hängt sich per Chrome DevTools Protocol an diese Instanz; der Kopf der Datei hat die Befehle für dieses Repo. Danach den Stand bauen und einspielen:

```bash
OBSIDIAN_PLUGIN_DIR="$STAGING_VAULTS_DIR/vault-crews/.obsidian/plugins/vault-crews" npm run deploy
```

> ⚠️ **In einer Welle mit Strom-Regel („kein Lauf lädt oder rechnet ein Modell“) immer mit `--ohne-modell`.** Ohne den Flag schickt der Punkt „echtes Modell“ (w11) ein POST an `http://localhost:1234` und lädt dort ein Modell (gemessen 2026-10-14, Welle 22: zwei Läufe luden `qwen2.5-coder-7b` in LM Studio). Der Punkt zählt mit dem Flag als „nichts gemessen“ und gehört in die gesammelte Modell-Runde: `npm run smoke:gui -- --vault vault-crews --port <port>` ohne Flag, erwartet grün.

> **Das Fenster muss sichtbar sein — und zwar unverdeckt.** macOS meldet ein vollständig verdecktes Fenster als *occluded*, und Chromium macht daraus `visibilityState: "hidden"`; der DOM misst dann nichts. Der Treiber holt das verbundene Fenster selbst nach vorn (`requireVisible`) und bricht, wenn das nicht gelingt, **mit Ansage ab** (Exit-Code 2) statt rote Prüfpunkte zu melden — „ich konnte nicht messen" ist kein Befund am Prüfling. Der Treiber prüft außerdem vor dem ersten Punkt, dass `main.js` im Vault der gebaute Repo-Stand ist (`ladePluginNeu` mit `repoMainJs`); sonst bricht er ebenfalls ab. Ctrl-C räumt auf (Abbruch-Modul der Brücke): `data.json` zurück, neue Vault-Dateien weg, Bilanz mit „nichts gemessen“ für die nicht erreichten Punkte, Exit 130.

> **Den Exit-Code des Deploys prüfen.** `npm run deploy` baut mit `tsc --noEmit` davor: bei einem Typfehler bricht es ab und die **alte** `main.js` bleibt im Vault liegen — der Smoke misst dann einen Stand, den es im Quellbaum nicht mehr gibt. Genau so lief die erste Gegenprobe am 2026-08-17 grün durch, obwohl zwei Fixes ausgebaut waren.

Sind mehrere Vaults offen, ist `--vault` Pflicht; ohne ihn kann der Treiber im falschen Fenster landen.

### Was gemessen wird

**Migration der `data.json`** (der Teil, der still Schaden anrichten könnte — der Treiber spielt dafür eine Alt-Fassung ein und stellt danach das Original wieder her, mit Rettungskopie daneben und byte-Vergleich im Protokoll):

1. Alte Endpunkt-Liste wird zu genau einem Eintrag
2. Das alte globale Modell landet in der Zeile und geht nicht verloren
3. Das globale Modellfeld existiert danach nicht mehr
4. Die übrigen Einstellungen überstehen die Migration
5. Ein kaputtes `data.json`-Feld reißt den Plugin-Start nicht mit

**Einstellungs-Tab** (was der Obsidian-Mock nicht sehen kann):

6. Einstellungs-Tab öffnet
7. Endpunkt-Zeile zeichnet ein URL-Feld
8. Endpunkt-Zeile zeichnet ein Schlüsselfeld
9. Endpunkt-Zeile zeichnet ein Modellfeld
10. Die Sperrliste ist ein mehrzeiliges Textfeld
11. Kein roher Übersetzungs-Schlüssel im Tab
12. Kein globales Feld „Standardmodell" mehr
13. Ein gesetzter Schlüssel führt zum Drittanbieter-Hinweis

**Modellanzeige je Crew** (Abschnitt „Modelle“, Welle 27 und 28; das Panel zeigt je Crew Modell und Denkstufe jedes Agenten, nur lesend):

- V-a bis V-c: die Zeilen der Beispiel-Crews und einer eigenen Crew mit und ohne `model:`; kein Schalter, nur ein Link
- V-d: bei schmaler Panelbreite läuft die Anzeige nicht über
- V-e: der Aufklapp-Zustand übersteht ein Neuzeichnen (eine andere Crew bleibt zu)
- V-f: der Link führt in die Einstellungen dieses Plugins
- V-g: nach einem Lauf gegen einen Stub mit zwei Modellen nennt die Zeile „zuletzt benutzt“ das Modell, das **am Draht** ankam (die Persona wünscht das zweite, die Endpunkt-Zeile steht auf dem ersten), auch bei schmaler Panelbreite
- V-h: vor dem ersten Lauf fehlt die Zeile (der Block steht dann schon da), nach dem Lauf steht sie

Mit `SMOKE_SHOT_DIR=<Ordner>` legt V-g die Zeile als `modelle-letzter-lauf-breit.png` und `-schmal.png` zur Sichtprüfung ab.

**Offene Notiz** (Welle 50; `npm run smoke:gui -- --vault vault-crews --port <port> --nur-offen --ohne-modell`, im Gesamtlauf der letzte Abschnitt): was ein Lauf mit einer Notiz macht, in der gerade getippt wurde. Alle Punkte fahren gegen den Stub mit sofortiger Antwort, damit der Lauf schreibt, bevor Obsidian (zwei Sekunden nach dem letzten Tastendruck) sichert. Ein Punkt gilt nur, wenn das Getippte beim Start noch nicht auf der Platte stand.

- **Anhängen**, **Eigenschaft setzen**: Getipptes und Änderung stehen beide auf der Platte. Beide dürften auch an 0.39.0 grün sein, Obsidian mischt hier selbst; sie sind die Kontrolle für die nächsten zwei.
- **Notizwechsel genau beim Schreiben** (Anhängen und Eigenschaft, je vier Zeitpunkte 0 bis 12 ms): Der Treiber hängt sich in Obsidians Dateizugriff, bremst das Schreiben dieser Notiz um 15 ms und öffnet im selben Tab eine andere Notiz, sobald die Crew schreibt.
- **Eben getippte Eigenschaft**, **Eigenschaft ändert sich während des Einsammelns**: Der Lauf arbeitet nicht mit dem alten Wert und meldet nichts als geschrieben, was nicht dasteht.
- **Rückgängig** stellt den Text samt eben Getipptem her und hat den Haken gesetzt.
- **Latin-1**: Die Bytes bleiben gleich. **Nicht zu sichern** (Datei schreibgeschützt): Steht der Text schon in der offenen Notiz, sagt es der Grund, und Rückgängig nimmt ihn heraus.

**Schreiben** (Schritt 1 „Crew schreibt“; `npm run smoke:gui -- --vault vault-crews --port <port> --nur-schreiben [--ohne-modell] [--messung <n>] [--modell <id>]`, im Gesamtlauf ist der Abschnitt der letzte). Der Wegwerf-Vault ist ein Klon (`scripts/clone-vault.sh`), in dem nur dieses Plugin aktiviert ist. Die Punkte mit Stub fahren gegen den zentralen LLM-Stub mit festen Antworten (kein Modell), die mit Modell gegen LM Studio (`--modell`, Standard `google/gemma-4-e4b`; geladen vor dem Lauf, entladen danach):

- **Verschieben zieht Links nach**: `Inbox/a.md` und `Dritte.md` mit `[[a]]` und `[[Inbox/a]]`; nach dem Lauf lösen beide Verweise auf `Ziel/a.md` auf, nach „Rückgängig“ wieder auf `Inbox/a.md`. Einmal mit fester Antwort, einmal mit dem Modell (wählt es `none`, ist der Punkt „nichts gemessen“, bis zu dreimal wiederholt). Gegenprobe: bei ausgeschaltetem „Automatically update internal links“ bleibt der Verweis, wie er war (die Zusage der Doku „wie in den Einstellungen“). Zweite Gegenprobe: der Schlüssel `alwaysUpdateLinks` wird im Arbeitsspeicher entfernt (Einstellung nie berührt, Obsidian fällt auf seinen Standard „aus“ zurück); die Crew mit `note.move` wird verweigert.
- **Rückgängig bei gelöschtem altem Ordner**: die Rücknahme scheitert oder gelingt in sich stimmig (keine Notiz geht verloren, der Lauf bleibt rückgängig-fähig, ein zweiter Versuch nach Neuanlage des Ordners gelingt).
- **Lauf verwerfen** (der Treiber legt dafür einen Altlauf unter `undo/` an): Ein Lauf, von dessen Einträgen keiner zurückgeholt werden kann (alter Pfad eines Zugs neu belegt, gesperrter Pfad), führt beim „Rückgängig“ zum Dialog „Lauf verwerfen?“ mit den Gründen („old path is taken“, „its path must not be written“). Abbrechen: der Lauf bleibt. Verwerfen entfernt nur den Stand dieses Laufs. Handteil: den Dialog als Bild ansehen.
- **`notes.create`**: ein Titel mit führendem Punkt und einer mit Sonderzeichen gehen durch die Namensrichtlinie (nichts bleibt unsichtbar auf der Platte liegen); ein Titel nur aus Emoji wird vom Schema abgelehnt (`invalid_output`).
- **`text.append` mit `heading`**: der Text steht unter der Überschrift und vor der nächsten, „Rückgängig“ stellt das Original her; eine nicht vorhandene Überschrift schreibt nichts.
- **`per_note` mit `values: { tags: { from: tags } }` und `add_to: [tags]`**: bestehende Tags bleiben, die neuen stehen im MetadataCache (`getTags()`-Zähler und `frontmatter.tags`).
- **Statusleiste** (Schalter `showStatusBar`, echter Klick auf den Schalter in den Einstellungen): an zeigt während eines Laufs den Zähler `⚙ i/n`, aus hängt den Eintrag ab, wieder an legt ihn neu an.
- **Beispiel-Crew „Eingangsordner einsortieren“** (`sort-inbox`) mit acht Notizen und dem lokalen Modell: Lauf endet `ok` oder `partial`, jede verschobene Notiz liegt in einem der Zielordner, der vorhandene Tag bleibt. Dazu die **Messung**: dieselbe Crew zehnmal auf demselben Satz von acht Notizen mit bekanntem Soll-Ziel; die Zahlen stehen in `docs/internal/decisions.md`, bei `SMOKE_MESS_DIR` zusätzlich als JSON.

Seit Welle 42 dazu drei Stub-Punkte: `text.append` unter einer offenen Änderungsmarke (Aktion scheitert, Notiz byte-gleich); eine fremde Änderung während eines Laufs (im Rückgängig-Dialog ohne Haken, sie bleibt stehen); ein Verschieben, nachdem derselbe Lauf eine verlinkende Notiz geschrieben hat, samt einer mitverschobenen, die auf die erste verweist (alle Zeilen angehakt, Rückgängig stellt alle Originale her; danach kein Dialog „Discard run?“, die Lauf-Schlange ist frei, der Lauf nicht mehr rückgängig-fähig).

**Plugin-API** (`npm run smoke:gui -- --vault vault-crews --port <port> --nur-api`, im Gesamtlauf nach „Schreiben“; zentraler LLM-Stub, kein Modell). Die API wird aus dem Renderer gerufen wie von einem Nachbar-Plugin. Gemessen werden: die Fläche des Objekts samt beiden Kit-Verträgen; `list` mit Übergabe-Crew, Crew ohne `input.notes` und kaputter Crew; jeder erreichbare Fehlerwert ohne Start; ein Lauf der Beispiel-Crew „Classify transcript“ mit übergebener Notiz (`wait`, `finished`, `progress`, werfender Abonnent, `run.md`); dieselbe Crew auf einem Transkript neben seiner Quelle (abgelegt, Aufgabe als eigene Notiz, deren Link nach dem Verschieben auf das Transkript zeigt, alles von der Platte gelesen); Verschieben an einer gesperrten Koda-Datei vorbei (Kurzform: verschoben, voller Pfad: bleibt liegen mit Grund, gesperrte Datei byte-gleich); ein Lauf ohne Notizen; eine Notiz außerhalb des `write_scope`; Schlange mit Position, Panel-Anzeige, Doppeleintrag und Abbruch wartend und laufend; `queue-full`; das Schließen der Schlange bei totem Endpunkt mit genau einer zusammengefassten Notice; die Werkzeuge mit und ohne Bestätigung; das Entladen.

**Ergebnis-Karte und Crew-Karte** (`--nur-w50`, auch im Gesamtlauf; zentraler LLM-Stub, kein Modell). Ergebnis-Karte: je Datei neu, geändert oder unverändert, die unveränderte zählt nicht als geschrieben, „Show change“ klappt den Vergleich auf, der Name öffnet die Notiz im Hauptbereich. Crew-Karte: „Edit“ öffnet die Crew-Datei ohne Lauf, ein fehlender Collector-Ordner steht als Text auf der Karte. Mit `SMOKE_SHOT_DIR` legen beide Punkte ein Bild ab (`w50-ergebnis-karte.png`, `w50-crew-karte.png`).

### Durchläufe

| Datum | Obsidian | Ergebnis | Gegenprobe |
|---|---|---|---|
| 2026-08-17 | 1.13.7 | 13/13 | 12/13 bei ausgebautem `delete defaultModel`; 12/13 bei ausgebautem `Array.isArray`-Guard — je genau der betroffene Punkt. Der Sichtbarkeits-Guard brach bei verdecktem Fenster mit Exit 2 ab, ohne einen einzigen Prüfpunkt rot zu melden |
| 2026-11-16 | 1.15.1 | Abschnitt „Schreiben“ (`--nur-schreiben`): 12 grün · 0 rot · 0 nichts gemessen · 1 übersprungen (die Messreihe, eigener Lauf mit `--nur-messung --messung 10`: 1/1 grün, Zahlen in `docs/internal/decisions.md`) | Die ersten Läufe waren 3 grün · 6 rot: bei ausgeschaltetem Linknachzug wartete ein Lauf auf den Dialog „Update links“, und alle Punkte dahinter liefen gegen diesen hängenden Lauf; der Treiber klickt den Dialog jetzt selbst und misst ihn als eigenen Punkt |
| 2026-11-16 | 1.15.1 | Abschnitt „Schreiben“ (`--nur-schreiben --messung 0`) nach dem Preflight `links_not_followed`: 12 grün · 0 rot · 0 nichts gemessen · 1 übersprungen (die Messreihe) | Der Punkt „Gegenprobe alwaysUpdateLinks aus“ misst jetzt die Verweigerung: Lauf `refused`/`links_not_followed`, kein Dialog „Update links“, `runActive` aus, Notiz unberührt, keine aktive Sperre; mit der Einstellung an läuft dieselbe Crew durch. Ein erster Lauf war rot, weil der Treiber eine vorhandene (inaktive) Sperrdatei als Sperre zählte |
| 2026-11-16 | 1.15.1 | Abschnitt „Schreiben“ (`--nur-schreiben --ohne-modell --messung 0`) nach den Review-Korrekturen (Undo-Vorab-Abbild, `alwaysUpdateLinks` nicht lesbar = aus, geschwärzte Rohantworten): 11 grün · 0 rot · 3 nichts gemessen (die beiden Punkte mit Modell und die Messreihe, `--ohne-modell`) · 0 übersprungen | Neuer Punkt „Einstellung nie berührt“: nach dem Entfernen des Schlüssels liefert `getConfig` `false`, die Crew wird `refused`/`links_not_followed`, kein Dialog, Notiz unberührt |
| 2026-12-02 | 1.15.1 | Gesamtlauf nach der Floor-Hebung (`--ohne-modell --messung 0`): 110 grün · 0 rot · 8 übersprungen · 4 nichts gemessen (die Modellpunkte); die Einstellungsseite zeichnet 32 Zeilen aus den Definitionen | Dazu Bilder der Einstellungsseite hell und dunkel (vier Ausschnitte je Theme, kein Überlauf) |
| 2026-12-02 | 1.15.1 | Gesamtlauf mit der Plugin-API v1 samt Befunden aus dem Gegenlesen (`--ohne-modell --messung 0`, Stand 62cc546): 127 grün · 0 rot · 3 übersprungen · 4 nichts gemessen (die Modellpunkte); darin die 12 Punkte „Plugin-API“ | Crew-Ordner `nest/inner` Zeichen für Zeichen ins Einstellungsfeld getippt: der Schrägstrich bleibt im Feld, gespeichert wird bis zum nächsten Zeichen ohne ihn. Bilder der Anzeige wartender Übergaben hell und dunkel angesehen (`--nur-api` mit `SMOKE_SHOT_DIR`: 12 grün) |
| 2026-12-05 | 1.15.1 | Gesamtlauf nach dem Umzug in die Kit-App (`--ohne-modell --messung 0`, Kit-Stand 92500415): 127 grün · 0 rot · 3 übersprungen · 4 nichts gemessen (die Modellpunkte). Auf einem frisch aus dem Fixture gebauten Vault ohne `data.json` sind es 122 grün und 8 übersprungen: die fünf Migrationspunkte brauchen eine vom Plugin gespeicherte `data.json` | In derselben Instanz davor: `koda-agent` 0.42.0 zeigt die Werkzeuge `list_crews` und `run_crew` unter „From the plugin vault-crews“; Hauptansicht und Einstellungsseite hell und dunkel angesehen |
| 2026-12-24 | 1.16.2 | Gesamtlauf auf obsidian-kit 0.166.0 (`--ohne-modell --messung 0`, Stand f322f84): 138 grün · 0 rot · 2 übersprungen · 6 nichts gemessen (vier Modellpunkte, zwei CLI-Punkte: in der Zweitinstanz abgeschaltet) | Neu: „Kodas Skills und die Rollen im gemeinsamen Ordner sind gesperrt“, mit `Koda/Notes` als Gegenprobe. Seit dem Lauf kamen nur Kopfzeilen in `docs/` dazu |
| — | — | Abschnitt „Offene Notiz“ (`--nur-offen --ohne-modell`): noch nicht gefahren | Vorgesehene Gegenprobe: das veröffentlichte 0.39.0 |

Der erste Lauf fand drei Befunde: zwei waren Mängel des Treibers (das Schlüsselfeld ist `type="password"`, der Drittanbieter-Hinweis ist ein Icon statt Fließtext), einer war echt — das abgeschaffte `defaultModel` blieb nach der Migration im Settings-Objekt liegen und wurde bei jedem Speichern zurückgeschrieben. 409 grüne Tests sahen das nicht: sie prüften die Migrationsfunktion, nicht den Ladepfad.

Die Gegenprobe deckte einen **vierten** auf, diesmal wieder im Treiber: der Punkt „kaputtes `data.json`" fragte nur `endpoints.length > 0` — und ein String hat eine Länge. Er blieb deshalb grün, während `endpoints` der rohe String `"http://kaputt"` war. Seitdem prüft er `Array.isArray`.

## Von Hand — was der Treiber nicht abnimmt

Läuft **immer** gegen einen Vault, in dem Datenverlust verschmerzbar ist. Der Snapshot-Undo braucht seit 0.2.0 kein git-Repo mehr.

Der Build wird per `OBSIDIAN_PLUGIN_DIR=<Vault>/.obsidian/plugins/vault-crews npm run deploy` in den Klon kopiert. Wer den Installationsweg statt des Builds smoken will, nimmt den `anysource-sideloader` (er kann Gitea/Forgejo nachweislich); ob BRAT eine Nicht-GitHub-Forge bedient, ist ungeprüft. Der Wegwerf-Klon entsteht mit `scripts/clone-vault.sh`, das den Quell-Vault nur liest.

1. Command **„Install example crews"** ausführen.
2. **Mehrere** Beispiel-Crews laufen lassen (es gibt vier: Task-Triage, Daily-Briefing, Notiz-Tagger, Reifegrad-Tagger — nicht nur eine).
3. **Undo** testen (Panel → Verlauf → Rückgängig): Der Dialog nennt je Datei, was geschieht; nach dem Bestätigen stehen geänderte Notizen im Vorzustand, erzeugte liegen im Papierkorb. Der Stand des Laufs liegt unter `.obsidian/plugins/vault-crews/snapshots/by-run/` und bleibt nach dem Rückgängig liegen (er dünnt mit der eingestellten Tiefe aus); Läufe bis 0.34.0 liegen unter `undo/` und werden nie umgeschrieben. Zusatz: eine Notiz **nach** dem Lauf editieren, dann Undo → ihre Zeile steht ohne Haken („changed since“). Befehl „Stände dieser Datei“ an einer geschriebenen Notiz: Liste, Vergleich, „Ganzen Lauf zurückholen“.
4. **(Optional) Gegen laufendes Ollama** (`http://localhost:11434/v1`): Endpunkt eintragen, eine Crew laufen lassen. Ohne `OLLAMA_ORIGINS` erscheint kein Live-Token-Ticker (Non-Stream-Fallback), das Ergebnis kommt trotzdem.
5. „Abort current run" **mitten in einem Lauf** auslösen — das Partial bleibt im Vault (undo-bar), `run.md` zeigt `status: aborted` + `error_kind: aborted`.
6. **Live-Token-Streaming ansehen** (seit 0.8.0): während eines Laufs zeigt die Sidebar Token-Text; der aufgeklappte „Thinking"-Bereich bleibt beim ersten Content-Token offen.
7. **Gehosteter Endpunkt** (seit 0.9.0, nur mit echtem Schlüssel prüfbar): zweite Zeile mit Schlüssel eintragen, lokalen Endpunkt ausschalten, eine Crew laufen lassen. Danach `run.md` gegenlesen — dort darf **kein** Schlüssel stehen. Seit 0.14.0 zusätzlich `data.json` ansehen: dort steht eine `secretId`, kein `apiKey` (der Schlüssel liegt im Schlüsselbund von Obsidian). Der Treiber misst beides (Abschnitt „Welle 15“).

8. **Schreibende Crews** (Handteil zum Abschnitt „Schreiben“): die Beispiel-Crew „Sort inbox“ („Eingangsordner einsortieren“) in einem Wegwerf-Vault laufen lassen, in dem `Inbox`, `Projects` und `Archive` existieren und ein paar Notizen mit Tags liegen. Danach ansehen, was der Treiber nicht beurteilt: stehen die Tags und Ordner in einem Sinn, den du so gewählt hättest; zeigt der Dialog „Rückgängig“ die Züge (`a → b`) lesbar; und, **bei ausgeschaltetem „Automatically update internal links“**, ob die Verweigerung vor dem Lauf verständlich ist (Notice nennt die Einstellung; kein Dialog „Update links“, kein hängender Lauf). Die mitgelieferte Persona hat `max_tokens: 4096`, weil ein Modell, das trotz `thinking: off` denkt, mit 1536 im Schritt `tag` in 3 von 10 Läufen ins Limit lief (Messung vor und nach der Änderung in `docs/internal/decisions.md`).

## Was der Treiber an der Brücke gelernt hat

Zwei Härtungen sind aus diesem Lauf in `tools/obsidian-cdp/cdp.ts` zurückgeflossen und wirken damit in allen Treibern:

- **`requireVisible(cdp)`** — die Sichtbarkeitsprüfung als Aufruf, den jeder Treiber als erste Zeile nach dem Verbinden macht. Bewusst nicht in `attachTo`: ein Treiber, der nur App-API-Zustände liest, kommt mit einem verdeckten Fenster aus.
- **Fristen auf `fetch` und den WebSocket-Aufbau.** Der `fetch` auf die Target-Liste war der einzige Pfad ganz ohne Frist — ein Treiber schwieg deshalb über fünf Minuten, ohne dass eine der anderen Fristen greifen konnte. Beim WebSocket bricht Node nach rund 15 s ohnehin selbst ab (gemessen: 15019 ms gegen einen Port, der annimmt und schweigt); dort verbessert die eigene Frist nur die Meldung.

Dazu ein Mangel, der im Treiber selbst blieb: der Abbruchpfad muss `cdp.close()` rufen. Ein offener WebSocket hält den Node-Event-Loop am Leben — der Treiber gab seine Abbruch-Meldung aus und lief danach weiter, von außen ununterscheidbar von einem Hänger.
