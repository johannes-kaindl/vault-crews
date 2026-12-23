---
crew-kind: team
name: Transkript einordnen
version: 1
description: Setzt Art und Tags einer übergebenen Notiz und schreibt eine Zusammenfassung hinein.
trigger: manual
review: true
limits:
  max_writes: 10
write_scope:
  - "Transkripte/**/*.md"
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
---
## Transkript einordnen

Nimmt eine übergebene Notiz mit dem Text eines abgeschriebenen Dokuments (etwa aus Image to Markdown), setzt ihre Art (`type`) aus einer festen Liste, ergänzt passende Tags aus den Tags, die in deinem Vault schon vorkommen (`add_to: [tags]` lässt die eigenen Tags der Notiz stehen), und schreibt eine kurze Zusammenfassung in einen markierten Abschnitt der Notiz. Ein erneuter Lauf ersetzt diesen Abschnitt.

**Starten:** Aus der Seitenleiste oder per Befehl bekommt die Crew die geöffnete Markdown-Notiz. Ein Nachbar-Plugin übergibt Notizen über die Plugin-API von Vault Crews.

**Vor dem ersten Lauf anpassen:** `write_scope` steht auf `Transkripte/`. Er muss den Ordner decken, in den das erzeugende Plugin schreibt (Image to Markdown: sein Export-Ordner oder der Ordner neben der Quelle). Eine Notiz außerhalb wird gelesen, aber nicht geändert. Passe auch die Liste der Arten bei `values.type` an.

**Schreiblimit:** `max_writes: 10` zählt Notizen: eine Notiz, die Felder und eine Zusammenfassung bekommt, zählt einmal.

**Vorschau vor dem Schreiben:** Der Lauf schreibt zunächst nichts; die Aktionen warten in der Seitenleiste von Vault Crews, wo du sie auswählst und mit „Anwenden“ freigibst oder verwirfst. Mit `review: false` in dieser Datei schreibt die Crew direkt.
