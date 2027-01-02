# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html) (without a `v` prefix).

## [Unreleased]

## [0.40.2] — 2027-01-02

### Fixed

- A crew step no longer overwrites a property or crew section that you changed after the step checked the note. Such an action now ends as `stale` and your text stays.

## [0.40.1] — 2027-01-01

### Changed

- In the “Request” section, the separate field for the reasoning effort is gone where there is a thinking level. A value you stored there keeps working and stays visible until you choose another level or reset it. Each field says what it does.

### Fixed

- Undoing a run and moving a note are no longer blocked by a link that stays as it is.
- A change to a property is no longer reported as done when you enter that property in *File properties* before it shows the new value; in that case the old value came back. A step that ends this way counts as having touched the note, so undoing the run covers it.
- If LLM Endpoint Manager answers in an unexpected form, the plugin reports that there is no usable endpoint instead of failing.

## [0.40.0] — 2026-12-30

### Added

- Each crew has an “Edit” button that opens its file. The card says when a folder the crew reads from does not exist or the crew file has a problem.
- Every file on the result card opens on click and says whether it is new, changed, moved or unchanged, with the change to unfold.
- With an LLM Endpoint Manager that has model profiles, the values you set there for a model also apply to crew runs: sampling values, temperature, thinking level, answer length and context window (never more than the server has loaded). Values in an agent note or in your own request settings come first.
- New setting “Run crews on their schedule” (Settings → Safety), on by default. Turn it off and crews with an interval only run when you start them.
- Command “Check settings file”.

### Changed

- A file that reads the same after a run no longer counts as written. The run can still be undone.
- If `data.json` is there but cannot be read (half written, empty or damaged), the plugin no longer starts and leaves the file as it is. A notice offers “Start over with default settings”, which keeps the damaged file under another name; crews with a schedule then stay off until you switch them on again. As soon as a readable file arrives, the plugin starts by itself.
- The plugin checks that a changed setting really reached the file and tells you if it could not be saved. Settings arriving from another device replace fewer of your changes, and a notice says so when they do.
- An API key in the endpoint list belongs to the server it was entered for. If an address changes to another server, also through sync, the row says so and offers “Use it here too”; until then the key is not sent. Keys already set up keep working after the update. The row also says when its key is not stored on this device.
- Text that a model or another source brings into a note stays text: a template tag or a query in it is not run. In rare places an invisible character (U+2060) is added.
- Qwen 3.6 models are sent the sampling values of their model card.

### Fixed

- A crew that writes into an open note now changes it in its editor, so a note saved by Obsidian at the same moment no longer puts the old text back. The note is saved before a crew reads it, so the version kept for undo contains your latest typing.
- A note that Obsidian is still loading or saving makes only its own action fail, with the reason, instead of the whole run. If an open note cannot be saved, the reason says that the text is in the editor, and “Undo” takes it back.
- A crew reads the properties of a note from the text it has just read, not from Obsidian's index, so a value changed in the meantime is reported as out of date instead of being overwritten. Numbers and yes/no values in notes handed over to a crew keep their type.
- A note with Windows line endings no longer counts as changed by someone else after a run has written to it.
- A note that is not saved as UTF-8 (for example Latin-1) is no longer changed, so its special characters are not destroyed.
- Writing into an open note no longer renumbers numbered lines there and keeps the table cell you are typing in open.
- Rewriting an open run note keeps the new text.
- While Koda cannot read its settings, the folder set for it stays protected from crews.

### Security

- The call record of a run stores the server address without user name, password and query, and masks more kinds of passwords and keys.
- Error messages no longer repeat a server address with a user name or password as you typed it. A request with a key goes only to `http` and `https` addresses.

## [0.39.0] — 2026-12-25

### Added

- Preview before writing: a crew with `review: true` puts its actions up for approval in the sidebar and writes nothing until you click “Apply”. This is the default for crews that create, append or move notes, and the examples “Sort inbox” and “Classify transcript” now use it; crews you already have with `review: false` keep writing directly until you change that line.
- Plugin API: with `validate`, `template` and `crewFileKind`, other plugins can check a crew file and start from a template.
- CLI: `vault-crews:run`.
- `SECURITY.md`: how to report a vulnerability, and what Vault Crews sends, stores and changes.
- The example crew “Classify transcript” also creates tasks and files the transcript. For that it needs the folder `Transcripts/` and Obsidian's setting **Automatically update internal links**. Installed example files are never overwritten: to get the new version, delete `teams/classify-transcript.md` and `agents/transcript-curator.md` in the crew folder and install the examples again.

### Changed

- The command “Open crews panel” is now called “Open sidebar”; a hotkey you set for it keeps working.
- The run log, rejection and error reasons and crew file errors now follow the interface language (English or German).
- The lines Vault Crews adds to a prompt, including the sample answer, now follow the interface language, and the sample answer for section and append steps no longer suggests a heading. The example crew “Daily briefing” (`briefing-v1`) keeps its German lines.
- A new installation reaches the local server at `127.0.0.1` instead of `localhost`. Stored addresses stay as they are.
- A crew file in a subfolder of `teams/` is now shown as invalid with the reason; such a file never ran. A crew whose agent file lies in a subfolder of `agents/` is shown as invalid too, because the agent is unknown.
- A crew no longer moves a note when Obsidian would then rewrite a link in a protected file, such as a skill or a crew file. The preview gives the reason.

### Fixed

- Undo now reports a conflict for a note changed between the snapshot and the write, and the result card no longer offers Undo after it was used.
- When more than half of a step's notes could not be moved (target folder missing, name taken, or a note linking to them is not UTF-8), the whole step failed and nothing was written. Now only those notes stay where they are, with the reason in the run log and the preview; the other actions go ahead.
- A note that is already filed further down in the target folder stays there.
- If the plugin's `data.json` is damaged or half written when Obsidian starts, the plugin no longer replaces it with default settings on its own, for example at the end of a crew run. Changing a setting still replaces it, so restore the file first.
- After Obsidian closed unexpectedly during a crew run, “Undo last run” now reaches that run once you have finished it in the recovery window. Before, the window promised this but it did not work.

### Security

- Crews can no longer write into Koda's skills, works or memory (`Skills/`, `Arbeiten/` and `Memory.md` in Koda's folder, by default `Koda/`), nor into `Roles/`, `Skills/` and `Memory/` in the shared folder (by default `AI/`). This also applies when Koda is not installed.
- Requests that carry your notes or an API key no longer follow a redirect to another server. Before, both could be sent on to that address. A server entered as `http://` that redirects to `https://` is now refused: enter the `https://` address.
- Addresses under “Denied endpoints” are no longer contacted from the settings either (connection check, model list, context window), including endpoints from the LLM Endpoint Manager. `localhost` and `127.0.0.1` now count as the same address, and `http://` or `https://` makes no difference.
- Text that looks like an access key or password is now masked in the run folder (`state.json`, `run.md`, `artifacts/`). Not every password can be recognized, and run folders from earlier versions keep what they stored; delete old folders under `runs/` in the crew folder if they may contain such text.
- With the preview on, a new note or an appended text is therefore written masked, and the card says so. An action is refused, with the reason, if the mask would replace something (a field, the crew's section) or if its path, heading or field name looks like a key. Without the preview the note still gets the original text.
- “Denied endpoints” refuses a new address that contains a user name, password or key, because it would be stored unencrypted in `data.json`. An address already in the list stays there; remove such an entry yourself.
- If the endpoint you chose from the LLM Endpoint Manager is switched off, deleted or has no API key there, or if the manager is not active, a crew no longer runs on another endpoint. It does not start, and the message names the reason.
- More kinds of secrets in your notes are masked before a model sees them: passwords the plugin recognizes (behind a label such as `password:` or inside an address) and further key formats, for example from Google, GitLab, Groq, Hugging Face and xAI.

## [0.38.1] — 2026-12-23

### Changed

- Requires Obsidian 1.16.2 or later.

### Fixed

- Docs: the README badge names the required Obsidian version and the denylist names the crew root folder.

## [0.38.0] — 2026-12-22

### Added

- `vault-crews:install-examples` on the Obsidian CLI (with dry-run).

### Fixed

- Servers in your home network with an API key can be allowed in the plugin's own endpoint list ("Allow unencrypted in the home network").

### Changed

- The plugin is built with obsidian-kit 0.161.0 and code-kit 0.131.0.

## [0.37.2] — 2026-12-17

### Security

- The endpoint key is only sent over https, to this device, or when the endpoint is allowed in the LLM Endpoint Manager.

## [0.37.1] — 2026-12-13

### Fixed

- In JSON answers, non-breaking hyphens and narrow no-break spaces are replaced only in newly written text, so existing paths and tag values stay as they are.

## [0.37.0] — 2026-12-11

### Added

- `{{today}}` now also works in the `instruction` of an `llm` task. The bundled example crews *daily briefing* and *task triage* use it to tell the model today's date.
- The help row in the settings has a **Request a feature** button that opens a new GitHub issue.

### Changed

- *Restore run* now says in its preview when a moved note cannot be moved back because a note linking to it is not UTF-8.
- Kit pins move to obsidian-kit 0.149.0 and code-kit 0.123.0.

### Fixed

- Request overrides saved while the model family was unknown now apply once the family is known.
- Endpoint list: the API key field is wide enough for its placeholder, the row of presets and the connection test wraps in a narrow window, and the field for adding an endpoint is no longer indented.
- The details column in the list of earlier versions is readable on the hovered row.

### Security

- An API key still in plain text in the settings file is removed only after the keychain returns the same value, and two endpoint rows that point to the same keychain entry no longer overwrite each other's key.
- The call log now also masks JSON Web Tokens in model answers.

## [0.36.2] — 2026-12-10

### Changed

- The request settings use the shared wording.
- Kit pins move to obsidian-kit 0.145.0 and code-kit 0.120.0.

### Fixed

- No run starts while the crash check is still running at load; a click or command shows a short notice instead.
- Undo warns about later edits even if redacting the run log failed.
- Undo keeps a note's byte order mark (BOM) and reports its result once.

## [0.36.1] — 2026-12-09

### Fixed

- **Moving a note no longer damages notes that are not UTF-8.** A crew action that moves a note, and *restore run* moving it back, made Obsidian rewrite every note that links to it as UTF-8; a Latin-1 note lost its umlauts that way, and no snapshot held its bytes (measured in Obsidian 1.15.1). The action is now rejected up front, nothing is moved or snapshotted, and the message names the notes; *restore run* lists the entry as failed with the paths and moves nothing.

## [0.36.0] — 2026-12-06

### Changed

- **Settings page:** the settings open as one overview with the sections Security, Request, Storage, Appearance, Connection and Advanced, each with a short value, instead of one long list. The folder row for hiding the crew folder in the file explorer is the shared one used by the other plugins, the folder fields offer your vault's folders, and the blocked-tools list is edited as a list of rows. The time limits sit under Connection. Your stored values are kept.

## [0.35.0] — 2026-12-05

### Added

- **Versions of this file.** A new command lists the states vault-crews saved for the open note, compares one with today and restores the whole run it belongs to.

### Changed

- **Undo uses the shared restore dialog.** One row per file with what will happen; files changed since the run are listed but not selected. A run stays available after it was undone and ages out with the configured undo depth. New runs are stored under `snapshots/by-run/` in the plugin folder; runs made up to 0.34.0 stay under `undo/`, can still be undone and are never rewritten.
- **Open suggestions are read as rejected.** Where a note carries unaccepted CriticMarkup changes, crews read the text as it would be without them, and a tag that only a suggestion adds does not widen the set of tags a crew may use. Frontmatter is read as written.
- A `note.move` of a note that is not valid UTF-8 now fails instead of moving it (see Fixed).
- The plugin's code now lives in the shared building blocks (obsidian-kit 0.131.0 app `vault-crews`, code-kit 0.109.0) and is copied into the plugin. The move itself changed no behaviour; what changes in this release is listed here. Commands at the command line and the plugin API (version 1) answer as before.

### Fixed

- **Data loss, 0.2.0 to 0.34.0: undo overwrote changes made while a crew was running.** If you or sync edited a note a run had already written, undo counted that edit as the crew's own result and restored the old text without a warning. Such a note is now listed as changed and left unselected. A note you delete during the run is no longer recreated without asking.
- **Data loss, 0.27.0 to 0.34.0: moving a note that is not valid UTF-8 (for example Latin-1) could destroy its non-ASCII characters.** Obsidian rewrites a relative link inside the note when it changes folder depth, reading the file as UTF-8, and a move saved no copy. Such a `note.move` now fails and the note stays where it is.
- **Data loss, 0.27.0 to 0.34.0: undoing a move of such a note into a folder of a different depth could rewrite it as UTF-8.** This concerns runs made with those versions. The bytes are now put back, or the row reports the failure and names a copy kept in the run folder.
- **Data loss, 0.1.0 to 0.34.0: `section.replace` replaced an open suggestion inside the crew block** without asking, so the suggestion and your decision on it were gone. The action now fails until you accept or reject it.
- **`note.append` and `section.replace` never write into an open suggestion (`section.replace` affected 0.1.0 to 0.34.0, `note.append` 0.27.0 to 0.34.0).** Text written there disappeared when you rejected the suggestion. A heading that exists only in an unaccepted CriticMarkup change now counts as missing; if the insertion point or a border of the crew block lies inside a change, highlight or comment, the action fails and the note stays untouched.

### Known limits

- Moving a note can damage a linking note that is not valid UTF-8: Obsidian rewrites it while updating the link, and the undo snapshot does not hold it. This also happens when you rename a file by hand.
- Going back to 0.34.0 or older, runs made with this version cannot be undone there: older versions do not read `snapshots/by-run/`.
- Undoing a move made by 0.34.0 or older: a moved note that is not valid UTF-8 is listed as changed since the run and left unticked even if nobody touched it; ticking it moves it back byte for byte.

## [0.34.0] — 2026-12-05

### Added
- **Commands at Obsidian's command line.** `vault-crews:status`, `list-crews` and `last-run` read; `undo` shows what "Undo last run" would put back and never writes (undoing stays in the app, which asks first); `abort` cancels the run that is under way. The command line does not start crews. See "Command line" in the README.

### Changed

- Updated the shared building blocks (obsidian-kit 0.126.0, code-kit 0.105.0).

### Fixed

- **Settings, Connection:** the endpoint editor and the Request section now sit inside their card with the same padding as the other rows.

## [0.33.0] — 2026-12-02

### Added
- **Other plugins can start crews.** Vault Crews offers a plugin API (version 1): list the crews, run one with up to 20 handed-over notes, follow its progress, wait for the result and cancel it, plus the tools `list_crews` and `run_crew` for hosts such as Koda. Runs wait in a queue of up to 20 entries and the sidebar shows how many are waiting. What a crew may write is still decided by the crew file and your settings alone. See `docs/API.md`.
- **A collector `input.notes` for handed-over notes.** From the sidebar or a command such a crew works on the Markdown note you have open; `run.md` names the caller and the paths. If the only handed note lies outside `write_scope`, the notice and the result card say so.
- **A sixth example crew, “Classify transcript”** (German “Transkript einordnen”): sets the type and existing tags of a handed-over note and writes a summary into it. Run “Install example crews” again to get it; existing files stay untouched.

### Fixed
- **“Undo last run” and runs no longer cross each other.** While a run is active, undo says so instead of opening its dialog; if a run started or finished while the dialog was open, nothing is restored; and nothing starts while the old state is being written back. Before, a later run's change could be overwritten without a warning, and the newer run could lose its undo.
- **A crew folder entered with a leading or trailing slash** (`_crews/`, `/_crews`) is now stored as `_crews`, so every part of the plugin sees the same folder.
- **An unexpected error in the middle of a run no longer leaves the run lock behind.** The run ends as `failed`, can still be undone, and the next run starts. A run only ever releases its own lock, and so does “Finish orphaned run”.
- **A run that ends after the plugin was disabled no longer hides the crew folder again.**
- **A run whose actions were all rejected is now reported as a consistency problem, not as a file access problem.** This is the case when no write failed and every proposed action was rejected or stale, for example because it lay outside `write_scope`.

## [0.32.0] — 2026-12-02

### Changed
- **Vault Crews now needs Obsidian 1.15.1 or newer** (was 1.11.4). The settings page is drawn by Obsidian from its definitions; the fallback drawing for older versions is gone. A number field that you empty now keeps its default instead of saving 0. Kit pins move to obsidian-kit 0.116.0 and code-kit 0.97.0.

### Fixed
- **The prompt budget keeps 22 % of the context free (was 15 %).** Measured on LM Studio against the server's own token count, the character estimate was up to 1.28 times too low at the 95th percentile (qwen3.8-27b and gemma-4-e4b, 24 samples each), so a prompt cut to the old budget could still exceed the context when `max_tokens` was small. Long notes are cut slightly earlier.

## [0.31.0] — 2026-12-01

### Fixed
- **A note that a crew creates no longer overwrites a note that another plugin creates at the same path in the same moment.** Obsidian's `vault.create` lets the second of two simultaneous calls replace the first without an error. `note.create` and the first write of `section.replace` now reserve the path in the same table as the kit's `createNote` (obsidian-kit `path-reservation`), so a path that another writer is creating counts as taken and the action fails instead of writing.

### Changed
- The per-crew command is now called **Run crew <name>** (German **Crew <name> ausführen**), without a colon after the verb; Obsidian already puts the plugin name with a colon in front. The command id stays, hotkeys keep working.
- Opening the run log, the settings, reading Obsidian's language, watching the crew folder, the text hash and the call log lines now use the shared kit building blocks (`openNote`, `openPluginSettings`, `initPluginLanguage`, `watchFolder`, `fnv1a32Hex`, `serializeJsonlLine`). Visible differences: if the settings cannot be opened from the panel, a notice says where to find them; a pending panel refresh is dropped when the plugin unloads; a call log line escapes U+2028 and U+2029. Stored hashes stay the same (bit-identical).
- Kit pins move to obsidian-kit 0.115.0 and code-kit 0.96.0 (no visible change; the settings schema now takes `is-record` from code-kit).

## [0.30.0] — 2026-11-25

### Fixed
- **A Markdown answer that the model cut off at its token limit is no longer written.** For `section.write` and `text.append` an answer with `finish_reason: length` used to pass as long as it was not empty, so half a section or half a log line landed in the note and looked complete. Such a step now ends as `output_truncated` (raise `max_tokens` of the step), like the JSON families, without a repair round and without a write.

### Changed
- Kit pins move to obsidian-kit 0.111.0 and code-kit 0.91.1 (no visible change).

## [0.29.1] — 2026-11-24

### Fixed
- **A fixed property of a `notes.create` output that is only a clock time (`9:30`, `14:55`) is written in quotes.** Before, the bare text stood in the new note, and Obsidian 1.15.0 reads it as a number (14:55 becomes 895). Text such as `12:30pm` stays unquoted (kit `frontmatter` 0.108.0).

### Changed
- Kit pins move to obsidian-kit 0.108.0 and code-kit 0.88.0 (`styles.css` takes the kit's current hub bar rules, which only the opt-in overflow menu uses; no visible change). The undo store creates its folders through the shared `ensureDir` of the kit (same result; a folder that a parallel call created meanwhile is no error any more).

## [0.29.0] — 2026-11-24

### Added

- **`true` and `false` in the fixed frontmatter of `notes.create`.** A crew can now set a boolean field; it is written as a YAML boolean (`done: false`), so a Bases filter on a checkbox finds it. Text that merely says "true" stays text.

### Changed

- **Line breaks in the fixed frontmatter of `notes.create` are accepted** (text and list items). They are written as an escape (`"a\nb"`), and Obsidian's Properties view reads them back as text with a line break.
- **`temperature` and `max_tokens` in an agent note are checked like `seed`.** A value of the wrong type or outside the range (`temperature: "0.2"`, `max_tokens: "x"`, `temperature: 3`) is now an error in the agent note, named by field; before, it was dropped silently and the profile value applied. An empty field (`temperature:`) counts as wrong too, so remove the line instead.
- Library update to obsidian-kit 0.106.0 and code-kit 0.87.0 (was 0.97.0 and 0.77.0; `redact` no longer pinned apart). The frontmatter module writes a text with a line break as an escape (`"a\nb"`) and reads it back.

## [0.28.0] — 2026-11-19

### Added

- **Undo: discard a run that cannot be fully restored.** When some entries cannot be restored (the note is gone, or its old path is taken), a second dialog lists each path with its reason (gone; not at its new path while the old path holds a different file or version; old path taken) and lets you discard the run instead of keeping it undoable until its snapshot expires. Discarding loses the pre-run copies of those notes; cancelling keeps everything as before. The same dialog appears when you choose Undo again and only such entries are left. A moved note that an earlier partial undo already put back with its pre-run content no longer counts as unrestorable.
- **`seed` in the agent note.** A whole number from 0 up (anything else is an error in the agent note, named by field). It is an override like `temperature`: the persona wins over the setting in **Request**. The run log shows `- Seed: 42` per model step (`state.json` carries `seed` and `seedSent`). Only some servers honour it: Open WebUI does; LM Studio ignores it (measured by the library) and the other backends are not measured, so there the plugin does not send it and the run log says `not sent`.
- **A row "Random seed (seed)" in the settings section Request** (library: obsidian-kit 0.97.0, code-kit 0.77.0). The field can be edited where the backend uses the seed (Open WebUI today) and is shown locked on LM Studio.
- **Optional call log: *Record every model call* (Settings → Advanced).** With it on, each run writes `calls.jsonl.gz` to its run folder (`<crew root>/runs/<run>/`), one JSON line per request to the model with the full request body, the raw response, reasoning, duration and a status (`ok`, `leer` for an empty answer with HTTP 200, `abgeschnitten`, `datenstrom_trotz_stream_false`, `http_fehler`, `ueberlauf`, `zeitueberschreitung`, `stille`, `abgebrochen`, `netzfehler`). Repairs, overflow repeats and the retry without streaming each get their own line. Request headers are never recorded, API keys are redacted, and secrets in the notes (PEM blocks, bearer tokens) stay placeholders. The file grows while the run goes on (`calls.jsonl`) and is packed when the run ends; the run log gets a line `Mitschnitt`. **Off by default:** run folders are never cleaned up, so every run keeps one such file, and the recording copies the text of the notes sent to the model into your vault.

### Changed

- **`top_p` accepts values from 0.01** on Open WebUI, OpenAI, Anthropic and unknown servers (was 0.1); on LM Studio and Ollama the minimum stays 0.1, a smaller value is not sent and the row says so.
- **The endpoint choice "Automatic" now shows (and binds) the endpoint the LLM Endpoint Manager resolves** (the first reachable, enabled one), not the first entry of its list. The model row is filled once the manager has answered, and opening the settings makes the manager probe its endpoints.
- **Number settings show their limits in the field** (`min`, and `max` 86400 s = one day for call and stall timeout; above about 24.8 days a timer fires at once). In Obsidian before 1.13 an empty or half-typed field no longer saves 0.
- Library update to obsidian-kit 0.97.0 and code-kit 0.77.0 (was 0.92.0 and 0.73.0; `redact` from code-kit 0.79.1). Text-field and list rows of the endpoint editor align left in a narrow window.

### Fixed

- **Secrets glued to a word are now masked** (library: code-kit 0.79.1, `redact`). A key, AWS key id or bearer token that follows a word character (`key_sk-proj-…`, `my_AKIA…`, `x_Bearer …`) used to slip past the masking: in the text of a note before it goes to the model, and in the call log when the model glued a placeholder to a word (`key_[redacted-token-1]`) and the answer put the secret back. A key glued directly to a lowercase letter (`keysk-…`) is still not recognised, because it cannot be told apart from words such as `task-…` or `network-…`.
- **Number settings have lower limits.** Time limit (minimum 1 minute), call timeout (10 s), stall timeout (5 s) and undo history depth (1) no longer accept 0 or negative values, and the write limit no longer accepts negative values; a time limit of 0 used to end every run before its first step. A value below the limit is raised to it, also when it comes from a saved `data.json`; text and missing values fall back to the default. A write limit of 0 stays allowed and stops all crews from writing (the setting now says so).
- **A raw answer that cannot be redacted now ends the run.** When the run folder could not store the invalid answer of a repair round (the redaction of keys failed closed), the failure was turned into an ordinary step error and the run went on; it now ends as `failed` with `io`, like every other output that cannot be redacted, and writes nothing more.
- **The fixed frontmatter of `notes.create` may contain list items with commas, brackets, braces and empty entries** (`tags: ['a, b', 'x]', '']`). Such lists used to be rejected when the crew was read, because the library wrote broken YAML for them; it now quotes them, and the written note reads back unchanged.

## [0.27.0] — 2026-11-16

### Added

- **`text.append` output family**: the model writes text that is appended to the target note (`note.append`), under an optional `heading` (written without `#`). `max_chars` defaults to 4000 and may be at most 16000 (the same upper bound as `section.write`). Appending is not repeatable: a second run appends again.
- **`{{input}}` as `target`** of an `actions` task: with `per_note: true` on the `llm` task it is the path of the note each call is about, so every note gets its own section or text. Without `per_note: true` the crew is rejected at parse time.
- **`per_note: true` on an `llm` task**: one model call per note of its inputs, one after the other, each call sees only that note. At most 20 notes per task (the rest is skipped and named in `run.md`, the run ends `partial`); `on_error: skip` skips the one note, `on_error: abort` stops the run; a note read in part or not fitting the context alone is named per note; the panel shows "Note 3 of 7". Raw answers of such a task are kept as `artifacts/<taskId>-n<index>-<attempt>.txt`. `max_writes` has to be raised (plugin setting first) for batches above the default of 10, otherwise the actions task fails with `write_limit`. Set `per_note: true` for large batches: without it, notes beyond the total limit of 262 144 characters stand in the material without content (`[gekürzt]`) but stay writable, so the model can write to or move a note whose text it never saw.
- **`values` and `add_to` on `frontmatter.set`**: a field gets a set of allowed values from `list`, `from: tags` (the tags of the vault) or `from: notes` with a `folder` (written as `[[Name]]`), at most 300 values per field (`run.md` names the cut), and `add_to` adds to the note's list (union without duplicates, built when the note is written) instead of replacing it. `add_to` compares exactly: `tags: "a, b"` as one text becomes ONE element. A tag that does not exist in the vault is rejected.
- **`notes.create` output family and `note.create` from a model**: new notes in a fixed folder (may contain `{{today}}`), with fixed frontmatter and an optional link to the processed note (`link_source`, path link, needs `per_note: true`); only title (at most 120 characters, at least one letter or digit) and text come from the model; `max_items` defaults to 5, at most 50. A taken path is never overwritten; "exists" and a duplicate title in one run do not count towards the consistency threshold, so a repeated run ends `partial`. No promise of repeatability: other titles in a second run make more notes. A fixed folder is checked against `write_scope` and the denylist when the crew file is read (`{{today}}` is probed with 2000-01-01, so `write_scope` needs a pattern like `Journal/**`).
- **`note.file` output family and the `note.move` action**: the model files notes into a list of folders (`destinations` with an optional `when`, and/or `destinations_from`, up to 100 subfolders) or answers `none`. Source and target are checked against `write_scope` and the denylist, the target folder must exist (never created), a taken target path is rejected. `note.move` must be in the last task of the crew, at most one task. Obsidian updates the links in other notes when it moves a note, as set in its settings, **which changes notes outside `write_scope`**. **Undo moves the note back**; if it is no longer at the new path or the old path is taken again, it is left alone and reported as a conflict. Old snapshots stay readable.
- **`review` field in the team file**: required as `review: false` as soon as a crew allows `note.create`, `note.append` or `note.move`; `review: true` is rejected ("Vorschau kommt mit dem nächsten Release") because the preview is not built yet. Crews that allow none of these actions stay valid without the field; see “Changed” for the crews that do not.
- **Example crew "Sort inbox"** (German: "Eingangsordner einsortieren"): reads up to 8 notes of an inbox folder, adds tags from the tags the vault already has (`add_to: [tags]`) and moves each note into one of two example folders. It points at `Inbox`, `Projects`, `Archive` (German `Inbox`, `Projekte`, `Archiv`); the text says to adjust the three folders before the first run. Files: `teams/sort-inbox.md`, `agents/inbox-sorter.md` (German `teams/eingang-einsortieren.md`, `agents/eingang-sortierer.md`).

### Changed

- **Breaking for hand-written crews from 0.26 that allow `note.create` or `note.append`:** the parser now requires `review: false` in the team file for them (without it the crew is rejected as `crew_invalid`); 0.26 accepted both actions without the field. The shipped crews are not affected. Add `review: false` to such a crew.
- **The persona of the example crew "Sort inbox" has `max_tokens: 4096`** (was 1536; German `eingang-sortierer`). A model that thinks despite `thinking: off` (`google/gemma-4-e4b`) ran into the limit in 3 of 10 runs in the tagging step; with 4096, 10 of 10 runs finished, 20 of 20 answers valid without repair, 80 of 80 notes in the right folder. Needs a context window above about 4800 tokens (8192 recommended) (the prompt budget is context minus `max_tokens` minus 15 %).
- **A crew with `note.move` is refused up front when Obsidian does not update links on moves.** With Settings → Files & Links → “Automatically update internal links” off, Obsidian shows an “Update links” dialog in the middle of the move and the run waits for a click (a `trigger: interval` run would hang and hold the single-run lock for good). The preflight now refuses such a crew with the new error kind `links_not_followed` and names the setting, before the lock, the snapshot or any model call. The setting is **off by default in Obsidian**, so it has to be switched on for crews with `note.move`; a setting that cannot be read counts as off (the crew is refused). The refusal sentence, the README and the description of the example crew “Sort inbox” say so.

- **`section.write` through an `output:` block prompts neutrally** ("the finished section", example `## Zusammenfassung`) instead of with the briefing wording. `output_schema: briefing-v1` keeps its wording and example byte for byte.
- **Two `actions` tasks that both allow `section.replace` with the same `target` are rejected** at parse time (they would overwrite the same section); the comparison ignores case and path spelling (`Notes/X.md` against `notes/x.md`), also two times `{{input}}`.
- **`heading` of `text.append` is written without `#`**; a heading with a leading `#` is rejected at parse time.
- **`max_writes` counts notes, not actions**: each note that is changed, created or moved counts once per run; two steps on the same note count once, a move of an already counted note adds nothing.
- **The staleness guard accepts the run's own last state of a note**, so a crew can set frontmatter and then write a section on the same note. Any other change stays "stale".
- **The run id carries seconds and counts up when taken** (`YYYY-MM-DD-HHMMSS-<crew>`, then `-2`, `-3`). Older run folders stay readable.
- **`vault.read` over 262 144 characters of total content** now returns the remaining notes as files whose content is `[gekürzt]` instead of leaving them out; before, they were missing without a trace.
- **"Undo did not finish" text**: a failed undo no longer claims that nothing was changed (earlier moves may have run); the run stays undoable and a second attempt skips what is already restored.
- Prompt budget: the token estimate comes from the library's `model-context` (characters of system and user estimated once, not rounded twice); the budget cut is at most one entry more generous than before, never tighter. The 15 % reserve stays. Library update to obsidian-kit 0.92.0 and code-kit 0.73.0.

## [0.26.0] — 2026-11-14

### Added

- **A "Status bar" switch in the settings (Crews group), on by default.** It shows or hides the run counter ("⚙ 2/5") in the status bar. An existing install keeps the counter; turning the switch off removes the entry from the bar, turning it on puts it back at the end of the bar. The status bar is not shown on phones, the plugin works there as before.

## [0.25.0] — 2026-11-12

### Changed

- **The "Thinking level" row in the Request settings now offers only the levels the model really has.** With a known model family on a backend that supports levels it lists them (for a local model: off, low, medium, high; for Claude on Anthropic up to the model's own list, including the new levels "very high" and "max"); with an unknown family, or Claude behind a backend that cannot set a level, the row is gone because it would show something that is never sent. A level you saved before is kept in your settings and is only mapped onto the list for display. For Claude models the run now sends what that row shows: the level is mapped onto the model's own list before sending. **Claude Opus 4.6 (and other models whose list has no "off") now thinks more than before when the level is "auto" or "off":** it used to be sent at the lowest effort (`low`), now at the model's default (`high` for Opus 4.6); a stored "very high" is sent as `high` there. For gpt-oss the row now offers "minimal" (the lowest level of that model) instead of "off", which is also what a run sends. For local models what a run sends is unchanged (checked against all combinations of model family, backend and level).

## [0.24.0] — 2026-11-11

### Changed

- **The example crews no longer carry folder names from the author's own vault.** "Install example crews" used to write the author's own task, daily and note folders into the teams' `params.folder`, `write_scope` and `target`; they now point at neutral folders (`Tasks`, `Daily`, `Notes`; `Aufgaben`, `Tagesnotizen`, `Notizen` in a German vault), and each team's text says to adjust them before the first run. Crews you installed earlier are not touched (installed files are never overwritten). The format example that the `frontmatter.set` prompt shows the model uses a neutral path (`Aufgaben/beispiel.md`) as well.
- **The example crews follow the language of the Obsidian interface.** A vault with an English interface now gets English teams, agents, prompts and dashboard (Task triage, Daily briefing, Note tagger, Maturity tagger; their files are `task-triage.md`, `daily-briefing.md`, `note-tagger.md`, `maturity-tagger.md`, the agents `triage-analyst.md`, `briefing-author.md`, `note-tagger.md`, `maturity-tagger.md`); a German interface keeps the German names. In English the frontmatter fields are `context`, `project`, `due` and `maturity` (values `seed`/`growing`/`mature`) instead of the German `kontext`, `projekt`, `frist` and `reifegrad`. Running "Install example crews" in an English vault where the German files already exist adds the English ones next to them.
- **The repair round after an invalid model answer now sees the whole conversation.** Before, the second call carried only the bad answer and the list of errors; the first prompt with the schema and the format was missing, although the repair message pointed at it. Now it carries that prompt (after a context overflow the shortened one that went through), the bad answer as the model's own turn, and the reason; this should make repairs succeed more often, and it makes the repair call longer. The round is still limited to one retry, still skipped once the call limit of the run is reached, and an answer cut off at the token limit still ends with the error class "output truncated" instead of a second attempt. The instruction line at the end of the repair message no longer repeats a word ("im im"), and its lead-in is now English ("Your previous answer was not valid: …"), the part after it stays German.
- The task list of a running crew in the panel is drawn by the shared status indicator of obsidian-kit 0.76.0 (icon, state colour and text, the same text as the screen-reader label): the text of a row is now in the muted text colour and the spinning icon of the running task is no longer accent-coloured; the icons, states and texts themselves are unchanged.
- Paragraphs in the example teams and agents sit on a single line; they no longer break in the middle of a sentence in the editor.

## [0.23.0] — 2026-10-26

### Added

- The **Models** line of a crew in the run panel now also names the model each agent used in its last run (**Last run: Analyst (analyse): …**), next to the wish and the fallback it already shows. The line comes from the run itself and is kept per crew, so it survives a restart; before a crew has run, or for a crew saved by an earlier version, it is absent.

### Fixed

- A secret that was masked before the request and comes back in a JSON answer is put back as it was in the source: a PEM key read from a JSON note no longer returns with a doubled backslash in its line breaks (library fix in the chat client, obsidian-kit 0.70.0). Only runs whose schema expects JSON are concerned.
- A `note.create` action into a folder that does not exist yet creates the folder, the way `section.replace` already did, instead of ending the run with an `io` error. No built-in schema produces this action yet, so no run is affected today.

### Changed

- The text of a briefing that the model wraps in a Markdown fence is unwrapped by the library function `unwrapAnswer` now. A fence with another language tag (```` ```text ````) no longer leaves that tag as the first line of the briefing; a fence written on a single line (```` ```Hello``` ````) is no longer unwrapped. Fences with ```` ``` ````, ```` ```md ```` and ```` ```markdown ```` behave as before (compared over all texts up to four tokens of a small alphabet).
- Library update: obsidian-kit 0.69.1 → 0.72.0 and code-kit 0.36.0 → 0.38.0. Apart from the fix above nothing changes for a user: the streaming area's new rule for links without a target (a capped link looks like text, 0.72.0) never applies here because the panel does not cap links, the Claude branch of the context lookup (0.37.0) and `anthropic-wire` (0.38.0, now a library module that `model-context` imports) stay unused without a Claude endpoint, and the other changed library files differ in comments or in texts of the `claude` sampling profile only.

## [0.22.0] — 2026-10-25

### Added

- The panel shows which model and thinking level each agent of a crew gets (read-only): a **Models** line under each crew in the **Crews** tab, one entry per LLM task. A `model:` in the agent note is shown as a wish that counts if the active endpoint carries that model, next to the model of the endpoint row as the fallback; the panel does not ask the endpoint, so it does not claim which of the two applies. **Change the fallback model in the settings** opens the plugin's settings. The model that a finished run actually used is not shown yet.

### Changed

- A `write_scope` entry is now stored in a normalised form when the crew file is read, the way the path of an action already was: a `write_scope` of `./a/**` or `a/./b/**`, which was refused as a "protected area", is valid now and means `a/**` and `a/b/**`; `\` separates like `/` (`a\b/**` is `a/b/**`), doubled slashes drop out, and the entry stays in that form in the team. Before, `a\b/**` and `a//b/**` were accepted as typed and never matched a write.
- A `write_scope` entry with a leading `/` or `\` (an absolute path such as `/abs/**`) is refused when the crew file is read, with its own message: `write_scope` is relative to the vault, and reading `/abs/**` as `abs/**` would grant write access somewhere the author did not mean. Before, it was accepted as typed and never matched a write.
- A `write_scope` entry that ends in a slash or a `.` segment (`a/`, `a/**/`, `a/.`) is refused when the crew file is read, with its own message. Such an entry matched nothing before (paths do not end in `/`), and normalising it would have made it take effect; a normalisation never gives an entry more write access than its wording had.
- A `write_scope` entry with a NUL byte is refused when the crew file is read, with its own message.
- A `write_scope` entry that would be the vault root (`.`, `./`, `/`) is refused as an "ungültiger Eintrag". `/` was accepted before and stored as typed, but never took effect, so it is now a definition error.
- The protection of the deny-list is unchanged; what changed is which spellings a `write_scope` accepts.

## [0.21.3] — 2026-10-24

### Security

- A `write_scope` with a `..` segment (`../x/**`, `a/../b/**`, `a/ .. /b/**`, `**/../x`, `a\..\b/**`) is now refused when the crew file is read, with its own message (`".." is not allowed in write_scope`). Before, the deny-list caught most spellings by accident and reported them as "protected area", and `a/ .. /b/**` (blanks around the dots) was accepted. No write could have escaped (every write is checked against the path itself), but a boundary entry that can never take effect belongs in the error list, not in the crew.

### Changed

- Kit update (obsidian-kit 0.63.0 → 0.69.1, code-kit 0.34.0 → 0.36.0). Nothing changes for a crew run: the endpoint list knows a new row role "used for search — does not write", which this plugin never sets (its row text is now covered by a test), and the shared path module treats an unreadable path as inside a guarded folder, which the deny-list and the collector here do not use.

## [0.21.2] — 2026-10-23

### Security

- The write boundary of a crew now reads a path the way the file system does. The deny-list (`_crews/**`, `_vaultrag/**`, `.git/**` and the configuration folder) used to compare the path as typed, so a crew with a broad `write_scope` could write into the protected folders under a spelling that lands on the same folder on disk: `_crews /x.md` or `_crews./x.md` (Windows drops blanks and dots at the end of a name), `_crews:s/x.md` (everything after a colon is a data stream of the name before it) and `_CREWS/x.md` (macOS and Windows fold the case, also `ſ` for `s` and the Kelvin sign for `k`). Such paths are now refused, and a `write_scope` whose root lies in a protected folder in one of these spellings is rejected when the crew is read. Other paths are not affected; the whitelist itself keeps comparing the text, so `Projekte /x.md` is still not inside `Projekte/**`.

### Changed

- Kit update (code-kit 0.31.0 → 0.34.0) for the path check above. Claude models (`claude-sonnet-5-5`, `anthropic/claude-…`) are recognised as models that take images and, from the Fable, Opus 4.7 and Sonnet 5 generations on, as thinking that cannot be switched off, so the "Request" section shows the matching hint; local models that only carry the word "claude" in their name (`qwen3.6-claude-opus-distill`) are unchanged.

## [0.21.1] — 2026-10-18

### Changed

- Internal: removed the `.nvmrc` file left over from the project template (no other plugin of this author carries one). The Community Store's source review could not install dependencies for 0.21.0; this release is a fresh attempt. Nothing changes in the plugin.

## [0.21.0] — 2026-10-18

### Changed

- Kit update (obsidian-kit 0.61.0 → 0.63.0, code-kit 0.28.0 → 0.31.0). The thinking block of the run panel has a copy button, and long lines in the live answer wrap instead of running off the right edge.
- Paths in a crew are checked by the shared kit module `rel-path`: a `.` segment no longer survives (`./a.md` is read as `a.md`, so the deny-list and `write_scope` see both spellings the same), and a path with a NUL byte or a `..` padded with blanks (`".. "`) is now refused like any other `..`.
- Listing the notes of a folder (the collectors and the crew-folder watcher) uses the shared kit module `folder-scope`: whole folder names only, names that differ only in Unicode normal form (`Ü` as one or two code points) match, and a folder containing `..` holds nothing. An empty `folder` in a collector still means the whole vault; an empty crew folder in the settings still watches nothing.
- LM Studio: whether a model thinks or sees images now comes from its metadata instead of only its name, so thinking is recognised for more models.
- The "Request" section shows a button "Set family in the manager" next to the hint "Model family detected", warns when a request would load another model in LM Studio and push a loaded one out (JIT displacement), names the Claude field "Thinking effort (effort)", and has its own wording for a field the backend refuses to take.

### Added

- Crews can run on a schedule: `trigger: interval` with `interval: 30m` (units `m`, `h`, `d`, at least `5m`) starts a team by itself while Obsidian is open. The first run comes one interval after the plugin loads, a tick that meets an active run is skipped, and nothing is caught up after Obsidian was closed. Schema validation, `write_scope`, write cap and undo apply as for a manual run.

## [0.20.1] — 2026-10-16

### Documentation

- The README hero shows the new status icons and the thinking counter.

## [0.20.0] — 2026-10-16

### Fixed

- **The "Thinking… N tokens" counter in the panel counts tokens, not chunks.** A model that delivers its whole thinking in one piece (Gemma 4 after the reset) showed "1 tokens" above a long thought; the number is now estimated from the text length, the same way the run log estimates it.
- **Gemma 4 on LM Studio: the model's thinking no longer shows up as the answer in the panel.** It writes its thinking into the answer text without an opening marker and closes it with `<channel|>`; the panel now moves that text into the collapsible thinking block and shows only the answer. A model family or alias the plugin cannot tell from its name is handled through the family the plugin already knows. A thinking-despite-off warning no longer appears for Gemma 4 on LM Studio, where thinking cannot be switched off.

### Changed

- **Kit pins raised to `obsidian-kit` 0.61.0 and `code-kit` 0.28.0** (from 0.60.1 and 0.27.1). Visible effects of the skipped releases (obsidian-kit 0.60.2, 0.60.3, 0.61.0; code-kit 0.27.2, 0.28.0): with a Gemma 4 model on LM Studio, "thinking off" now sends the lowest effort (`low`) instead of `none`, because LM Studio ignores `none` for that model and would put the thinking into the answer without a marker; the model thinks a little, the answer stays clean, and the request view says that off is not fully possible there. A backend or model family this plugin does not know yet no longer raises an error: the request view names it and falls back to the standard fields. Nothing else in the copied building blocks reaches this plugin.
- **The task rows in the crew panel show their state with the shared status icons instead of special characters.** Running tasks show the spinning loader, finished ones a check mark, failed ones a cross, stale ones a warning triangle; waiting and skipped tasks get a neutral dashed or minus circle. Colour is never the only signal: every icon carries the status text as its label, and the row text still names the status. With reduced motion switched on, the loader stands still.

## [0.19.0] — 2026-10-14

### Changed

- **A run refused because of the LLM Endpoint Manager now says why.** Instead of "Start LM Studio, then run again", the notice names the manager's reason: no endpoint available, a missing API key, a switched-off endpoint, or one that does not answer (a text per reason, English and German, each saying where to fix it). The run log carries the manager's code in brackets. Without the manager nothing changes.
- Kit pins raised to `obsidian-kit` 0.60.1 and `code-kit` 0.27.1 (from 0.59.1 and 0.24.0). Visible effects of the skipped releases (obsidian-kit 0.60.0, 0.60.1; code-kit 0.25.0, 0.26.0, 0.27.0, 0.27.1): a hint about discarded request settings lists them sorted instead of in stored order; the endpoint picker keeps the reason when an explicitly chosen endpoint is switched off or has no token (see the notice change below). Nothing else in the copied building blocks reaches this plugin.

### Added

- **Command "Show crew folder in the file explorer".** Takes you to the crew root so you can share a crew by copying its files (a crew is Markdown; there is no import or export dialog by design). If the folder is hidden by the "Hide crew folder" setting, or does not exist yet, the command says so.

### Fixed

- The "Model not found" notice no longer sends you to a "default model" that does not exist: it now says to choose a model on the active endpoint row, or to check the model field in the agent note.

- The dialog that offers to finish a run after a crash no longer promises a commit. It says what happens: the run is marked as aborted, what it wrote stays in the vault, and “Undo last run” can take it back.

### Removed

- The setting **Verbose logging** (Settings → Advanced) is gone. It promised extra output in the developer console, but nothing ever read it. An old value in `data.json` is dropped on the next load.

## [0.18.0] — 2026-10-12

### Added

- **The panel's tab bar is the Kit's hub (obsidian-kit `hub`).** "Crews" and "History" now show an icon next to the label, carry the full tab semantics (screen readers announce a tab list, the active tab is marked), and can be reached with the keyboard: Left/Right arrow keys move between the tabs, Home/End jump to the first/last one (Tab enters the bar once; the other tabs are skipped). The bar wraps to a second line in a narrow sidebar instead of cutting a label off. The title and the status line with the one Cancel button stay where they were (title on top, status line at the bottom, for both tabs); the tab that is not shown is no longer drawn behind the scenes.
- **The "Thinking … N tokens" counter is back in the reasoning block of the live view.** While a model thinks, the heading of the folded reasoning shows the running token count again (it went missing when the live view moved to the Kit's stream area in 0.10.0).

### Fixed

- **The first run in a vault without a run folder no longer stops with a file error.** It affected crews created by hand: only "Install example crews" created the `runs/` folder under the crew folder, so the first run of a hand-made crew ended with "A file operation failed unexpectedly" before the model was called. The plugin now creates the folder itself.

### Changed

- Tests only: the run-time limits on `extractJson`/`extractText` (a fixed 500 ms) are replaced by the Kit's linearity probe (growth from 1 000 to 50 000), so a busy machine can no longer fail them.
- Kit pin raised to obsidian-kit 0.59.1 (code-kit stays 0.24.0). Visible in the settings: in the endpoint list the "move up" and "remove endpoint" buttons stay together, and the address and the model name stay fully visible at normal width; in a narrow window the block of model and buttons moves as a whole into a second row instead of the trash can standing alone or a name being cut off.
- **The live answer area keeps following the end when a large block arrives in one piece** (a paragraph, a table, a code block), as long as you are at the bottom. Before, one block taller than a few lines made it stop following after the first one; with small streamed pieces you never saw it. If you scroll up, you are still not pulled back down.
- Kit pins raised to obsidian-kit 0.57.0 / code-kit 0.24.0. The stored endpoint choice in `data.json` is cleaned by the kit's shared `sanitizeChoice` instead of a local copy (identical result: only non-empty strings survive), so nothing changes for you.
- The plugin's test double for the Obsidian API is now the kit's shared mock (tests only; no effect on the plugin).

## [0.17.0] — 2026-10-12

### Changed

- **The endpoint list speaks the Kit's wording (obsidian-kit 0.56.0, English and German).** The status tooltips and the address hints come from the shared texts now. Visible: "Timed out — …" reads "Timeout — …", an unreachable row without a known reason reads "Not reachable — <error text>" (before: "Not reachable."), and the hint "Looks like an example/placeholder address" reads "… example or placeholder address".
- **The model dropdown of an endpoint row has its empty choice back, now called "— (server picks)"** (before: "— no model chosen —"). Choosing it removes the model from the row, so a model chosen once can be taken back. Kit 0.55.0 had dropped the empty choice together with the global model; 0.56.0 restored it with this wording. The migration of an old global `defaultModel` into rows stays.
- **JSON in a model answer is found by the shared code-kit module `llm-json` (code-kit 0.23.0).** The last ```` ```json ```` fence still wins, typographic quotes and a trailing comma are still repaired, "output truncated" is still reported. Three behaviours change on purpose: (1) **an unclosed `<think>` now drops the rest of the answer** — a JSON behind it is no longer read (decided 2026-10-12: its brackets come from the thinking, not from the answer); a closed `<think>…</think>` in front is removed as before. (2) **Prose with brackets in front of the JSON is skipped** instead of failing the run with "no JSON"/"invalid JSON" (only text that parses counts as a candidate). (3) **A fence on one line (```` ```json {…}``` ````) is no block any more**; its JSON is still found in the whole text. Searching an answer built to defeat the search (`[` repeated 20 000 times and closed again, 40 000 escaped quotes) stays linear: 50 000 broken pairs take about 0.4 s.
- **Folder hiding comes from the Kit module `folder-hide`** (own copy removed). Same behaviour; the stylesheet is created in the main window's own realm, also with a pop-out window open.
- **The context window is read by the shared Kit function, and it times out (code-kit 0.23.0 `fetchModelContext`, obsidian-kit 0.56.1 `fetchEndpointContext`).** Same order as before (LM Studio first, then Ollama), same result (`contextLength: null` when nothing answers). New: **every attempt gives up after 5 seconds**; before, a server that accepted the connection and never answered held the start of a run. The key of the active endpoint goes along in both requests.
- **Under each reachable endpoint row that has a model, the settings show the context window the server reports** ("Context: loaded N · max M tokens", or only "max M" when the model is not loaded; nothing when the server names no number). The figure is fetched after the status check and kept per address and model; **Refresh model list** and closing the settings drop it.
- Kit pins: obsidian-kit 0.53.0 → 0.56.1, code-kit 0.21.1 → 0.23.0.
- Skipped Kit releases, user-visible: **long streamed answers render faster and leak less** — the DOM guard of the live ticker only walks the changed parts (obsidian-kit 0.54.0); reasoning blocks are stripped in linear time in the shared response check (code-kit 0.22.0); the index and embedding modules of code-kit 0.22.x are not used by this plugin.

## [0.16.0] — 2026-10-11

### Changed

- **Undo snapshots are now thinned by age instead of counted.** "Undo history depth" (default 15) now applies to the current day; snapshots of older days keep one per day for a week, then one per week (four weeks) and one per month (six months), and anything older is deleted. The oldest and the newest snapshot of a day always stay. **After the update, the first finished run applies this to your existing snapshots:** someone who ran daily and had 15 snapshots keeps about two of those from days 8 to 15. Rotation comes from the shared code-kit module `rotation` (code-kit 0.20.0).
- **Masking of secrets in notes catches more `Bearer` tokens (code-kit 0.21.0).** Tokens of eight characters or more are masked, regardless of case and including `=` in the token; plain prose such as "Bearer authentication" in a note is therefore sent to the model as `Bearer [redacted-token]` and restored in the answer.
- Kit 0.53.0 / code-kit 0.21.1.

### Fixed

- **A model answer with very many unclosed `<think>` tags no longer stalls the run.** Removing reasoning blocks from an answer took time quadratic in its length (50 000 unclosed tags: 5.6 s, measured); it now comes from the shared code-kit function `stripThinkBlocks` and takes a few milliseconds. Complete blocks are removed as before, an unclosed one stays in the text.

## [0.15.0] — 2026-10-10

### Changed

- **Masking of API keys in run logs now comes from the shared code-kit module `redact` (code-kit 0.18.0).** Visible differences: if one of your keys is the beginning of another, the longer one is now masked completely (before, the rest of it stayed readable in `run.md`); a key is masked in one pass over the text, so a mask can no longer be hit by a later key.
- **A run whose state cannot be masked now ends as failed (`io`) and writes nothing.** Before, such a state (a circular reference, a value without JSON form) would have escaped the run as an unhandled error and left the run lock set; now the lock is released, `run.md` and `state.json` are left as they were, and you get one notice.

## [0.14.0] — 2026-10-09

### Changed

- **API keys now live in Obsidian's secret storage instead of `data.json`.** This needs Obsidian 1.11.4 or newer (`minAppVersion` was 1.8.7). A key you entered before moves there the next time the plugin resolves its endpoints, at the latest when you start the next run; `data.json` then keeps only a reference. Run logs and `state.json` still mask the key, also when it comes from the secret storage.
- **Secrets in your notes are masked before they reach a model.** Private keys (PEM blocks), `Bearer` tokens and common API-key formats (`sk-…`, `ghp_…`, …) in the text a crew sends are replaced by placeholders (`[redacted-token-1]`); the answer gets the original back before the crew writes it. Crews with a JSON schema get the value JSON-escaped, crews with a Markdown schema (Daily-Briefing) as is. Notes reach the model as JSON text, so a restored PEM block keeps its line breaks written as `\n`. E-mail addresses are not masked.
- The settings row "Level picker in chat" in the Request section is gone: it never had an effect here (a setting you had switched on stays visible so you can switch it off). The section now shows save errors in red.
- Kit 0.51.2 / code-kit 0.15.0 (backend detection and the secret storage come from the shared kit modules).

## [0.13.1] — 2026-10-03

### Changed

- The changelog is now written entirely in English.
- Internal design notes moved out of the repository; the user documentation is unchanged.

## [0.13.0] — 2026-09-30

### Added

- The GitHub release now also carries a ready-to-unpack `vault-crews.zip` (the plugin folder with `main.js`, `manifest.json` and `styles.css`) and a `checksums.sha256` file. For a manual install, download the zip and unpack it into `.obsidian/plugins/` instead of creating the folder and saving three files by hand.

### Changed

- **The sampling values of a run now come from the model profile instead of one fixed set.** Until now every model call went out with the agent's `temperature` (default 0.1) and `max_tokens` plus a fixed "don't think" switch. Now the values depend on the model family (Qwen 3.8/3.6, Gemma 4, gpt-oss; from the LLM Endpoint Manager or estimated from the model name) and the backend (LM Studio, Open WebUI, …), using the kit's profile table for crews (mode `structured`). **Visible effects:** (1) Models get their vendor's recommended `top_p`/`top_k`/`min_p` — answers can differ slightly from 0.12.0. (2) An agent without `temperature` gets the profile value (0.1) instead of a parser default; an agent that names one keeps it, and it beats the plugin's own overrides. (3) **`thinking: auto` (the default) now means "off"** — the thinking level of the mode, changeable in the settings — instead of "send nothing and let the server decide". Models that think by default now get asked not to; a model that thinks anyway raises the "kept reasoning" notice and the `always_on_thinker` line in `run.md`, which is now possible for `auto` agents too. Agents that want thinking say `thinking: on`. (4) **`thinking: on` now sends the level `medium`** (it used to send nothing) and raises the token budget to the family's reserve if needed; While thinking, Qwen models get a temperature of at least 0.6 when the agent sets none (the vendor warns against greedy decoding) — a temperature you write into the agent note is kept as is, and the settings section marks it as below the family's floor. (5) gpt-oss cannot be switched off; it gets its lowest level (`minimal`), never `none`, which its server rejects. (6) The context budget of a run is now computed from the `max_tokens` that is actually sent.
- **Settings: new section "Request"** (collapsed, under the endpoints). It shows per model family what is sent and whether it has an effect on your backend, takes your own values, sets the thinking level for `auto` agents, and shows the last request and any deviations (for example: the model thought although thinking is off; an empty answer because thinking used up the token budget; the server rejected a field). A note in the section reminds that values in an agent note win. The row "Level picker in chat" in that section has no effect here — Vault Crews has no chat button; the kit option to hide it follows.
- Kit chat client 0.44.0 (no user-visible change).

## [0.12.0] — 2026-09-26

### Fixed
- **A timeout or stall is now logged as `timeout` or `stalled`.** Until now production turned it into `error_kind: io`: the abort by the plugin's own timer reached the client as an AbortError from the XHR transport before the client could evaluate the cause. Measured in a running Obsidian against a local fake server (the hard timer and the stall both yielded no error kind); the unit tests did not see it because their stand-in resolved on abort.

### Changed
- **The chat client and the streaming transport now come from the kit** (`createChatClient`, obsidian-kit 0.43.0; `XhrSseTransport` and the own SSE branch of `local-llm-client.ts` are gone). **Visible effects:** the error message of an HTTP response carries the server message as before; an HTTP 200 response with an error body is now an error (`endpoint_error`) instead of an empty answer; the stall timer (60 s) starts with the first received chunk instead of the first token — a server that immediately sends an empty head chunk and then takes a long time to process the prompt can therefore count as "stalled" sooner (until the first chunk only the overall deadline applies, as before). The fallback without a stream now runs through `requestUrl` in the kit and applies per endpoint.
- Kit pin `obsidian-kit` 0.41.1 → 0.43.0; the copies of the kit CSS (`ENDPOINT_LIST_CSS`, `STREAM_AREA_CSS`) in `styles.css` are brought up to the 0.43.0 state.

## [0.11.0] — 2026-09-26

### Added

- **Help row at the very top of the settings** (UI-STANDARD §8): a text button "Open documentation" linking to the documentation index and a bug icon linking to the issue tracker on GitHub. Kit module `help-setting.ts` from obsidian-kit 0.43.0 (pinned individually, the other vendored modules stay unchanged).

## [0.10.0] — 2026-09-25

### Added

- **Run transparency: a collector without matches is now a cause of its own.** `run.md` states per collector task "Found: N note(s) in `<source>`" or "⚠ Collector found 0 matching notes in `<source>` — check folder/filter". After a run, the notice says exactly that for 0 matches and 0 writes instead of "0 files written", the result card and the status line of the crew in the panel name the source, and the notice carries the link "Open log" to the `run.md` of that run. A refused or failed crew states the reason in plain words in its status line.
- **Setting "Hide crew folder in the file explorer"** (default: off). Purely cosmetic, the folder stays in the vault; `folder-hide.ts` was taken over from slide-deck.

### Fixed

- **The "Install example crews" button in the settings now installs by itself.** Until now it only showed a hint to use the command from the command palette, although the identically labelled button in the panel really did install. Both buttons now call the same path.
- **`thinking:off` no longer suppresses thinking for gpt-oss/harmony models** (`local-llm-client.ts`). These models reject `reasoning_effort`/`chat_template_kwargs`/`reasoning_budget` with HTTP 400 instead of ignoring them as a no-op — so the request failed as soon as the thinking suppression was active. Guard `isAlwaysOnThinker(params.model)` (already vendored) before `suppressParams`.

### Changed

- **Endpoints from the LLM Endpoint Manager, when installed.** If the plugin `llm-endpoint-manager` is active, the endpoint of a run comes from there (choice, default model, key from the keychain) and the settings show the manager block instead of the endpoint list (choose endpoint, choose model, adopt local endpoints into the manager). Visible effect: if the manager reports no endpoint, the run refuses with "No reachable LLM endpoint" — there is deliberately no silent fallback to the local list. Without the manager nothing changes, the local list including failover stays. New settings field `choice` (empty = automatic).
- **Kit pin `obsidian-kit` 0.35.0 → 0.41.1, `code-kit` 0.6.0 → 0.7.0**, plus newly vendored `endpoint-source` (pure + obsidian) and `sampling-profiles`; `tools/sync-kit.sh` now knows `relayer_pure`. The rest of the stock comes along (endpoint row editor, settings walker, streaming answer area); nothing changes in the chat requests, `sampling-profiles` is vendored but not yet wired up.
- **Behaviour change: no model call on an empty context any more.** An LLM task whose inputs are all collectors without matches is not started (`skipped`, with the reason in `run.md`); the run therefore ends `partial` instead of `ok`. Tasks with at least one non-empty input run as before.
- **Kit pin `obsidian-kit` 0.27.0 → 0.35.0 (+ code-kit 0.6.0).** All vendored pure modules have been pulled from code-kit since obsidian-kit 2ab1bb5; `tools/sync-kit.sh` (new, taken over from `lingotuner`) makes re-vendoring repeatable. `think.ts` is now called `think-splitter.ts` (module name = file name, as in all other kit consumers).
- **Streaming answer area switched to `buildStreamArea` from the kit** (UI-STANDARD §8, the mandatory building block; previously a custom build). Four behaviour changes (CORE-META-21):
  1. The thinking block stays open during the stream if the user has opened it — before, every full re-render implicitly closed it again until `thinkOpen` reopened it.
  2. The scroll follows the running text only if you are (close to) the bottom anyway (`atBottom` threshold 40px instead of 24px before) — it no longer jumps up when you have scrolled back to read along.
  3. The thinking block is now created **lazily** at the first thinking token (no empty `<details>` as ballast while a task is not thinking) — before, the (empty) summary line was always there.
  4. The token counter in the summary line ("Thinking … N tokens") now only updates on a full render (task boundaries), no longer on every single thinking token — the kit encapsulates the summary line and offers no hook for a live update from outside; the thinking text itself still streams live.

## [0.9.5] — 2026-09-02

### Changed

- **The panel no longer stays silent in three situations where it has something to say.** All three cost time for the person who is just writing their first own crew. (1) A crew file that lies flat in the crew folder instead of in `teams/` or `agents/` is not loaded — the panel reported "No crews yet" for it, the same as for an empty vault. Now it states how many files with `crew-kind:` lie in the wrong place. (2) Whoever created, renamed or changed a crew only saw it after closing and reopening the panel; the list now catches up by itself. (3) A crew whose definition does not parse completely stayed in the list without a hint — the error only showed after starting, in the preflight. The row stays startable (the preflight still names the full error) but now carries a warning triangle whose tooltip names the first message.

### Fixed

- **An API key containing quotation marks, a backslash or a line break ended up unmasked in the vault.** Runs are written to the vault as `run.md`/`state.json`, and a vault gets synced — the masking is meant to prevent exactly that. It ran over the serialization and searched for the key in its **raw** form; in JSON text, however, a `"` appears as `\"` and a line break as `\n`, so the search found nothing, replaced nothing, and the key was written. No error, no hint. The search now also looks for the JSON-escaped form — in addition, not instead: umlauts, CJK and emoji are precisely not escaped by JSON, there the raw form alone carries. Anyone who used an affected key should treat it as compromised and check the existing run logs.

## [0.9.4] — 2026-09-02

### Fixed

- **An endpoint that reports its error in FastAPI format now shows the server message instead of raw JSON.** When a backend answers with `{"detail":"Not authenticated"}` — the shape sent by OpenWebUI and other Python gateways — exactly this JSON body appeared in the error message, because the field `detail` was never read. Now it says "Not authenticated". The plugin already knew three field shapes (`error.message`, `error`, `message`); `detail` is the fourth.
- **An empty error field no longer swallows the message.** If a server answered with `{"error":"","message":"model not found"}`, you saw "HTTP 400: " or "Non-streaming response without content: " — without any error text, although the server had sent one: the empty string counted as a hit and at the same time was not empty enough for the raw-text fallback to kick in. Empty fields and fields consisting only of whitespace now fall through, the search continues over the remaining fields, and if none of them matches, the raw text of the response appears.

## [0.9.3] — 2026-08-18

### Fixed

- **An answer truncated at the token limit is now called that — and no longer costs a second attempt.** If an agent runs into its `max_tokens` budget, the answer breaks off mid-sentence; the result is incomplete JSON. Until now this was reported as "The model's output could not be parsed even after a repair attempt" — that is, as a quality problem of the model, while the cause is a number in the agent note. In addition, a repair round ran against exactly the same limit and was therefore certain to be wasted. Now the run ends as `output_truncated` with the hint to raise `max_tokens`, and without the second call (measured on a live run: before `invalid_output` after 2 calls and 9 s, now `output_truncated` after 1 call and 2 s). A truncated answer that is valid anyway remains a successful run.

## [0.9.2] — 2026-08-17

### Changed

- **The settings can be found again.** From Obsidian 1.13 the host queries the settings declaratively (`getSettingDefinitions()`); whoever does not offer that, their fields simply do not appear in the settings search — none of them. The plugin now offers them and keeps drawing the same structure itself via the kit walker as long as Obsidian is older than 1.13. Otherwise nothing changes visibly: the same four groups, the same rows, the same endpoint editor.

## [0.9.1] — 2026-08-17

### Fixed

- **An endpoint with a missing or wrong API key now says so.** Instead of an explanation, the raw translation key `settings.endpoint.status.unauthorized` stood in this place — it looked like a text but was not one. It hit precisely the case for which the status class was introduced with 0.9.0: a hosted gateway that answers with 401 or 403. Now it says "Access denied — API key missing or invalid." (DE: "Zugriff verweigert — Schlüssel fehlt oder ist ungültig."). A completeness guard in the typecheck makes sure that a future status class from the kit does not slip through untranslated again.

## [0.9.0] — 2026-08-17

### Added

- **API key per endpoint.** Each row of the endpoint list now carries its own key — so a fallback list can mix local and hosted providers: first LM Studio, and when that is off, an OpenAI-compatible gateway. The key also goes to the reachability probe; a gateway that answers unauthenticated with 401 would otherwise wrongly count as dead.
- **The model belongs to the endpoint row.** It is chosen per row from a dropdown of the models *this* endpoint reports (with "Reload model list" per row). An agent may still name its own `model:`; it applies as long as the active endpoint carries it, otherwise the task runs on the model of the row — otherwise the fallback would break exactly when it is needed.
- **Capabilities of the active model** are shown below the list (reasoning, images) — and honestly labelled: "guessed from the name" appears where it was guessed.
- **Reorder rows** ("use first"), a role display per row ("active" / "standby — place 2" / "unreachable") and a hint as soon as a row carries a key: requests then leave the computer.

### Changed

- **The undo dialog now has a "Cancel" button.** Until now there was only "Undo" — whoever wanted to get rid of the dialog had to press Esc or click away. Both buttons now sit in Obsidian's native button row (Cancel on the left).
- The list of blocked endpoints is a plain text field (one address per line) instead of a row editor — a block is not a connection and needs neither status nor model.
- **The global field "Default model" is gone.** A model name exists only on the endpoint that reports it; a global field next to it was the same information in two places. Existing settings are adopted automatically on first start: the old endpoint list becomes entries, the former default model moves into the rows.

### Security

- **API keys are removed from everything written to the vault** — run log (`run.md`), `state.json` and error messages in the panel. Error bodies are the likely way there: some gateways mirror the sent Authorization header in their answer, and a vault gets synchronised.

## [0.8.0] — 2026-08-14

### Added

- **Live token streaming in the run panel**: while a task runs, the sidebar now shows the model's real token text (content scrollable, reasoning in the collapsible "Thinking" area) instead of just a counter. Reasoning tokens are captured for real for the first time (`thinkCount`) — from `<think>` blocks and the `reasoning_content` field. The live text updates incrementally and scrolls along as long as you are at the bottom.

### Fixed

- **The "Thinking" area stays open if you have opened it**: until now it collapsed again at the first content token — that is, exactly when the answer begins and you are reading along with the train of thought. The area still starts collapsed; only your own expansion now survives a redraw of the panel.

## [0.7.0] — 2026-07-12

### Fixed

- **Classify HTTP errors honestly**: an error status from the LLM server (server reachable, request/model rejected) is now reported as the new error class `endpoint_error` instead of wrongly as `endpoint_unreachable` ("no connection"). Affects the next-action message in the panel.
- **Readable error body**: error messages no longer show just `HTTP 400: {` — the plain-text message is pulled from the JSON error body (`error.message`/`error`/`message`) and shown on one line.
- **Detect always-on thinkers at runtime**: models that keep thinking despite `thinking: off` are now recognised by their actual reasoning (not only by the model name `gpt-oss`/`harmony`) — the hint notice therefore also applies to models like ornith, and its text is model-agnostic.

## [0.6.0] — 2026-07-12

### Added

- **`output:` block for `llm` tasks**: parameterisable output families (`frontmatter.set`, `section.write`) with `allowed_keys`/`max_chars` — the crew output vocabulary is thereby open. The previous `output_schema: triage-v1|briefing-v1` remain valid as an alias, byte-identical.
- `frontmatter.set` supports **list values** (e.g. `tags: [work, note]`); the slug enum check applies per list element.
- `tasknotes.query` supports `include_content: true` (delivers note content for the delivered notes).
- Two new example crews: **Note Tagger** (generic, vault-agnostic) and **Maturity Tagger** (Pallas demo) — demonstrate the `output:` vocabulary (`frontmatter.set`) with content.
- README section "Writing your own crews" (output: syntax, include_content, write_scope).

## [0.5.0] — 2026-07-11

### Added

- `create_if_missing` flag for `section.replace` tasks in crews: creates the target file (marker block, no template) including missing parent folders instead of failing in a controlled way. The Daily Briefing example crew uses it and no longer needs today's daily note beforehand. Undo removes the created note (trash).

## [0.4.0] — 2026-07-10

### Added

- Endpoint management UI in the settings: row editor for endpoints (add/remove, per-row connection status with error classes, active marker, non-blocking input warnings, one-click presets for LM Studio and Ollama) and for blocked endpoints.
- Default model as a dropdown, loaded from the active endpoint (`Load models`), with free-text fallback offline; a saved model choice that is currently not listed stays available as an option.

### Changed

- The connection test now runs per endpoint row (live status) instead of via a global button.
- `endpoint_diagnostics` (status classification, presets, input check) vendored from `obsidian-kit`; `endpoint.ts` raised to the kit state (`parseEndpointList`).

## [0.3.0] — 2026-07-08

### Added

- Ollama support without a provider setting: context-length probe (`/api/show`), cross-provider thinking suppression, CORS non-stream fallback, always-on-thinker detection (gpt-oss/harmony) with a run.md note + notice.

### Changed

- `LmStudioClient` → `LocalLlmClient` (provider-agnostic name).

## [0.2.0] — 2026-07-07

### Changed

- **Git-free snapshot undo.** "Undo last run" no longer relies on the vault being a git repository. Before a run writes a note, the plugin snapshots that note's pre-run state (copy-on-write, write-ahead) into a hidden store under `.obsidian/plugins/vault-crews/undo/<runId>/`, via the Obsidian vault/adapter API only. Undo restores changed notes from the snapshot and moves run-created notes to the Obsidian trash (never a hard delete). This works in **every** vault, not just git repos.
- **Honest conflict warning.** If a note was edited after the run but before undo (detected via content hash), the confirmation dialog warns before rolling it back — never a silent overwrite.
- **New setting "Undo history depth"** (default 15) controls how many recent runs keep an undo snapshot; older snapshots are pruned automatically.

### Removed

- **All `child_process` and `node:fs` usage.** The git-backed undo (system `git commit` / `git revert`) is gone, so the plugin no longer performs shell execution or direct filesystem access — removing both Community-store review "Behavior" warnings. Vaults that want a permanent versioned history can still run git themselves; the run logs (`run.md`) remain the durable human-readable record.

## [0.1.0] — 2026-07-06

### Added

- **Deterministic crew pipeline.** A crew ("team") runs as a fixed sequence of three task kinds — `collector` (deterministic context gathering), `llm` (one schema-bound chat completion), `actions` (deterministic application of a validated action list). The model decides *content* only, inside narrow contracts; the orchestrator decides flow, paths and writes.
- **Constrain-then-verify before every write.** Every LLM output is extracted, validated against a built-in versioned schema, and source-bound (no invented paths or enum values), with a one-shot repair pass for malformed JSON.
- **One git commit per run with one-click undo.** Every run — ok, partial, failed or aborted — ends in exactly one commit covering only the files it touched plus its run log. Undo survives a dirty working tree (stash-wrapped `git revert`).
- **Run panel with hub navigation.** A single view with internal tabs (Crews · History), a persistent status line carrying the one cancel button, and honest cooperative-abort feedback (a run that finished before the abort landed says so rather than freezing).
- **Two shipped example crews**, installable via a command: Task-Triage and Daily-Briefing.
- **Full in-vault observability.** Each run writes a human-readable `run.md` (Bases- compatible) and a machine-readable state file.
- **Local-model-aware LM Studio client** — context length probing, thinking suppression, JIT stall timeout, ordered endpoint fallback.
