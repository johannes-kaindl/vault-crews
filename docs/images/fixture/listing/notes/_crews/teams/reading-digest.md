---
crew-kind: team
name: Reading digest
version: 1
description: Sums up two notes in the weekly overview.
trigger: manual
limits:
  max_writes: 1
write_scope:
  - "Weekly overview.md"
tasks:
  - id: collect
    kind: collector
    collector: vault.read
    params: {paths: [Beds.md, Tools.md]}
  - id: summarise
    kind: llm
    instruction: >
      Answer in English, two short sentences.
    agent: digest-writer
    inputs: [collect]
    output: {family: section.write, max_chars: 300}
    on_error: abort
  - id: write
    kind: actions
    inputs: [summarise]
    allowed_actions: [section.replace]
    target: "Weekly overview.md"
---
