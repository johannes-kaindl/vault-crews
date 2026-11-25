---
crew-kind: team
name: Mess-Crew Tags setzen
version: 1
description: Messrahmen — versieht Notizen mit Tags aus der Liste der vorhandenen Tags (abgeleitet vom Schritt „tag“ der Beispiel-Crew Eingangsordner).
trigger: manual
limits:
  max_writes: 10
write_scope:
  - "Notizen/**/*.md"
tasks:
  - id: collect
    kind: collector
    collector: tasknotes.query
    params:
      folder: Notizen
      limit: 10
      fields: [tags]
      include_content: true
  - id: tag
    kind: llm
    agent: mess-verschlagworter
    inputs: [collect]
    instruction: |
      Du bekommst Notizen samt Inhalt. Wähle pro Notiz bis zu drei Tags, die zum Inhalt passen, AUSSCHLIESSLICH aus der Liste der vorhandenen Tags. Passt kein Tag, wähle keinen.
    output:
      family: frontmatter.set
      allowed_keys: [tags]
      values:
        tags: { from: tags }
      add_to: [tags]
    on_error: abort
  - id: apply
    kind: actions
    inputs: [tag]
    allowed_actions: [frontmatter.patch]
    allowed_keys: [tags]
---
Mess-Crew des Messrahmens (Familie `frontmatter.set`), keine Beispiel-Crew des Plugins.
