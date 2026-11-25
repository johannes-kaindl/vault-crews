---
crew-kind: team
name: Mess-Crew Zusammenfassung
version: 1
description: Messrahmen — fasst das Projekttagebuch des Gartenhauses zu einem Stand zusammen und schreibt ihn in eine Berichtsnotiz.
trigger: manual
limits:
  max_writes: 1
write_scope:
  - "Berichte/*.md"
tasks:
  - id: collect
    kind: collector
    collector: tasknotes.query
    params:
      folder: Projekttagebuch
      limit: 10
      fields: [datum]
      include_content: true
  - id: stand
    kind: llm
    agent: mess-berichterstatter
    inputs: [collect]
    instruction: |
      Du bekommst die Einträge eines Projekttagebuchs zum Bau eines Gartenhauses. Schreibe eine Zusammenfassung des aktuellen Stands in Markdown mit den Abschnitten „## Stand“, „## Zahlen und Termine“ und „## Offene Punkte“. Gilt eine Angabe nicht mehr, nenne die neueste. Höchstens 250 Wörter.
    output:
      family: section.write
      max_chars: 4000
    on_error: abort
  - id: apply
    kind: actions
    inputs: [stand]
    allowed_actions: [section.replace]
    target: "Berichte/Gartenhaus-Stand.md"
    create_if_missing: true
---
Mess-Crew des Messrahmens (Familie `section.write`), keine Beispiel-Crew des Plugins.
