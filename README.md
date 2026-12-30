# Vault Crews

Run autonomous local LLM agent teams ("crews") on your Obsidian vault, powered by a local LLM model ([LM Studio](https://lmstudio.ai/) or [Ollama](https://ollama.ai/)) — with a deterministic, orchestrator-led pipeline and a snapshot safety net under every run.

Local models are treated as weak, unreliable executors. The orchestrator decides *flow, paths and writes*; the model only ever decides *content*, inside narrow, schema-validated contracts. Every output is constrained, then verified, before it ever touches your vault.

[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](https://github.com/johannes-kaindl/vault-crews/blob/main/LICENSE) [![Docs: CC BY-SA 4.0](https://img.shields.io/badge/docs-CC%20BY--SA%204.0-lightgrey.svg)](https://github.com/johannes-kaindl/vault-crews/blob/main/LICENSE-DOCS) [![Release](https://img.shields.io/github/v/release/johannes-kaindl/vault-crews?label=release)](https://github.com/johannes-kaindl/vault-crews/releases) [![Obsidian](https://img.shields.io/badge/obsidian-1.16.2%2B%20·%20desktop%20only-purple)](https://obsidian.md)

> 🇬🇧 English · [🇩🇪 Deutsch](https://github.com/johannes-kaindl/vault-crews/blob/main/README.de.md)

<p align="center"><img src="https://raw.githubusercontent.com/johannes-kaindl/vault-crews/main/docs/images/hero-clip.webp" width="800" alt="The Reading digest crew beside an overview note: a click on Run starts it, the empty Digest section fills with two bullet points, a click on Undo opens the restore dialog, and Restore 1 file brings the previous text back"></p>

The clip shortens the wait: this run took 5.3 s with a local model (`qwen/qwen4-35b-a3b` in LM Studio, already loaded).

## Features

- **Deterministic pipeline, not a free-form agent loop.** A crew ("team") is a sequence of exactly three task kinds — `collector` (deterministic context gathering), `llm` (one chat completion against a schema-validated contract), and `actions` (deterministic application of a validated action list to the vault). The model never controls flow and never touches the vault directly.
- **Constrain-then-verify before every write.** Every LLM output is extracted, schema-validated against a built-in, versioned schema, and source-bound — a model cannot invent a file path or an enum value that didn't already exist in the collected material. A repair pass (one retry) handles malformed JSON.
- **Git-free snapshot undo.** Before a run touches a note, its pre-run state is snapshotted (copy-on-write) into a hidden store via the Obsidian vault/adapter API. "Undo last run" lists every file of the run: files unchanged since then are preselected, files you changed afterwards stay unticked until you tick them, and run-created notes go to the trash. No git repository required, works in any vault.
- **Six shipped example crews**, installable via a command, in the language of the Obsidian interface (English or German): **Task triage** (reviews backlog TaskNotes, proposes metadata corrections on soft fields only), **Daily briefing** (summarizes open tasks into today's daily note), **Note tagger** (proposes tags for notes that have none) and **Maturity tagger** (estimates a note's maturity from its content and writes it to the frontmatter), **Sort inbox** (adds existing tags to the notes of an inbox folder and moves each into a matching folder) and **Classify transcript** (takes a handed-over note, sets its type and existing tags, writes a summary into it, creates a note for each task the text sets and files the note). They point at the neutral folders `Tasks`, `Daily`, `Notes`, `Transcripts` and `Inbox` with the targets `Projects` and `Archive` (German: `Aufgaben`, `Tagesnotizen`, `Notizen`, `Transkripte`, `Inbox`, `Projekte`, `Archiv`); each team's text says to adjust them before the first run.
- **Full observability, in the vault.** Every run writes a human-readable `run.md` (frontmatter + per-task detail, Bases-compatible) and a machine-readable `state.json`, plus a shipped `runs.base` dashboard.
- **Crash recovery.** An orphaned lock + a `state.json` still marked `running` are detected on the next plugin load, with one recommended action: finish the run (keep the partial changes — they remain undoable via the write-ahead snapshot).
- English/German UI.

## Requirements

- **Desktop only** (`isDesktopOnly: true` — the plugin is built around a locally-hosted LLM served over HTTP, a desktop workflow).
- **A local LLM server:** [LM Studio](https://lmstudio.ai/) (default port `1234`) or [Ollama](https://ollama.ai/) (default port `11434`), serving an OpenAI-compatible API. The endpoint is configurable in the plugin settings; just enter the URL (e.g., `http://127.0.0.1:1234` for LM Studio or `http://127.0.0.1:11434` for Ollama). You can list several endpoints (one per line), and the plugin uses the first reachable one at each preflight. No provider selection needed — the plugin auto-detects context length and capabilities.
- **Enable CORS** on your LLM server. The plugin streams model output via `XMLHttpRequest` from inside Obsidian's renderer process (`requestUrl` cannot stream). **LM Studio:** Settings → Developer → *Enable CORS*. **Ollama:** set the environment variable `OLLAMA_ORIGINS=<your-obsidian-app-url>` (optional; without it, the plugin falls back to non-streaming mode, and results still arrive).
- **No git repository required.** The undo net is a per-run snapshot taken via the Obsidian vault/adapter API, so it works in any vault — git repo or not. (Earlier versions required a git repo; as of 0.2.0 that requirement is gone.)


> **Live token streaming needs CORS enabled on your LLM server.** The ticker runs as an `XMLHttpRequest` from Obsidian's renderer, which always sends `Origin: app://obsidian.md`. LM Studio rejects that preflight unless the server was started with `--cors` (`lms server start --cors`), Ollama unless `OLLAMA_ORIGINS` allows it. Without it the run still completes — the plugin falls back to a non-streaming request through Obsidian's main process — but the panel shows „Waiting for output…" until the task is done.

## Install

Canonical repository: [git.jkaindl.de/jkaindl/vault-crews](https://git.jkaindl.de/jkaindl/vault-crews), mirrored on [GitHub](https://github.com/johannes-kaindl/vault-crews) where the releases are published.

### Catalog (recommended)

**Via [AnySource Sideloader](https://github.com/johannes-kaindl/anysource-sideloader)**, which installs and updates plugins from any git forge. Subscribe to the plugin catalog once under **Settings → AnySource Sideloader → Catalogs → Add**:

```
https://git.jkaindl.de/jkaindl/obsidian-catalog/raw/branch/main/catalog.json
```

Vault Crews then appears in the sideloader's plugin list and updates like any other plugin; every download is checksum-verified. To install just this one plugin without the catalog, add its repository URL as a source instead: `https://github.com/johannes-kaindl/vault-crews`.

### Manual

Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/johannes-kaindl/vault-crews/releases/latest) into `<vault>/.obsidian/plugins/vault-crews/`, then enable the plugin under **Settings → Community plugins**. Each release also ships `checksums.sha256`, so you can verify what you downloaded with `shasum -a 256 -c checksums.sha256`.

```bash
cp main.js manifest.json styles.css "<your-vault>/.obsidian/plugins/vault-crews/"
```

### From source

```bash
git clone https://git.jkaindl.de/jkaindl/vault-crews
cd vault-crews
npm install
npm run build   # produces main.js
```

Copy `main.js`, `manifest.json` and `styles.css` into `<vault>/.obsidian/plugins/vault-crews/`.

**After enabling** (whichever route), run the command **"Install example crews"** to seed `_crews/` (default root, configurable in settings) with the six example teams (Task triage, Daily briefing, Note tagger, Maturity tagger, Sort inbox, Classify transcript; German interface: Task-Triage, Daily-Briefing, Notiz-Tagger, Reifegrad-Tagger, Eingangsordner einsortieren, Transkript einordnen), their agents, and the `runs.base` dashboard. Installed files are never overwritten by a second run — edit them freely afterwards.

## Usage

1. **Start your local LLM server** (LM Studio or Ollama) with CORS enabled, and load a model. The plugin resolves the first reachable endpoint at each preflight.
2. **Run "Install example crews"** once — it seeds the crew root (`_crews` by default) with the six example teams, their agents, and the `runs.base` dashboard.
3. **Open the crews panel** (ribbon icon or the command **Open sidebar**). It lists the teams it found and, during a run, the current task with live token counts.
   - Each crew card has an **Edit** button that opens the crew file without starting a run, and it says when a folder the crew reads from does not exist or the crew file has a problem. After a run, the result card lists every file with new, changed, moved or unchanged; click a name to open the note, or unfold **Show change** to compare.
   - The panel has two tabs, **Crews** and **History**. Click one, or focus the tab bar and use the Left/Right arrow keys (Home/End jump to the first/last tab). During a run, the status line with the one **Cancel** button stays at the bottom, whichever tab is open.
4. **Start a run** with **Run crew…** and pick a team, or use the per-team command **Run crew &lt;name&gt;** that every team registers under its own name.
5. **Watch it work.** The panel shows each task's status (waiting, running, ok, failed, skipped, stale). **Abort current run** requests a stop, observed between tasks and inside the model stream.
6. **Read the log.** Every run writes `run.md` (human-readable, Bases-compatible) and `state.json` next to it; **Open last run log** jumps there, and `runs.base` lists all runs at once.
7. **Undo if needed.** **Undo last run** shows every file of the last run and what would happen to it, and asks before doing it. Files unchanged since the run are preselected; files changed since are left unticked, so later edits survive unless you tick them. Changed notes are restored from the snapshot, run-created notes go to the trash. **Versions of this file** lists the runs that changed the active note, compares the text before a run with today's and restores that run.

Writing your own teams and agents is plain Markdown in the vault — see [Writing your own crews](#writing-your-own-crews) below.

## Command line

The plugin adds commands to Obsidian's command line interface (it has to be switched on in Obsidian's general settings; the interface exists since Obsidian 1.12.2). They run as `obsidian <command>`, work against the running desktop app and answer in English. Add `format=json` for scripts, and read `ok` in that answer to see whether the call succeeded.

A plugin command in a vault that is not the default vault is only reached with `vault=<name>` **in front of** the command; without it the CLI answers `Error: Command … not found`. The exit code of the CLI is 0 also for errors; `obsidian-shell run` turns such an answer into exit code 20.

| Command | Parameters | What it does |
|---|---|---|
| `vault-crews:status` | | Lists the commands, switches and limits, crew counts, the run that is under way and the last run. No endpoint addresses, no keys |
| `vault-crews:list-crews` | | Reads: the crews with their name, description, whether the crew file is valid, whether they accept notes and where they may write |
| `vault-crews:last-run` | | Reads: crew, status, time, number of files written, error class and the path of the run log |
| `vault-crews:run` | `crew=<id>`, `notes=<path\|path>`, `dry-run` | Starts one crew through the same queue as the sidebar and answers at once; `vault-crews:status` shows `run_active` and `last_run_outcome`. A crew with preview writes nothing until you approve it in the app. Refused while a run is under way |
| `vault-crews:undo` | `dry-run` | Preview only: what **Undo last run** would move back, restore or put into the trash. The app asks before it undoes, so the command line never writes it |
| `vault-crews:install-examples` | `dry-run` | Writes the missing example crews, agents and the runs view into the crew folder, like **Install example crews**; a file that is there stays as it is |
| `vault-crews:abort` | `dry-run` | Cancels the run that is under way, like **Abort current run** |

The command line does not start crews.

```text
$ obsidian vault-crews:list-crews
2 crews in the crew folder _crews (1 with an error in the crew file).
broken: invalid, the crew file has an error
daily-briefing: writes to Daily/*.md
Crew files directly in _crews that are not loaded (they belong into teams/ or agents/): 1

$ obsidian vault-crews:last-run
Last run: crew daily-briefing, ok, 3 files written, 2026-01-02T03:04:00.000Z.
log: _crews/runs/2026-01-02-0304-demo/run.md
It can be undone with "Undo last run" in Obsidian.
```

The undo preview (answers shortened to the fields that carry the result). Without `dry-run` the same call answers `needs-review` with the plan and writes nothing:

```text
$ obsidian vault-crews:undo dry-run format=json
{"ok":true,"effect":"none","dry_run":true,"planned":{"effect":"deleted","paths":["Done/moved.md","Inbox/moved.md","Inbox/changed.md","Inbox/made.md","_crews/runs/2026-01-02-0304-demo/run.md"]},"data":{"moves":[{"from":"Done/moved.md","to":"Inbox/moved.md"}],"restores":["Inbox/changed.md"],"deletes":["Inbox/made.md"], …}, …}

$ obsidian vault-crews:undo format=json
{"ok":false,"error":{"code":"needs-review","hint":"Apply it in the app. With dry-run the preview comes as an ordinary answer.", …}, …}
```

Cancelling a run:

```text
$ obsidian vault-crews:abort format=json
{"ok":true,"effect":"changed","paths":[],"state_only":true,"data":{"running":{"ticket":"crews-mx9abx5c-1","crew_id":"daily-briefing"},"queued":0, …}, …}
```

- **`abort` answers before the run has ended.** The stopped run still writes its log under `runs/` in the crew folder, and a run waiting behind it starts then. Notes already written stay until you undo them in the app. `vault-crews:status` shows under `run_active` whether a run is under way.
- **`undo` is refused** while a run or an undo is under way, and answers `unchanged` when there is nothing to undo. It lists notes edited since the run under `changed_since_run`, and entries the app could not restore under `cannot_restore`.

## Configuration

**Settings → Community plugins → Vault Crews**, in four groups:

| Setting | Default | Meaning |
|---|---|---|
| **Endpoints** | `http://127.0.0.1:1234` | One row per endpoint, each with its own URL, optional API key (kept in Obsidian's secret storage, not in `data.json`) and model; the first reachable one is used per run. **Check connections** probes each row and reports refused / unknown host / timeout / not-an-LLM-API / access denied separately |
| **Denied endpoints** | `localhost:8080`, `127.0.0.1:8080` | Vault Crews never contacts them, neither for a run nor from its settings, even if they come from the LLM Endpoint Manager; the manager itself still checks its own endpoints. The default keeps the plugin off a port other local model servers commonly claim. A setting, not hardcoded |
| **Request** | (profile) | What a run sends with each model call: sampling values (temperature, top_p, top_k, …) and the thinking level, from a profile table per model family and backend. Collapsed section; shows what is sent and what has an effect on your backend, takes your own values per model family, lists the last request and any deviations seen this session. Values in an agent note override it for that agent. The row "Level picker in chat" has no effect in Vault Crews |
| **Crew root folder** | `_crews` | Vault-relative folder holding agents, teams and run logs |
| **Hide crew folder in the file explorer** | off | Purely cosmetic: the crew root disappears from the explorer, its notes stay in the vault |
| **Run crews on their schedule** | on | Crews with an interval in their team file start by themselves while Obsidian is open. Off: they only run when you start them. After starting over with default settings it is off |
| **Max writes per run** | 10 | Plugin-wide cap; a team's own `max_writes` can only be lower. 0 stops all crews from writing |
| **Wall-clock limit** | 10 minutes | Aborts a runaway run, leaving its partial writes snapshotted and undoable. At least 1 |
| **Undo history depth** | 15 | At least 1. How many run snapshots of the current day are kept. Older days thin out: one snapshot per day for a week, then per week (4 weeks) and per month (6 months), none after that |
| **Call timeout** | 300 s | Hard limit per model call — generous, because just-in-time model loading takes a while. At least 10 s |
| **Stall timeout** | 60 s | Aborts if no new token arrives; only checked after the first data chunk, so loading is never mistaken for a stall. At least 5 s |
| **Record every model call** | off | Writes each model call of a run (full request body, raw response, reasoning, duration, status; never request headers, and API keys are redacted) as one line to `<crew root>/runs/<run>/calls.jsonl.gz`, packed when the run ends. For finding out why a model answered the way it did. Run folders are never cleaned up, so every run adds one such file, and the recording copies the text of the notes sent to the model into your vault; leave it off unless you are debugging |

If the **LLM Endpoint Manager** plugin is installed, the endpoint (and its API key and model) comes from there and the settings show the manager's picker instead of the list above; without it, the list above is used as before. An endpoint you picked there is binding: if it is switched off, deleted or missing its API key, or if the manager is not active, a crew does not start on another endpoint, and the message names the reason. Set to automatic, the manager chooses.

**API key and plain `http`.** A key is only sent over `https` or to this device. For a server elsewhere in your network that only speaks `http`, the row shows the switch **Allow unencrypted in the home network** once it has a key and such an address; until you turn it on, the key is not sent. Anyone on the network path can then read it. With the LLM Endpoint Manager, allow it in the settings of that endpoint there.

**Model profiles.** With an LLM Endpoint Manager that has model profiles, the profile of the model also applies to crew runs: sampling values, temperature, thinking level, answer length and context window (never more than the server has loaded). A value in the agent note wins, then your own value under **Request**, then the profile, then the built-in table.

**A key belongs to its server.** An API key in the endpoint list is sent to the server it was entered for. If the address of the row changes to another server, also through sync, the row says so and offers **Use it here too**.

Endpoint and timeout changes take effect with the next run; no plugin reload is needed.

**Damaged settings file.** If `data.json` is there but cannot be read, the plugin does not start and leaves the file as it is. A notice (command **Check settings file** shows it again) offers to start over with default settings; the damaged file is kept under another name. A readable version from sync or a backup starts the plugin by itself.

<img src="https://raw.githubusercontent.com/johannes-kaindl/vault-crews/main/docs/images/run-log.png" width="600" alt="A run log note: frontmatter with status ok, undoable true, one write, one LLM call, duration and model, followed by the per-task sections">


<img src="https://raw.githubusercontent.com/johannes-kaindl/vault-crews/main/docs/images/settings-endpoints.png" width="600" alt="The Connection settings: one endpoint row with URL, API key field and model dropdown, marked Active, with the context window the server reports below it">

## How it works

A run is an **orchestrator walking a fixed pipeline**, not a model deciding what to do next. Each team is a sequence of exactly three kinds of task:

1. **`collector`** — deterministic gathering. Code, not the model, reads the vault and assembles the material (e.g. `tasknotes.query` over a folder, optionally with note content).
2. **`llm`** — exactly one chat completion, answering against a schema declared by the task's `output:` block. The model sees only the collected material and produces only content — never a path, never a flow decision.
3. **`actions`** — deterministic application. The validated action list is applied to the vault by code.

Between the model and your notes sit **two independent checks**. Stage 1 (`output-validator`) parses the raw response, validates it against a built-in versioned schema, and binds every path and enum value back to the material actually collected — a path the model invented has nothing to bind to and is rejected. One repair attempt handles malformed JSON. Stage 2 (`action-executor`) re-checks each action immediately before the write, independently of stage 1: against the `write_scope` allowlist and the fixed denylist, the allowed action types and frontmatter keys, and a content hash — if you edited the file after it was collected, that action is skipped rather than overwriting your edit. If more than half of a task's actions fall away, the task fails instead of applying a half-consistent state (this threshold does not apply when you approve actions one by one in the preview).

Writes are snapshotted **write-ahead**: a note's pre-run content is copied into a hidden per-run store through the Obsidian vault/adapter API before it is touched. That is why even a crashed or aborted run stays fully undoable, and why no git repository is needed.

<img src="https://raw.githubusercontent.com/johannes-kaindl/vault-crews/main/docs/images/history-undo.png" width="300" alt="The panel's History tab: a finished run with one file written, an Open log and an Undo button">

## Safety model

- **`write_scope` whitelist, per team, plus a fixed denylist that always wins.** Every team declares the vault-relative globs it may write to. A fixed denylist — the Obsidian config folder (`.obsidian/**`), `.git/**`, the crew root folder (`_crews/**` by default), `_vaultrag/**`, dotfiles — overrides any whitelist unconditionally; crews can never read or write their own configuration (no self-triggering, no prompt-injection path into plugin control).
- **A snapshot under every write.** Before each note is written, its pre-run content is captured write-ahead into a hidden per-run store (under `.obsidian/plugins/vault-crews/snapshots/by-run/`). Even a failed or aborted run with partial writes stays undoable. **Undo last run** lists the run's files (team, time) and asks before it writes; a file changed after the run is left unticked instead of being overwritten. The current state is saved before an undo writes, so the undo can itself be taken back via **Versions of this file**. Run-created notes go to the Obsidian trash, never a hard delete. Runs made by 0.34.0 or older are still read from `.obsidian/plugins/vault-crews/undo/`.
- **Open notes are changed in their editor.** If a note is open, a run saves it first, so that the crew works with what you see and the snapshot contains your latest typing. The change goes into the open note and counts as done only when it is in the file. A note that Obsidian is just loading or saving is left alone, and the run log gives the reason.
- **Write and wall-clock limits.** `max_writes` per run (team-configurable, capped by a plugin-wide maximum), a hard per-note size cap, an LLM call budget, and a wall-clock watchdog (default 10 minutes) that aborts a runaway run (leaving its partial writes snapshotted and undoable) rather than running forever.
- **Consistency threshold.** If more than 50% of a task's proposed actions are rejected or stale, the whole task fails instead of applying a semantically inconsistent partial state; below that threshold, individual actions are skipped and logged.
- **Text from a model stays text.** What the model writes into a note does not run as a template tag or a query; in rare places an invisible character (U+2060) is added.
- **Constrain-then-verify, twice.** Stage 1 (`output-validator`) validates the raw model JSON against a built-in schema and binds every path/enum value to the material actually collected for that task. Stage 2 (`action-executor`) re-checks every action against the path whitelist/denylist, allowed action types, allowed frontmatter keys, and a content-hash staleness guard (if you edited the file since it was collected, that single action is skipped, never silently overwritten) — immediately before the write, independent of stage 1.

## Network disclosure

- The plugin talks only to the endpoints **you** list in its settings or, with the LLM Endpoint Manager installed, to the endpoint that comes from there. Out of the box that is a local LLM server (LM Studio at `http://127.0.0.1:1234`). No other host is ever contacted, no telemetry, no analytics, no update-check pings.
- **Endpoints may carry an API key**, which makes hosted, OpenAI-compatible providers usable as a fallback. Adding a key means requests — including the note content a crew collects — leave your machine for that provider. The settings row says so explicitly once a key is set, and the list is ordered: a reachable local endpoint above a hosted one is always used first. Keys live in Obsidian's secret storage (the system keychain), not in your vault: `data.json` keeps only a reference, so a synced vault does not carry them. A key you entered before 0.14.0 moves there the next time the plugin resolves its endpoints.
- **Secrets in your notes are masked before a model sees them.** Private keys (PEM blocks), `Bearer` tokens and common API-key formats (`sk-…`, `ghp_…`, …) in the text a crew sends become placeholders such as `[redacted-token-1]`; the answer gets the original back before the crew writes it. Notes reach the model as JSON text, so a restored PEM block keeps its line breaks written as `\n`. E-mail addresses and other personal data are **not** masked.
- **Keys never reach the run logs.** Everything written into your vault (`run.md`, `state.json`) and everything shown in the panel passes a redaction step first — including error bodies, which is the realistic leak path: some gateways echo the Authorization header back in a 401 response.
- Port 8080 is denylisted by default (commonly reserved by other local single-consumer model servers) — this is a default *setting*, not a hardcoded behavior, and can be changed.
- No shell execution and no direct filesystem access: the undo net writes its snapshots through the Obsidian vault/adapter API only, never `child_process` or `node:fs`.

## V1 limitations

Documented rather than silently missing:

- **No mid-run transport retry / endpoint re-resolve.** If LM Studio dies or the connection drops mid-stream, the current call fails and the run ends `failed` with its partial writes snapshotted; the plugin does not attempt to reconnect or re-resolve the endpoint within a run. This is deliberately deferred — a failed run is always safe (undo snapshot + full log) and cheap to re-run: `section.replace` is idempotent and `note.create`/patch semantics refuse to double-apply, so simply re-running the same crew after restarting LM Studio is the supported recovery path.
- **Crash recovery assumes a single device.** The orphaned-run detection (stale lock
  + `state.json` still `running`) is designed for "Obsidian crashed on this machine mid-run". A vault synced across two concurrently-running Obsidian desktops (e.g. via iCloud/Syncthing while both are open) is explicitly out of scope for V1 — see design risk #8.
- **Raw LLM output on validation failure is captured under `runs/<id>/artifacts/`.** Whenever a task's output fails schema/source-binding validation, the raw model response is written to `artifacts/<taskId>-1.txt`; if the one repair attempt also fails validation, its raw response is written to `artifacts/<taskId>-2.txt`. This feeds the test-fixture corpus of real broken model outputs and is written under the run directory — it is never counted as a vault write, never touches `max_writes`, and is not snapshotted for undo. Successful runs write no artifacts at all.
- **The raw text of a successful call is in the run folder only with the call log.** Without the setting "Record every model call", a run writes raw answers to `artifacts/` only for an invalid answer or a repair. With it, every request and answer is in `calls.jsonl.gz`; images do not appear in the call log, because no collector reads any.
- **The failure log opens `run.md` at the top, not scrolled to the failed task.** "View failure" opens the run's log file via `workspace.getLeaf().openFile()` with no ephemeral scroll state — you land at the top of the note and scroll to the relevant `##` section yourself.
- **Renaming or moving a note by hand can damage a linking note that is not valid UTF-8.** When Obsidian updates the links in other notes, it reads those notes as UTF-8; one in another encoding (for example Latin-1) loses its non-ASCII characters. A crew refuses such a move before anything is changed.
- **Undoing a move made by 0.34.0 or older.** A moved note that is not valid UTF-8 is listed as changed since the run and left unticked even if nobody touched it; tick it and it moves back byte for byte.
- **Aborting a run is cooperative — and the panel is honest about it.** "Cancel" / "Abort current run" sets the abort flag, which is observed between tasks and inside the LLM stream; when it bites you get `status: aborted` with partial writes (undoable). With a fast local model a whole run can finish in 1–2 s, so a click can land after the last checkpoint and the run completes normally — that is *correct* (the work was already done), not a lost click. The panel reflects this truthfully: while aborting it shows "Abort requested…", and if the run finished first it states "the run finished before the abort took effect — nothing was aborted" rather than freezing on a spinner. There is deliberately no mechanism to throw away already-completed work.

<img src="https://raw.githubusercontent.com/johannes-kaindl/vault-crews/main/docs/images/crew-file.png" width="600" alt="A crew team file in the editor: frontmatter with crew-kind team, write scope and the collector, llm and actions tasks">

## Writing your own crews

A crew is Markdown in the vault: a **team** (`crew-kind: team`) as a pipeline of `collector → llm → actions`, plus **agent** notes (`crew-kind: agent`, system prompt in the body). The crews that ship with the plugin (command "Install example crews") are editable examples — copy them and adjust.

**Sharing crews:** a crew is just Markdown files, so sharing is a file copy — no import or export dialog. The command **"Show crew folder in the file explorer"** takes you to the crew root (`_crews` by default) so you can copy a team file out, or drop one in. A team needs its agent notes with it: copy the team file from `teams/` together with the agents it names from `agents/`. The command tells you if the folder is hidden by the "Hide crew folder" setting.

The `instruction` of an `llm` task may contain `{{today}}`; at run time it becomes today's local date (`YYYY-MM-DD`), as in a `target`. A model does not know the date on its own.

### Model settings of an agent (`temperature`, `seed`, `max_tokens`, `thinking`)

An agent note can set four model values in its frontmatter; all are optional and override the plugin's **Request** settings for that agent.

`temperature` is a number from 0 to 2 and is sent as given; without it your request setting, then the model profile of the LLM Endpoint Manager, then the profile value for the model family applies (0.1 for crews). A value of another type or outside the range (`temperature: "0.2"`) is an error in the agent note, named by field, like `seed`. `seed` is a whole number from 0 up (anything else is an error in the agent note); it is shown in the run log (`- Seed: 42`), but the plugin sends it only where the backend accepts it (today Open WebUI, per the kit's profile table): LM Studio ignores it (measured by the kit) and so does not get it, and the other backends are not measured and do not get it either. Then the run log says `not sent`, so a seed is no promise of repeatable answers there. The same holds for a seed set in the **Request** settings. `max_tokens` is the agent's token budget, a whole number from 1 up (default 2048; anything else is an error in the agent note); a thinking level can raise it to the model family's reserve so thinking cannot eat the whole budget. `thinking` is `off`, `on` or `auto` (default): `off` asks the model not to think, `on` asks for the `medium` level, `auto` follows the **Request** settings, whose default is off.

The panel shows which model and thinking level each agent of a crew gets: open **Models** under a crew in the **Crews** tab. It is read-only. A `model:` in the agent note is shown as a wish: it counts only if the active endpoint carries that model, otherwise the model of the endpoint row, shown next to it, is used. The panel never asks the endpoint, so it cannot say which of the two applies before a run starts. **Change the fallback model in the settings** opens the plugin's settings, where the endpoint row's model is set. Once a crew has run, the block also names the model each agent used in that last run (**Last run: …**), so you can see which of the two applied; before the first run that line is absent.

### Output vocabulary (`output:`)

An `llm` task declares its output format through an `output:` block:

- **`frontmatter.set`** — the model proposes frontmatter values for source notes. `allowed_keys` restricts which fields may be set. Paths are bound to the collected material (no hallucination); the structural enum constraint binds values to those actually present in the vault, but only takes effect once the field already has values in that folder — on the very first run (no values yet, no value table) a restriction comes from the instruction and the agent prompt alone.
  ```yaml
  output:
    family: frontmatter.set
    allowed_keys: [tags, kategorie]
  ```
  With `values` you give a field a set of allowed values, with `add_to` you name the fields whose value is added to the note's list instead of replacing it (the union without duplicates, built when the note is written; without `add_to` the value replaces, as before). A set comes from `list` (fixed values), `from: tags` (the tags of the vault, written without `#`) or `from: notes` with a `folder` (the notes of that folder and its subfolders, written as `[[Name]]`). The model sees a short form of each value and the original is written. A value without a usable short form, or with the same short form as another, is named in `run.md`. At most 300 values per field: for tags the most frequent ones, for notes the most recently changed ones, and `run.md` names the cut. A key under `values` that is not in `allowed_keys` makes the crew invalid. A tag that does not exist in the vault is rejected. `add_to` compares exactly, without normalising: `tags: "a, b"` as one text becomes ONE element, not two tags.
  ```yaml
  output:
    family: frontmatter.set
    allowed_keys: [type, tags, projekt]
    values:
      type: { list: [Protokoll, Rechnung, Notiz] }
      tags: { from: tags }
      projekt: { from: notes, folder: Projekte }
    add_to: [tags]
  ```
- **`section.write`** — the model writes Markdown text, which `section.replace` puts into the `target` of the following `actions` task. Optional `max_chars` (default 16000).
  ```yaml
  output:
    family: section.write
  ```
- **`text.append`** — the model writes Markdown text, which `note.append` adds to the end of the `target` of the following `actions` task, under the heading `heading` if you set one (the heading must already exist in the note). Optional `max_chars` (default 4000, at most 16000).
  ```yaml
  output:
    family: text.append
    heading: Log
  ```
  Appending is not repeatable: a second run appends again. `heading` is written without `#` (`Log`, not `## Log`).
- **`notes.create`** — the model proposes new notes as `{"items": [{"title": "…", "body": "…"}]}`; only title and text come from the model. The folder, the frontmatter fields of every new note and the field for a link to the processed note are fixed in the crew file. The path is `folder`, then the title run through the file-name policy, then `.md`; the title is at most 120 characters and needs at least one letter or digit. `folder` may contain `{{today}}`. The content is built by the library's frontmatter module, not by joining text. `max_items` defaults to 5 and may be at most 50, more items are a schema error. `link_source` names the frontmatter field that gets a link to the processed note and needs `per_note: true`; the link is written as a path link (`[[Inbox/Note]]`). The `actions` task needs `note.create` in `allowed_actions`. Notes that already exist are never overwritten: the action is rejected with "exists", and so is the same title twice in one run. These rejections do not count towards the consistency threshold, so a repeated run with the same titles ends `partial`, not `failed`. `notes.create` does not promise repeatability: if the model gives other titles in a second run, more notes appear.
  ```yaml
  output:
    family: notes.create
    folder: Aufgaben
    max_items: 10
    frontmatter: { type: Aufgabe, status: backlog, tags: [aus-crew] }
    link_source: quelle
  ```
  `frontmatter` values are text (a line break is written as an escape and read back unchanged), numbers, `true`/`false` (written as a YAML boolean, so a Bases checkbox filter finds it) or lists of text, and `folder` with `{{today}}` is checked against `write_scope` with the date 2000-01-01: the scope needs a pattern such as `Journal/**` or `Journal/20*/**`, not a single day.
- **`note.file`** — the model files notes: `{"items": [{"path": "…", "to": "…"}]}`. `path` is bound to the collected material, `to` must be a folder from the list or `none`. `none`, and the folder the note is already in, produce no action. The list is `destinations` (fixed folders with an optional description `when`) and/or `destinations_from` (the direct subfolders of one folder, at most 100, without description); at least one of the two is required. A subfolder outside `write_scope`, on the denylist, or named `none` is left out and `run.md` says so. The `actions` task needs `note.move` in `allowed_actions`, there is at most one such task per crew and it must be the last task. Source and target folder must lie in `write_scope`; the target folder must already exist, the crew never creates a folder, and a target path that is taken is rejected. Moving goes through Obsidian's file manager, which updates links in other notes as set in the Obsidian settings. **Moving needs that setting switched on** (Settings → Files & Links → “Automatically update internal links”; it is **off by default in Obsidian**, so switch it on for crews with `note.move`): with it off, Obsidian asks in a dialog in the middle of the run and the run would wait for a click, so a crew with `note.move` in `allowed_actions` does not start (the run is refused with the reason, before anything is locked or written). **That changes notes outside `write_scope`:** the limit applies to the moved note, not to the links pointing to it. **Undo** moves the note back (and the links again); if the note is no longer at the new path or the old path is taken again, it is left alone and reported as a conflict. If such a note cannot be restored at all (it is gone, or its old path is taken), a second dialog offers to discard the run; otherwise the run stays undoable until its snapshot expires.
  ```yaml
  output:
    family: note.file
    destinations:
      - { folder: Projekte/Meyer, when: "Everything about the customer Meyer" }
      - { folder: Archiv/Rechnungen, when: "Invoices and receipts" }
    destinations_from: Projekte
  ```

With `per_note: true` on the `llm` task the model is called once per note, and the `target` of the following `actions` task may be `{{input}}`: it stands for the path of the note that call is about, so each note gets its own section or text. `{{input}}` without `per_note: true` is a definition error. Two `actions` tasks that both allow `section.replace` must not share a `target`.

**One model call per note (`per_note`).** With `per_note: true` the `llm` task runs once per note of its inputs, one after the other, and each call sees only that note. The actions of all calls together are the result of the task. At most 20 notes per task: the rest is skipped, `run.md` names them and the run ends `partial`. `on_error: skip` skips the one note and goes on, `on_error: abort` stops the run. A note that was read in part (the collector caps one note at 32 768 characters and all notes together at 262 144) is marked in `run.md` as "read in part"; a note that does not fit the model's context alone counts as an error of that call. The wall clock applies as before: when it runs out in the middle of such a task, the run ends `failed` and the message names the setting. **`max_writes` counts notes**, not actions: each note that is changed, created or moved counts once per run, so a note that is tagged and then moved counts once. For batches above the default of 10, raise the plugin setting "Max writes per run" first and then `max_writes` in the crew file, otherwise the actions task fails with `write_limit`. **Set `per_note: true` for large batches:** without it, notes beyond the total limit of 262 144 characters stand in the material without content (`[gekürzt]`) but stay writable, so the model can write to or move a note whose text it never saw.

**Several steps on the same note.** The run remembers the state it wrote last for each path. The staleness guard accepts a note whose current state is either the state at collection or that last own state, so a crew can first set frontmatter and then write a section on the same note. Any other change (you type in the note while the run is going) stays "stale".

### What the families do not promise

- A step must not build on the effect of an earlier step of the same run: appending to a note that the same run creates is not supported. The write steps check against the vault as it was before the run; several steps on an existing note are fine.
- Free text from the model (the content of new notes, sections, appended text) can contain things you did not want, for example a link, if a note it read led it there. Everything else the model chooses is structurally bound: paths come from the collected material, folders from the crew file, targets from a list, values from a value set. Check the result in `run.md` and use Undo.
- Two `actions` tasks must not have the same `target` if both allow `section.replace` (also two times `{{input}}`).
- A crew that allows `note.create`, `note.append` or `note.move` and does not set `review` waits for your approval before it writes (see below).

### Preview (`review`)

With `review: true` a run writes nothing at first: its actions wait as cards in the Vault Crews sidebar (“Waiting for approval”), each with the new text or the change. Leave out what you do not want, then **Apply** or **Discard**. Applying checks every note again: one that changed since the run is not written, the others are. Undo works as for any other run. Waiting runs survive a restart.

Without the field, a crew that can create, append or move notes waits for approval; other crews write directly. `review: false` in the team file makes a crew write directly. The shipped examples **Sort inbox** and **Classify transcript** wait for approval.

A waiting run is stored in the crew folder, so text that looks like an access key or password is masked there. With the preview on, a new note or an appended text is therefore written masked (`••••` or `[redacted-…]`), and the card says so. An action is refused, with the reason, if the mask would replace something (a field, the crew's section) or if its path, heading or field name looks like a key. Without the preview the note gets the original text.

The older names `output_schema: triage-v1` / `briefing-v1` remain valid as shorthands.

### Reading content (`include_content`)

By default `tasknotes.query` returns frontmatter only. For crews that need the note **text** (taggers, summarizers), set `include_content: true`:

```yaml
collector: tasknotes.query
params:
  folder: Notizen
  where_missing: [tags]
  include_content: true
```

### Handed-over notes (`input.notes`)

A collector `input.notes` takes the notes the run is given instead of searching the vault: from the sidebar or a command that is the Markdown note you have open (without one the crew does not start), from another plugin up to 20 paths. It reads them like `vault.read` does, skips protected, missing and non-Markdown paths, and needs no `params`. A crew has at most one such collector and cannot use `trigger: interval`. A handed note outside `write_scope` is read but not changed, and the notice and the result card say so.

```yaml
- id: collect
  kind: collector
  collector: input.notes
```

### Write safety (`write_scope`)

`write_scope` is a glob allowlist: a crew may write there and nowhere else. Set it as narrowly as possible — and point the collector's `folder` and `write_scope` at the same folder, otherwise proposals outside the write scope are discarded. The plugin-wide limit "Max writes per run" caps every team's `max_writes` on top of that.

### Recurring runs (`trigger: interval`)

A team with `trigger: interval` and `interval: 30m` (units `m`, `h`, `d`; at least `5m`) starts by itself while Obsidian is open, unless **Run crews on their schedule** is off. The first run comes one interval after the plugin loads, never at start-up. A due run goes through the same one-run lock as a click: if another run is active, that tick is skipped silently and the next interval counts from there. Nothing is made up after Obsidian was closed. Everything that protects a manual run still applies: schema validation, `write_scope`, the write cap and the undo snapshot.

## For other plugins

Other Obsidian plugins can list crews, start one with up to 20 handed-over notes, follow its progress, wait for the result and cancel it through `app.plugins.plugins["vault-crews"].api` (`apiVersion` 1). The same object offers the tools `list_crews` and `run_crew` for hosts with an agent loop. What a crew may write stays decided by its crew file and the Vault Crews settings. See [Plugin API v1](https://github.com/johannes-kaindl/vault-crews/blob/main/docs/API.md).

## Documentation

- [Documentation index](https://github.com/johannes-kaindl/vault-crews/blob/main/docs/README.md) — all guides in one place.
- [Getting started](https://github.com/johannes-kaindl/vault-crews/blob/main/docs/getting-started.md) — from the install to your first crew run and its undo.
- [Troubleshooting](https://github.com/johannes-kaindl/vault-crews/blob/main/docs/troubleshooting.md) — the exact message, its cause and the fix.

## License

Code: AGPL-3.0-or-later — see [`LICENSE`](https://github.com/johannes-kaindl/vault-crews/blob/main/LICENSE) for the full text. Documentation: CC BY-SA 4.0 ([`LICENSE-DOCS`](https://github.com/johannes-kaindl/vault-crews/blob/main/LICENSE-DOCS)). A commercial license is available on request — see [`LICENSING.md`](https://github.com/johannes-kaindl/vault-crews/blob/main/LICENSING.md).
