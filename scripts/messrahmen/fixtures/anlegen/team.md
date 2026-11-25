---
crew-kind: team
name: Mess-Crew Notizen anlegen
version: 1
description: Messrahmen — legt aus Besprechungsnotizen je vereinbarter Aufgabe eine Aufgaben-Notiz an.
trigger: manual
review: false
limits:
  max_writes: 10
write_scope:
  - "Aufgaben/**/*.md"
tasks:
  - id: collect
    kind: collector
    collector: tasknotes.query
    params:
      folder: Besprechungen
      limit: 10
      fields: [datum]
      include_content: true
  - id: aufgaben
    kind: llm
    agent: mess-protokollant
    inputs: [collect]
    instruction: |
      Du bekommst Besprechungsnotizen samt Inhalt. Lege für jede Aufgabe, die in einer Besprechung ausdrücklich vereinbart wurde, einen Eintrag an: title ist eine kurze Handlung (wer was tut), body nennt die Besprechung und, falls genannt, Frist und Person. Reine Informationen und vage Ideen sind keine Aufgaben.
    output:
      family: notes.create
      folder: Aufgaben
      max_items: 15
      frontmatter: { type: Aufgabe, status: backlog }
    on_error: abort
  - id: apply
    kind: actions
    inputs: [aufgaben]
    allowed_actions: [note.create]
---
Mess-Crew des Messrahmens (Familie `notes.create`), keine Beispiel-Crew des Plugins.
