---
crew-kind: team
name: Classify transcript
version: 1
description: Sets type and tags of a handed-over note, writes a summary into it, turns its tasks into notes of their own and files it.
trigger: manual
review: true
limits:
  max_writes: 10
write_scope:
  - "**/* (transcript)*.md"
  - "**/* (PDF transcript)*.md"
  - "Transcripts/**/*.md"
  - "Tasks/**/*.md"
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
  - id: extract-tasks
    kind: llm
    agent: transcript-curator
    inputs: [collect]
    per_note: true
    instruction: |
      You receive a note with the text of a transcribed document. Name the tasks the text explicitly sets, at most five, the most important first: as title the action in a few words, as body the details from the text (who, what, by when). Invent no task and no deadline. If the text sets no task, answer with an empty list.
    output:
      family: notes.create
      folder: Tasks
      max_items: 5
      frontmatter: { type: task, status: backlog }
      link_source: source
    on_error: skip
  - id: apply-tasks
    kind: actions
    inputs: [extract-tasks]
    allowed_actions: [note.create]
  - id: file
    kind: llm
    agent: transcript-curator
    inputs: [collect]
    per_note: true
    instruction: |
      You receive a note with the text of a transcribed document. Give the folder it belongs in, ONLY from the list of folders. If none fits, answer none.
    output:
      family: note.file
      destinations:
        - { folder: Transcripts, when: "Transcribed documents of any kind" }
    on_error: skip
  - id: apply-move
    kind: actions
    inputs: [file]
    allowed_actions: [note.move]
---
## Classify transcript

Takes a handed-over note with the text of a transcribed document (for example from Image to Markdown), sets its kind (`type`) from a fixed list, adds fitting tags from the tags that already exist in your vault (`add_to: [tags]` keeps the note's own tags) and writes a short summary into a marked section of the note. The tasks the text sets become notes of their own in `Tasks/` (at most 5 per transcript, with a link to the transcript in the field `source`), and finally the note moves to `Transcripts/` unless it is already there. Running it again replaces the summary. A task whose title already exists in `Tasks/` is not created again, even if it comes from another transcript; the preview names it. If the model gives nothing usable for the tasks or the folder, only that step is left out.

**Starting it:** From the sidebar or by command the crew gets the Markdown note you have open. A neighbouring plugin hands notes over through the Vault Crews plugin API.

**Adjust before the first run:** The folder `Transcripts/` must already exist: the crew never creates the target of a move. If it is missing, or already holds a note of the same name, the transcript stays where it is, the preview gives the reason, and everything else still happens. The crew creates `Tasks/` when needed. For other folders change `folder` (tasks) and `destinations` (filing) AND `write_scope` for each. Also adjust the list of kinds at `values.type`.

**Which notes the crew may change:** Image to Markdown puts a transcript next to its source and names it `… (transcript).md` or `… (PDF transcript).md`. `write_scope` allows notes with these names in every folder, plus `Transcripts/` and `Tasks/`, deliberately NOT the whole vault. This includes notes that are already in `Tasks/`: if you start the crew on one of them, it treats it like a transcript and files it. Any other note is read but not changed; if the crew should work on it too, add its folder to `write_scope` (for image descriptions from Image to Markdown: `"**/* (description)*.md"`).

**Moving changes links elsewhere:** When Obsidian moves the note it also updates the links to it in other notes, even outside `write_scope`. **The crew only starts if “Automatically update internal links” is switched on there** (Settings → Files & Links; it is off by default in Obsidian). To leave the note where it is, delete the steps `file` and `apply-move`; the crew then needs neither the setting nor the folder.

**Write limit:** `max_writes: 10` counts notes: the transcript counts once and every new task once, so a transcript with five tasks counts six. If that is not enough for several transcripts in one run, the run stops; then raise the plugin limit (Settings → Safety → "Max writes per run") first and `max_writes` here after it.

**Preview before writing:** The run writes nothing at first; its actions wait in the Vault Crews sidebar, where you select them and click “Apply”, or discard them. With `review: false` in this file the crew writes directly.
