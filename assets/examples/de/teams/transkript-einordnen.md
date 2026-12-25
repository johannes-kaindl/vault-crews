---
crew-kind: team
name: Transkript einordnen
version: 1
description: Setzt Art und Tags einer übergebenen Notiz, schreibt eine Zusammenfassung hinein, legt ihre Aufgaben als eigene Notizen an und legt sie ab.
trigger: manual
review: true
limits:
  max_writes: 10
write_scope:
  - "**/* (Transkript)*.md"
  - "**/* (PDF-Transkript)*.md"
  - "Transkripte/**/*.md"
  - "Aufgaben/**/*.md"
tasks:
  - id: collect
    kind: collector
    collector: input.notes
  - id: classify
    kind: llm
    agent: transkript-kurator
    inputs: [collect]
    per_note: true
    instruction: |
      Du bekommst eine Notiz mit dem Text eines abgeschriebenen Dokuments. Bestimme ihre Art (type) aus der Liste und wähle bis zu drei passende Tags, AUSSCHLIESSLICH aus der Liste der vorhandenen Tags. Passt kein Tag, wähle keinen.
    output:
      family: frontmatter.set
      allowed_keys: [type, tags]
      values:
        type: { from: list, list: [Protokoll, Brief, Notiz, Rechnung, Artikel] }
        tags: { from: tags }
      add_to: [tags]
    on_error: abort
  - id: apply-fields
    kind: actions
    inputs: [classify]
    allowed_actions: [frontmatter.patch]
    allowed_keys: [type, tags]
  - id: summarize
    kind: llm
    agent: transkript-kurator
    inputs: [collect]
    per_note: true
    instruction: |
      Du bekommst eine Notiz mit dem Text eines abgeschriebenen Dokuments. Schreibe eine Zusammenfassung in höchstens fünf Stichpunkten, beginnend mit der Überschrift „## Zusammenfassung“. Nenne nur, was im Text steht.
    output:
      family: section.write
      max_chars: 4000
    on_error: abort
  - id: apply-summary
    kind: actions
    inputs: [summarize]
    allowed_actions: [section.replace]
    target: "{{input}}"
  - id: extract-tasks
    kind: llm
    agent: transkript-kurator
    inputs: [collect]
    per_note: true
    instruction: |
      Du bekommst eine Notiz mit dem Text eines abgeschriebenen Dokuments. Nenne die Aufgaben, die der Text ausdrücklich stellt, höchstens fünf, die wichtigsten zuerst: als title die Handlung in wenigen Worten, als body die Einzelheiten dazu aus dem Text (wer, was, bis wann). Erfinde keine Aufgabe und keine Frist. Stellt der Text keine Aufgabe, antworte mit einer leeren Liste.
    output:
      family: notes.create
      folder: Aufgaben
      max_items: 5
      frontmatter: { type: Aufgabe, status: backlog }
      link_source: quelle
    on_error: skip
  - id: apply-tasks
    kind: actions
    inputs: [extract-tasks]
    allowed_actions: [note.create]
  - id: file
    kind: llm
    agent: transkript-kurator
    inputs: [collect]
    per_note: true
    instruction: |
      Du bekommst eine Notiz mit dem Text eines abgeschriebenen Dokuments. Nenne den Ordner, in den sie gehört, AUSSCHLIESSLICH aus der Liste der Ordner. Passt keiner, antworte none.
    output:
      family: note.file
      destinations:
        - { folder: Transkripte, when: "Abgeschriebene Dokumente jeder Art" }
    on_error: skip
  - id: apply-move
    kind: actions
    inputs: [file]
    allowed_actions: [note.move]
---
## Transkript einordnen

Nimmt eine übergebene Notiz mit dem Text eines abgeschriebenen Dokuments (etwa aus Image to Markdown), setzt ihre Art (`type`) aus einer festen Liste, ergänzt passende Tags aus den Tags, die in deinem Vault schon vorkommen (`add_to: [tags]` lässt die eigenen Tags der Notiz stehen), und schreibt eine kurze Zusammenfassung in einen markierten Abschnitt der Notiz. Aus den Aufgaben, die der Text stellt, werden eigene Notizen in `Aufgaben/` (höchstens 5 je Transkript, mit Verweis auf das Transkript im Feld `quelle`), und zuletzt wandert die Notiz nach `Transkripte/`, wenn sie dort nicht schon liegt. Ein erneuter Lauf ersetzt die Zusammenfassung. Eine Aufgabe, deren Titel es in `Aufgaben/` schon gibt, legt die Crew nicht noch einmal an, auch wenn sie aus einem anderen Transkript stammt; die Vorschau nennt sie. Liefert das Modell für die Aufgaben oder den Ordner nichts Brauchbares, entfällt nur dieser Schritt.

**Starten:** Aus der Seitenleiste oder per Befehl bekommt die Crew die geöffnete Markdown-Notiz. Ein Nachbar-Plugin übergibt Notizen über die Plugin-API von Vault Crews.

**Vor dem ersten Lauf anpassen:** Der Ordner `Transkripte/` muss schon existieren: die Crew legt kein Ziel einer Verschiebung an. Fehlt er oder liegt dort schon eine Notiz mit demselben Namen, bleibt das Transkript liegen, die Vorschau nennt den Grund, und alles andere geschieht trotzdem. Den Ordner `Aufgaben/` legt sie bei Bedarf an. Für andere Ordner ändere `folder` (Aufgaben) und `destinations` (Ablage) UND jeweils `write_scope`. Passe auch die Liste der Arten bei `values.type` an.

**Welche Notizen die Crew ändern darf:** Image to Markdown legt ein Transkript neben seine Quelle und nennt es `… (Transkript).md` oder `… (PDF-Transkript).md`. `write_scope` gibt Notizen mit diesen Namen in jedem Ordner frei, dazu `Transkripte/` und `Aufgaben/`, absichtlich NICHT den ganzen Vault. Das gilt auch für Notizen, die in `Aufgaben/` schon liegen: startest du die Crew auf einer davon, behandelt sie sie wie ein Transkript und legt sie ab. Jede andere Notiz wird gelesen, aber nicht geändert; soll die Crew auch sie bearbeiten, trage ihren Ordner bei `write_scope` ein (für Bildbeschreibungen aus Image to Markdown: `"**/* (Beschreibung)*.md"`).

**Verschieben ändert Links anderswo:** Obsidian passt beim Verschieben die Links auf die Notiz in anderen Notizen an, auch außerhalb von `write_scope`. **Die Crew startet nur, wenn dort „Interne Links automatisch aktualisieren“ eingeschaltet ist** (Einstellungen → Dateien und Links; in Obsidian ist sie standardmäßig aus). Willst du die Notiz liegen lassen, lösche die Schritte `file` und `apply-move`; dann braucht die Crew weder die Einstellung noch den Ordner.

**Schreiblimit:** `max_writes: 10` zählt Notizen: das Transkript zählt einmal, jede neue Aufgabe einmal, ein Transkript mit fünf Aufgaben also sechs. Reicht das für mehrere Transkripte in einem Lauf nicht, bricht er ab; hebe dann zuerst das Plugin-Limit an (Einstellungen → Sicherheit → „Max. Schreibvorgänge pro Lauf“) und danach `max_writes` hier.

**Vorschau vor dem Schreiben:** Der Lauf schreibt zunächst nichts; die Aktionen warten in der Seitenleiste von Vault Crews, wo du sie auswählst und mit „Anwenden“ freigibst oder verwirfst. Mit `review: false` in dieser Datei schreibt die Crew direkt.
