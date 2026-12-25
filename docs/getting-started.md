---
plugin: vault-crews
bereich: tutorial
summary: "This walk-through takes you from a fresh install to a crew that has tagged a few notes — and to the undo that takes the tags away again."
---

# Getting started

This walk-through takes you from a fresh install to a crew that has tagged a few notes — and to the undo that takes the tags away again. It needs about fifteen minutes and a local model server.

## 1. Start a local model server

Vault Crews talks to any OpenAI-compatible server. The default address is `http://127.0.0.1:1234`, which is what [LM Studio](https://lmstudio.ai) uses out of the box; Ollama listens on `http://127.0.0.1:11434`.

1. Start the server and load a chat model.
2. Enable CORS on the server, otherwise the live token stream is blocked. In LM Studio: Settings → Developer → *Enable CORS* (or `lms server start --cors`). Ollama needs the environment variable `OLLAMA_ORIGINS` to allow Obsidian. Without CORS the run still completes, but the panel shows "Waiting for output…" until the task is done — see [Troubleshooting](troubleshooting.md#the-panel-only-says-waiting-for-output).

New to local models? The [local LLM setup guide](https://jkaindl.de/uplink/llm-setup/) covers server, model and access from other devices.

## 2. Install and enable the plugin

Follow one of the [install routes in the README](https://github.com/johannes-kaindl/vault-crews/blob/main/README.md#install), then enable **Vault Crews** under **Settings → Community plugins**. The plugin is desktop-only.

## 3. Check the connection and pick a model

Open **Settings → Community plugins → Vault Crews**. Under **Connection** the first row of **Endpoints** already holds `http://127.0.0.1:1234`. Its status line should read **Connected** and the row is marked **Active**. If your server runs elsewhere, change the address there.

Every endpoint row carries its own model. Open the model dropdown of the active row and choose the model you loaded (**Refresh model list** re-reads it from the server). A row set to **— (server picks)** has no model; every run on it stops with "Model not found" unless the agent note names one with `model:`. Under a row that is reachable and has a model, the settings show the context window the server reports ("Context: loaded N · max M tokens").

To see which model and thinking level each agent of a crew will get, open **Models** under the crew in the panel. It is read-only: it shows the `model:` and `thinking:` of the agent notes next to the model of the endpoint row, which is the fallback. After a run, the same block adds one **Last run** line per agent with the model that run actually used.

If the **LLM Endpoint Manager** plugin is installed, the endpoint and model come from there instead; the settings then show its picker. A crew then runs only on the endpoint you pick; with automatic, the manager chooses.

## 4. Install the example crews

Run the command **Install example crews** (or press the button of the same name under **Crews** in the settings). It creates the crew folder `_crews` with six ready-made teams — **Task triage**, **Daily briefing**, **Note tagger**, **Maturity tagger**, **Sort inbox**, **Classify transcript** (with a German Obsidian interface they come in German: Task-Triage, Daily-Briefing, Notiz-Tagger, Reifegrad-Tagger, Eingangsordner einsortieren, Transkript einordnen) — their agents, and the `runs.base` dashboard. A notice says "Example crews installed (N file(s))."; running it again changes nothing that already exists.

## 5. Prepare a few notes

The **Note tagger** crew reads notes in the folder `Notes` that have no `tags` property and proposes two to four tags for each. Create the folder `Notes` in your vault and put two or three short notes in it, without a `tags` property.

The folder is set in the team file `_crews/teams/note-tagger.md`, in two places that must match: the collector's `folder:` and the team's `write_scope:`. Change both if your notes live elsewhere.

## 6. Run the crew

1. Click the list icon in the ribbon, or run **Open sidebar**. The panel opens in the sidebar and lists the teams it found.
2. Press **Run** on **Note tagger**. Or use the command **Run crew Note tagger**.
3. Watch the panel: each task shows Waiting → Running → Ok. With CORS enabled the model's reasoning and output stream in live.

When the run ends a notice reads "Note tagger: run completed — N file(s) written." Open one of your notes: it now has a `tags` property.

## 7. Read the log and undo

- **Open log** (in the panel's result card or the notice) opens `run.md`: what the crew collected, what the model proposed, what was written and what was skipped.
- **Undo** in the panel's **History** tab, or the command **Undo last run**, shows the team, the time and each file it would restore, and asks before it acts. Files unchanged since the run are preselected. Confirm, and the notes are back in their pre-run state — no git repository needed.

That is the whole loop. To write your own crews, see [Writing your own crews](https://github.com/johannes-kaindl/vault-crews/blob/main/README.md#writing-your-own-crews) in the README.
