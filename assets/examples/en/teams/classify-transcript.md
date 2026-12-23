---
crew-kind: team
name: Classify transcript
version: 1
description: Sets type and tags of a handed-over note and writes a summary into it.
trigger: manual
review: true
limits:
  max_writes: 10
write_scope:
  - "Transcripts/**/*.md"
tasks:
  - id: collect
    kind: collector
    collector: input.notes
  - id: classify
    kind: llm
    agent: transcript-curator
    inputs: [collect]
    per_note: true
    instruction: |
      You receive a note with the text of a transcribed document. Determine its type from the list and pick up to three fitting tags, ONLY from the list of existing tags. If no tag fits, pick none.
    output:
      family: frontmatter.set
      allowed_keys: [type, tags]
      values:
        type: { from: list, list: [meeting, letter, note, invoice, article] }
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
    agent: transcript-curator
    inputs: [collect]
    per_note: true
    instruction: |
      You receive a note with the text of a transcribed document. Write a summary of at most five bullet points, starting with the heading "## Summary". State only what the text says.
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
## Classify transcript

Takes a handed-over note with the text of a transcribed document (for example from Image to Markdown), sets its kind (`type`) from a fixed list, adds fitting tags from the tags that already exist in your vault (`add_to: [tags]` keeps the note's own tags) and writes a short summary into a marked section of the note. Running it again replaces that section.

**Starting it:** From the sidebar or by command the crew gets the Markdown note you have open. A neighbouring plugin hands notes over through the Vault Crews plugin API.

**Adjust before the first run:** `write_scope` points at `Transcripts/`. It has to cover the folder the producing plugin writes into (Image to Markdown: its export folder or the folder next to the source). A note outside is read but not changed. Also adjust the list of kinds at `values.type`.

**Write limit:** `max_writes: 10` counts notes: a note that gets fields and a summary counts once.

**Preview before writing:** The run writes nothing at first; its actions wait in the Vault Crews sidebar, where you select them and click “Apply”, or discard them. With `review: false` in this file the crew writes directly.
