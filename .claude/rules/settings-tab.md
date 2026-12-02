---
paths:
  - "src/obsidian/settings.ts"
  - "tests/obsidian/settings-definitions.test.ts"
  - "tests/obsidian/settings.test.ts"
  - "scripts/gui-smoke.ts"
---

# Settings-Tab — nur deklarativ (Floor 1.15.1)

Gotchas zum Einstellungs-Tab, den Obsidian aus den Definitionen zeichnet.

- **`getSettingDefinitions()` IST die Seite; eine `display()`-Methode gibt es nicht** (der Host ruft sie bei Definitionen nie, und beim Floor 1.15.1 macht `obsidianmd/settings-tab/no-deprecated-display` das Gate rot). Drei Regeln, deren Verletzung **still** ist: (1) jede Zeile braucht `control` ODER `render` — eine Zeile ohne Regler überspringt der native Renderer wortlos; (2) bedingte Zeilen werden **weggelassen**, nie per `visible` versteckt (das wertet er nicht aus); (3) Neuzeichnen ist `this.update()`; beim erneuten Zeigen laufen nur die `render`-Hatches neu, die Zeilenliste liest `installUpdateOnShow` (Kit `settings_walker`, Abbau in `onunload`) neu. Ein Zahlenfeld deklariert `defaultValue`, sonst speichert ein geleertes Feld 0. Tests zeichnen die Definitionen mit dem Kit-Zeichner `renderSettingDefinitions`. Wächter: `tests/obsidian/settings-definitions.test.ts` (Unit) und der Abschnitt „Deklarative Settings-API" in `scripts/gui-smoke.ts` (gegen echtes 1.13). **Wer hier einen ESLint-Override stundet, macht `npm run lint` für genau die Store-Warnung blind, die er stundet** — beim Ablösen gehört er im selben Zug entfernt, sonst ist die Ablösung unbelegt.
