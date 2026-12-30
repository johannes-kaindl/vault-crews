# Security Policy

## Supported Versions

Security updates are provided for the most recently released version of Vault Crews. Older versions do not receive backported fixes; please update to the latest release.

## Reporting a Vulnerability

Please do **not** report security vulnerabilities through public issues. Report them privately by email to **code@jkaindl.de** (PGP-encrypted mail is welcome). You will receive a prompt acknowledgement and updates as the fix progresses.

## Data Handling / Scope

Vault Crews sends the text of your notes to a language model and writes the answers into your vault. That makes this section worth reading:

- **What is sent, and when:** a run sends the notes its crew collects, together with the crew's instructions. A run starts when you start it, when another plugin or the command line starts it, or at a fixed interval if the crew file sets one and “Run crews on their schedule” is on. Opening the settings asks your endpoints whether they answer, which models they have and how much context those take; no note text goes with that.
- **Where it goes:** to the endpoint you chose. Without a choice it is the first one that answers, in the order of the plugin's own list or of the LLM Endpoint Manager. If that endpoint is on another computer or belongs to a provider, the note text leaves your device. There is no telemetry.
- **Keys:** API keys are kept in the Obsidian keychain, not in `data.json`. A key goes only over `https` or to your own machine, unless you allow plain `http` for that endpoint, and only to the server it was entered for.
- **Secrets in notes are masked by pattern before a model sees them:** private keys, `Bearer` tokens and common API key formats. A secret in another form is sent as it is, and so are e-mail addresses, names and other personal data.
- **What a crew may write** is set by its file: the folders in `write_scope`, the allowed actions and a limit on the number of writes. The Obsidian configuration folder, the crew folder, `.git`, `_vaultrag` and hidden files stay closed to it. When a crew moves a note, Obsidian also updates the links to it in other notes. A crew that creates, appends to or moves notes waits for your approval unless its file says `review: false`; a crew that only changes properties or replaces a section writes without asking unless its file says `review: true`. Read a crew file from someone else before you run it.
- **Copies of your notes:** before a run changes a note, the previous text is stored unmasked under `plugins/vault-crews/snapshots/` in the Obsidian configuration folder, so that you can undo the run. These copies thin out over about six months. If you delete a note because of its content, a copy can still be there.
- **Run logs** (`runs/` in the crew folder) contain what the model answered. Keys and the secret patterns above are masked there; other note content is not. Run logs are not deleted automatically. With **Record every model call** (off by default) the full requests are stored as well.
- **Other plugins** can list your crews, start one and choose the notes it reads, without asking you first. What the crew may write still comes from its file, and its approval step stays in place. The caller's name in the log is what that plugin claims.

If you have questions about the plugin's data handling beyond what is described here, the same private contact applies.
