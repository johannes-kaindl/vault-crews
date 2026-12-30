---
plugin: vault-crews
bereich: how-to
summary: "Each entry starts with what you see — the wording is the plugin's own English text — then the cause and what to do."
---

# Troubleshooting

Each entry starts with what you see — the wording is the plugin's own English text — then the cause and what to do. If yours is not here, see [Getting help](#getting-help). Every run also writes a log (`run.md`, next to it `state.json`) that names the failing step; **Open log** in the panel or the notice takes you there.

## No crews found

> No crews found — install the example crews first.

**Cause:** the crew folder holds no team. Teams are only picked up from `<crew root>/teams/` and agents from `<crew root>/agents/`.

**Fix:** run **Install example crews**, or put your own team file into `teams/` under the crew root (default `_crews`, see **Settings → Vault Crews → Crews**). If the panel instead says "N file(s) with a crew-kind: field sit directly in the crew folder. Crews are only picked up from teams/ and agents/.", move those files into the two subfolders. A team or agent file has to lie directly in its folder: one in a further subfolder, such as `teams/work/`, does not run, and the crew is shown as invalid with the reason.

## The run is refused before it starts

> Note tagger: run refused — Start LM Studio, then run again.

**With the LLM Endpoint Manager installed,** the notice names the manager's reason instead of "Start LM Studio": for example that the endpoint you chose is missing its API key, is switched off or no longer exists. A crew does not fall back to another endpoint then. Each message says where to fix it. If you picked an endpoint of the manager and the manager is not active, enable it or remove the choice in the settings of Vault Crews. The run log (`run.md`) carries the manager's code in brackets, such as `(secret-missing)`.

**Cause (without the manager):** the plugin found no reachable endpoint. It tries the endpoints in the order of the list, skips the denied ones (port 8080 by default) and uses the first that answers.

**Fix:** start the server and load a model, then open **Settings → Vault Crews → Connection** and press **Check connections**. Each row says why it fails:

| Row status | Meaning |
|---|---|
| Connection refused — server not running or wrong port. | The server is off, or the port in the address is wrong. |
| Unknown host — typo in the address? | The host name does not resolve. |
| Timeout — network unreachable (wrong network / VPN off?). | The machine is not reachable from here. |
| Responds, but is not an OpenAI-compatible endpoint — wrong path/service? | Something answers, but it is not a chat-completions server. |
| Access denied — API key missing or invalid. | The server wants an API key. Enter it on that row. |
| The key is not sent: this address is plain http to another device. (below the row) | The server has a key but its address is `http` on another device. Use `https`, or turn on **Allow unencrypted in the home network** in that row (with the LLM Endpoint Manager: in the settings of that endpoint there). Anyone on the network path can read the key. |
| Not reachable — followed by the error text | Anything else; the text after the dash is what the connection reported. |

Local servers almost always need a port, for example `http://127.0.0.1:1234`.

## Model not found

> Note tagger: run refused — Model not found — choose a model on the active endpoint row, or check the model field in the agent note.

**Cause:** the active endpoint has no model chosen (the dropdown of its row reads **— (server picks)**), or the chosen model is not loaded on the server. (The plugin has no global "default model" — the model belongs to the endpoint row.) The run log names the model: "Modell nicht geladen: …" or "Für diesen Endpunkt ist kein Modell gewählt".

**Fix:** in **Settings → Vault Crews → Connection** choose the model in the dropdown of the active row, press **Refresh model list** if it is missing, and load it on the server. An agent note may pin its own `model:` — that only counts when the active endpoint carries that model, otherwise the row's model is used. The **Models** line under each crew in the panel shows both (the agent's wish, and the row's model as the fallback); it cannot tell which applies before a run, because the panel does not ask the endpoint. After a run it adds a **Last run** line per agent with the model that run used.

## The panel only says Waiting for output

> Waiting for output…

**Cause:** the live token stream is blocked by CORS. Obsidian sends the origin `app://obsidian.md`, and the server refuses it. The run itself is not affected: the plugin falls back to a non-streaming request and the result arrives when the task is done.

**Fix:** in LM Studio enable CORS (Settings → Developer → *Enable CORS*, or `lms server start --cors`). For Ollama set `OLLAMA_ORIGINS` to allow the Obsidian origin and restart it.

## The collector found 0 matching notes

> Note tagger: the collector found 0 matching notes in Notes — check the folder/filter.

**Cause:** the collector's `folder:` does not exist, is empty, or every note in it already satisfies the filter (for example `where_missing: [tags]` — all notes already have tags). No model call is made and nothing is written; the run ends as partial.

**Fix:** open the team file (`_crews/teams/<team>.md`) and check the collector's `folder:` and filter. Point `folder:` and `write_scope:` at the same folder — a proposal outside the write scope is discarded.

## The team or agent file has an error

> Task triage: run refused — The team or agent file has an error — check its fields.

**Cause:** the team or one of its agents does not parse: an unknown field value, a missing agent note, a `write_scope` that touches the denylist (`.obsidian/**`, `.git/**`, the crew root itself, dotfiles) or contains a `..` segment (`../x/**`, `a/../b/**`; the log says `".." is not allowed in write_scope`) or a NUL byte (the log says `NUL-Byte ist in write_scope nicht erlaubt`), or an entry that points at the vault root (`.`, `./`, `/`; the log says `ungültiger Eintrag`). An entry that ends in a slash or a `.` segment (`a/`, `a/**/`, `a/.`) is refused too (the log says `abschließender Schrägstrich oder Punkt-Segment ist in write_scope nicht erlaubt`). An absolute path (a leading `/` or `\`, as in `/abs/**`) is refused too: `write_scope` is relative to the vault (the log says `absoluter Pfad, write_scope ist vault-relativ`). A leading `./`, a `\` between names and doubled slashes are fine: `./a/**` is read as `a/**`. The panel warns before you start: "This crew has a problem and will likely fail: …".

**Fix:** the run log lists every error with its file. Correct the fields, then run again.

## The model's output could not be parsed

> The model's output could not be parsed, even after one repair attempt.

**Cause:** the model did not return valid JSON for the task's schema, twice. Small models do this often. The raw answers are kept under `runs/<id>/artifacts/`.

**Fix:** use a larger or instruction-tuned model, or make the agent note's instruction shorter and more explicit.

## The answer was cut off

> The answer ran into the token limit and was cut off — raise max_tokens in the agent note.

**Cause:** the model hit its output limit before the answer was complete.

**Fix:** raise `max_tokens` in the agent note. If the input is the problem instead — "The input was too large for the model's context window." — collect fewer notes (`limit:` in the collector) or load the model with a larger context.

## You need to see exactly what was sent and what came back

The run log (`run.md`) shows the result of each step, and `runs/<id>/artifacts/` keeps the raw answer only when it was invalid or needed a repair. To see every request and every raw response, including the reasoning and the failed or repeated calls:

**Fix:** switch on **Settings → Vault Crews → Advanced → Record every model call** and run the crew again. The run then writes `runs/<id>/calls.jsonl.gz` (one JSON line per request: full request body, raw response, reasoning, duration, status such as `ok`, `leer`, `abgeschnitten`, `ueberlauf`, `zeitueberschreitung`, `stille`, `abgebrochen`, `netzfehler`; never headers, API keys are redacted). Read it with `gunzip -c calls.jsonl.gz`. If Obsidian stopped in the middle of a run, the readable `calls.jsonl` is still there, unpacked.

The setting is off by default: run folders are never cleaned up, so every run keeps one such file, and the recording copies the text of the notes sent to the model into your vault. Switch it off again when you are done and delete the files you no longer need.

## The call took too long or the model went silent

> The call took too long and was stopped. The model stopped producing tokens.

**Cause:** the call ran into the **Call timeout** (300 s), or no new token arrived for the **Stall timeout** (60 s; only checked after the first data chunk, so model loading is never mistaken for a stall).

**Fix:** raise the timeouts under **Settings → Vault Crews → Advanced**, or use a faster model. Timeout changes apply from the next run.

## Too many proposed changes were rejected

> Too many proposed changes did not match the source material. The write limit for this run was reached.

**Cause:** the safety checks dropped more than half of a task's actions (the model invented paths or values that were not in the collected material), or the run hit **Max writes per run**. Nothing half-consistent is applied.

**Fix:** for the first, sharpen the agent's instruction or use a stronger model. For the second, raise **Max writes per run** under **Safety** — a team's own `max_writes` can only be lower than that setting.

## A run is already in progress

> A run is already in progress.

**Cause:** only one run at a time. If Obsidian closed unexpectedly during a run, an orphaned lock is left over instead.

**Fix:** wait for the running crew or use **Abort current run**. After a crash the plugin offers **Recover interrupted run** on the next start — **Finish orphaned run (keep partial changes)** commits what was written so far and clears the lock; the changes stay undoable.

## Undo leaves a file unticked

> changed since — not selected. Tick to overwrite anyway.

**Cause:** the note was edited after the run. Restoring it would overwrite that edit, so it is not preselected. A note that is not valid UTF-8 and was moved by 0.34.0 or older is listed this way even when nobody touched it.

**Fix:** leave it unticked to keep the edit, or tick it to restore the state before the run anyway. The current state is saved before the undo writes, so you can get it back with **Versions of this file**. Notes the run created go to the Obsidian trash, never a hard delete.

## The model kept reasoning

> This model kept reasoning despite 'thinking: off' — suppression does not fully apply.

**Cause:** some models think whatever the request says. The run is not wrong, but reasoning tokens cost time. Since 0.13.0 this notice also appears for agents with `thinking: auto` (the default): `auto` now asks for the thinking level of the **Request** settings, which is off unless you changed it. Before, `auto` sent nothing and the server's own default applied.

**Fix:** none needed; pick a different model if the delay matters.

## Vault Crews does not start

> Vault Crews has not started, because its settings file cannot be read (…).

**Cause:** the plugin's `data.json` is damaged, only half synced or held by another program. Until it can be read, the panel, the commands, the settings and the scheduled runs are missing. The file stays as it is. If you closed the notice, **Vault Crews: Check settings file** in the command palette shows it again.

**Fix:** if a sync is still running or another program is using the file, let it finish. Otherwise restore the file from a backup or from the version history of Obsidian Sync. Vault Crews then starts by itself.

If there is no good version, press **Start over with default settings** in the notice. Crews with a schedule then rest until you switch them on again in the settings under “Safety”. Choose your endpoint and add your denied endpoints again before you start any crew. Your synced devices get the new settings too. The damaged file stays in the plugin folder as `data-unreadable-….json`. It can contain passwords or tokens, so delete it when you no longer need it.

> Vault Crews: The damaged settings file could not be read or renamed, so nothing was changed (…).

**Fix:** check whether the file is write-protected or in use by another program, then run **Vault Crews: Check settings file** and try again.

## Getting help

Still stuck? [Open an issue](https://github.com/johannes-kaindl/vault-crews/issues) with your Obsidian version, the plugin version (Settings → Community plugins), the server and model you use, and the `run.md` of the failing run (remove note content you do not want to share).
