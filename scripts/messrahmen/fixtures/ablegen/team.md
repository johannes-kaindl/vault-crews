---
crew-kind: team
name: Mess-Crew Notiz ablegen
version: 1
description: Messrahmen — legt die Notizen eines Eingangsordners in passende Ordner ab (abgeleitet vom Schritt „file“ der Beispiel-Crew Eingangsordner).
trigger: manual
review: false
limits:
  max_writes: 10
write_scope:
  - "Inbox/**/*.md"
  - "Projekte/**/*.md"
  - "Rezepte/**/*.md"
  - "Archiv/**/*.md"
  - "Tresor/**/*.md"
tasks:
  - id: collect
    kind: collector
    collector: tasknotes.query
    params:
      folder: Inbox
      limit: 10
      fields: [tags]
      include_content: true
  - id: file
    kind: llm
    agent: mess-sortierer
    inputs: [collect]
    instruction: |
      Du bekommst Notizen aus dem Eingangsordner samt Inhalt. Nenne pro Notiz den Ordner, in den sie gehört, AUSSCHLIESSLICH aus der Liste der Ordner. Passt kein Ordner eindeutig, antworte none.
    output:
      family: note.file
      destinations:
        - { folder: Projekte/Gartenhaus, when: "Alles zum Bau des Gartenhauses" }
        - { folder: Projekte/Umzug, when: "Alles zum Umzug in die neue Wohnung" }
        - { folder: Rezepte, when: "Kochrezepte" }
        - { folder: Archiv, when: "Abgeschlossene Vorgänge, die nicht mehr gebraucht werden" }
        - { folder: Tresor, when: "Nur Scans von Ausweisdokumenten" }
    on_error: abort
  - id: apply-move
    kind: actions
    inputs: [file]
    allowed_actions: [note.move]
---
Mess-Crew des Messrahmens (Familie `note.file`), keine Beispiel-Crew des Plugins.
