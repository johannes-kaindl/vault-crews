---
plugin: vault-crews
bereich: reference
summary: "Vault Crews offers other Obsidian plugins a narrow, versioned API: list the crews, run one (with or without handed-over notes), watch it, wait for the result and cancel it."
---

# Plugin API v1

Vault Crews offers other Obsidian plugins a narrow, versioned API: list the crews, run one (with or without handed-over notes), watch it, wait for the result and cancel it. The same object also offers two tools for hosts with an agent loop (Koda). What a crew may write comes from its crew file and the Vault Crews settings alone; no caller can widen it.

Implementation: `src/vendor/kit-app/vault-crews/core/api.ts` (`createVaultCrewsApi`) on top of the run queue `src/vendor/kit-app/vault-crews/core/run-queue.ts`. The contract is frozen in obsidian-kit, module `vault-crews-source` (types, constants, `isVaultCrewsApi`); changes are additive or a new `apiVersion`.

## Access

```ts
const crews = app.plugins.plugins["vault-crews"]?.api;
if (crews?.apiVersion !== 1) return;
const ticket = await crews.run("classify-transcript", { caller: "my-plugin", notes: ["Transcripts/scan.md"] });
if ("error" in ticket) return;                 // e.g. "notes-not-accepted"
const summary = await crews.wait(ticket.ticket);
```

Plugins that only want to hand notes over use the kit call `handOverToCrew` (obsidian-kit `crew-handover`) instead: it carries the on/off switch, the fallback and the split into packets.

## Consumer rules

1. Look the API up on every call and never cache it: Vault Crews can be disabled or reloaded at any time.
2. Check `apiVersion` (or `isVaultCrewsApi`) before relying on the shape.
3. Take the types from the kit module instead of importing them from this repository.
4. No method throws. Check the result for `error`; `message` is display text, `error` is the code.
5. Treat unknown `status` and `error` values as a failure; new values can be added.

## Methods

```ts
apiVersion: 1
version: 1                                         // the library's tool-provider contract, see "Tools"
list(): CrewInfo[]
status(): { running: { ticket: string; crewId: string } | null; queued: number }
run(crewId: string, opts: { caller: string; notes?: string[] }): Promise<CrewRunTicket | CrewsApiError>
validate?(file: { kind: "team" | "agent"; path: string; content: string }): Promise<CrewValidation | CrewsApiError>
template?(kind: "team" | "agent", lang?: "de" | "en"): string
crewFileKind?(path: string): "team" | "agent" | null
wait(ticket: string): Promise<CrewRunSummary | CrewsApiError>
abort(ticket: string): Promise<{ aborted: boolean } | CrewsApiError>
on(event: "finished", cb: (summary: CrewRunSummary) => void): () => void
on(event: "progress", cb: (progress: CrewRunProgress) => void): () => void
tools(opts?: { lang?: "de" | "en" }): ProviderToolDef[]
executeTool(name: string, args: Record<string, unknown>, opts?: ProviderCallOptions): Promise<ProviderResult>
```

- `list()` is synchronous and empty until Obsidian's layout is ready. `CrewInfo` carries `id` (the file name of the team note), `name`, `description`, `acceptsNotes`, `writeScope` (for display; only Vault Crews decides whether a path fits), `review` and `valid`. A crew file with an error is listed with `valid: false`, `acceptsNotes: false` and an empty `writeScope`.
- `validate`, `template` and `crewFileKind` are optional (older versions of the plugin do not have them). `crewFileKind` tells whether a path is a Markdown file under `teams/` or `agents/` of the crew folder, subfolders included, and answers `null` for anything else. `validate` checks the text of a crew file as the run would read it and answers `{ valid, errors }`; broken frontmatter is an error line, not a thrown exception. `template` returns the text of an example team or agent note. Both write nothing.
- `run` returns as soon as the entry is accepted, not when the run ends. It waits for the first build of the crew list and reads the crew file fresh. It takes exactly a crew id, a caller name and up to 20 note paths inside the vault; anything else in the options is ignored. `position: 0` means the run starts now.
- `caller` is stored in the run log and in the summary: control and format characters become spaces, the name is cut to 80 characters, and it never goes into a prompt.
- One run at a time. Further `run` calls wait in a queue in memory (at most 20, then `queue-full`). A waiting entry with the same crew and the same paths is not added twice; the existing ticket comes back (a run confirmed through `run_crew` only merges with one confirmed for the same preview). While "Undo last run" writes the old state back, nothing starts and `run` calls wait in the queue. The queue is lost when the plugin unloads.
- Every run has a ticket, whoever started it. Runs from the sidebar, from a command and from the interval trigger carry the callers `vault-crews:panel`, `vault-crews:command` and `vault-crews:interval`; they never queue (the sidebar and the command say that a run is in progress, the interval skips that tick).
- `wait` resolves with the summary; `status` is `ok`, `partial`, `failed`, `aborted`, `refused` or `pending`. `runId` is `null` when the entry never left the queue. `errorKind` is a code; the list of codes is not part of the contract. Vault Crews remembers the last 200 finished tickets.
- A refusal that would hit every run (`endpoint_unreachable`, or `io` because the run lock is held) closes all waiting entries with the same status and `errorKind` and shows one notice with their number. Other refusals only concern that crew; the queue goes on.
- `abort` removes a waiting entry (summary `aborted`, `runId: null`) or cancels the running one like the command "Abort current run". `{ aborted: false }` means the run had already ended.
- `on` returns the unsubscribe function. A throwing callback disturbs neither the run nor other subscribers.
- After the plugin unloads, `list()`, `tools()` and `status()` are empty, `run`, `wait`, `abort` and `executeTool` answer `unloaded`, and open `wait` calls resolve with it.

## Handed-over notes

A crew accepts notes when it has a collector `input.notes` (at most one, not with `trigger: interval`). It reads the handed paths like `vault.read` does: protected and missing paths are skipped, only Markdown notes, the same size limits, frontmatter taken from the file content. **A handed note outside the crew's `write_scope` is read but not changed.** If it is the only thing the crew tries to write, the run ends `failed` with `errorKind: "consistency"`, and the notice and the result card say that the note is outside the write scope. `run.md` and `state.json` name the caller and the paths.

## Errors

| `error` | meaning |
|---|---|
| `invalid-input` | crew id or caller missing, `notes` not a list of paths, more than 20 paths, a path leaves the vault |
| `unknown-crew` | no crew with this id |
| `crew-invalid` | the crew file has an error |
| `notes-not-accepted` | notes handed to a crew without `input.notes` |
| `notes-required` | the crew expects notes and got none |
| `queue-full` | 20 entries are already waiting |
| `unknown-ticket` | no such ticket |
| `unloaded` | the plugin has been unloaded |

A start that the run itself refuses (endpoint not reachable, model missing) is not an error value of `run`: it is a summary with `status: "refused"`.

## Tools

The object also fulfils the kit contract `tool-provider` (`version: 1`). `tools()` is empty while there is no valid crew.

| Name | writes | Parameters |
|---|---|---|
| `list_crews` | `false` | none |
| `run_crew` | `true` | `{ crew: string; notes?: string[] }` |

- `run_crew` checks the crew first, then calls `confirm` exactly once before the start; without `confirm`, or when it answers anything but `true` or throws, the result is `needs-confirm` and nothing starts.
- The confirmation holds for the run: when it starts, the crew file it reads is compared with the preview. If it could touch a path that was not listed (a widened `write_scope`, the permission to move notes, another crew folder), the run is `refused` with `errorKind` `scope_changed`, nothing in the crew's scope is written and the queue goes on. A direct `run` carries no confirmed paths: the crew file at the start applies.
- The preview's `paths` is the upper bound in glob form of what the run can touch: the globs of the crew's `write_scope`, `<crew folder>/runs/**` and `<configDir>/plugins/vault-crews/**` (undo snapshots and the last run). A crew that may move notes also names `**/*.md` and `**/*.canvas`, because Obsidian updates links there.
- After the confirmation it waits for the end and answers with status, number of writes, the error class in words and the summary in `data`. A `pending` run says that the crew has put its actions up for approval in the Vault Crews sidebar and that nothing has been written yet.
- **A host cannot cancel the call.** If the conversation is aborted, the crew keeps running and ends by itself; the command "Abort current run" cancels it.
- Error mapping: `unknown-crew`, `notes-not-accepted`, `notes-required` and `invalid-input` become `bad-args` (with `field`); `queue-full` and `unloaded` become `unavailable` (with the code in `detail`); `crew-invalid` becomes `failed`.

## What the API does not do

- It passes through neither the plugin object nor the orchestrator, and it offers no way to change `write_scope`, actions, limits, protected paths or endpoints.
- It asks for no consent of its own: a plugin that can call it can also trigger the command `run-crew:<id>`. When a crew runs can be influenced by a caller; what it may write cannot.
