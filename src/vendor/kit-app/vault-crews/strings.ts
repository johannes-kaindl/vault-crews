// vendored from obsidian-kit@0.145.0, src/apps/vault-crews/strings.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// UI-Strings des Plugins (EN kanonisch, DE Übersetzung) — registriert die vendorte
// i18n-Engine (src/vendor/kit/i18n.ts). main.ts (Task 16b) ruft registerI18n() +
// setLang(pickLang(getLanguage())) einmalig im onload auf, VOR addCommand/
// addSettingTab/addRibbonIcon. Panel (Task 17) und Installer (Task 18) importieren
// nur t() aus dem vendorten Modul und verwenden die hier definierten Keys.
//
// Key-Namespaces: cmd.* (Commands) · settings.<gruppe>.* (SettingsTab) ·
// notice.* (Notices, inkl. notice.errorKind.<ErrorKind> für die „eine Handlung"
// aus Spec §7) · undo.* (Bestätigungs-Modal „Undo last run") · panel.* (Run-Panel-
// Vokabular, Task 17) · recovery.* (Crash-Recovery-Modal, Task 17).
import { defineStrings } from "../../kit/i18n";

export const VAULT_CREWS_STRINGS_EN: Record<string, string> = {
  // --- Commands (Spec §6.1, sentence-case, keine Default-Hotkeys) -----------
  "cmd.runCrew": "Run crew…",
  "cmd.runCrewNamed": "Run crew {0}",
  "cmd.abortRun": "Abort current run",
  "cmd.undoLastRun": "Undo last run",
  "cmd.openPanel": "Open crews panel",
  "cmd.openLastRunLog": "Open last run log",
  "cmd.installExamples": "Install example crews",
  "cmd.showCrewFolder": "Show crew folder in the file explorer",
  "notice.crewFolder.hidden": "The crew folder is hidden in the file explorer — turn off \"Hide crew folder in the file explorer\" in the Vault Crews settings to see it.",
  "notice.crewFolder.missing": "There is no crew folder yet — run \"Install example crews\" or create the folder named in the settings.",
  "notice.crewFolder.noExplorer": "The file explorer is not available — enable the core plugin \"Files\".",

  // --- Settings — Connection --------------------------------------------------
  "settings.connection.endpoints.name": "Endpoints",
  "settings.connection.endpoints.desc":
    "Local LLM server addresses (LM Studio, Ollama). Tried in order until one responds; the reachable one is marked active.",
  "settings.connection.endpoints.add": "Add an endpoint…",
  "settings.connection.remove": "Remove",
  "settings.connection.presetAdd": "+ {0}",
  "settings.connection.probe": "Check connections",
  "settings.connection.deniedEndpoints.name": "Denied endpoints",
  "settings.connection.deniedEndpoints.desc":
    "Endpoints that are never used, even if listed above. Port 8080 is denied by default because it is reserved for a mono-consumer local server (OpenClaw), which only ever accepts one connection.",
  "settings.connection.apiKey.placeholder": "API key (optional)",
  "settings.connection.model.placeholder": "Model id",
  "settings.connection.aria.url": "Endpoint URL",
  "settings.connection.aria.add": "Add endpoint URL",
  "settings.connection.aria.apiKey": "API key for {0}",
  "settings.connection.aria.model": "Model for {0}",
  "settings.connection.model.hint.unreachable": "Endpoint unreachable — showing the last known value.",
  "settings.connection.model.hint.noList": "This endpoint does not report a model list — type the model id.",
  "settings.connection.model.saved": "(saved)",
  "settings.connection.model.refresh": "Refresh model list",
  "settings.connection.moveToFront": "Use first",
  "settings.connection.thirdParty": "This endpoint has an API key — requests leave your machine.",
  "settings.connection.probing": "Testing…",
  "settings.connection.role.active": "Active",
  "settings.connection.role.unreachable": "Unreachable",
  "settings.connection.role.modelMismatch": "Reachable, but skipped (model mismatch)",
  "settings.connection.role.standby": "Standby — position {0}",
  "settings.connection.source.managed": "Endpoints come from the LLM Endpoint Manager",
  "settings.connection.source.managedDesc": "This plugin uses the endpoints configured in the LLM Endpoint Manager plugin. Your local list stays as a fallback.",
  "settings.connection.source.openManager": "Open manager settings",
  "settings.connection.source.pickEndpoint": "Endpoint",
  "settings.connection.source.automatic": "automatic (first reachable)",
  "settings.connection.source.model": "Model",
  "settings.connection.source.importLocal": "Copy local endpoints into the manager",
  "settings.connection.source.imported": "Copied: {0} new, {1} merged.",
  "settings.connection.source.importFailed": "Copying failed.",
  "settings.connection.saveFailed": "Could not save — check the console.",
  "settings.connection.capabilities.thinking.confirmed": "Reasoning: confirmed by the endpoint",
  "settings.connection.capabilities.thinking.likely": "Reasoning: likely (guessed from the name)",
  "settings.connection.capabilities.thinking.no": "Reasoning: not supported",
  "settings.connection.capabilities.vision.confirmed": "Images: confirmed by the endpoint",
  "settings.connection.capabilities.vision.likely": "Images: likely (guessed from the name)",

  // --- Settings — Endpoint status & input warnings (kind/rule → localized text) -----

  // --- Settings — Crews ---------------------------------------------------
  "settings.crews.crewRoot.name": "Crew root folder",
  "settings.crews.crewRoot.desc": "Vault-relative folder that holds agents, teams and run logs.",
  "settings.crews.installExamples.name": "Install example crews",
  "settings.crews.installExamples.desc":
    "Adds a starter agent and team so there is something to run right away.",
  "settings.crews.installExamples.button": "Install example crews",

  // --- Settings — Safety ---------------------------------------------------
  "settings.area.safety": "Safety",
  "settings.area.safetyDesc": "What a run may write and how long it may take",
  "settings.area.request": "Request",
  "settings.area.requestDesc": "What a run sends to the model",
  "settings.safety.maxWrites.name": "Max writes per run",
  "settings.safety.maxWrites.desc":
    "Plugin-wide maximum number of files a single run may write. Teams may set a lower limit in their own file, but never a higher one. 0 stops all crews from writing.",
  "settings.safety.wallClockMinutes.name": "Wall-clock limit (minutes)",
  "settings.safety.wallClockMinutes.desc":
    "Plugin-wide maximum runtime for a single run. The run is aborted once this is exceeded, regardless of the team file.",
  "settings.safety.undoHistoryDepth.name": "Undo history depth",
  "settings.safety.undoHistoryDepth.desc":
    "How many runs of the current day keep an undo snapshot. Restoring a run saves the state before it as a snapshot of its own, which counts too. Older days thin out automatically: one snapshot per day for a week, then per week and per month, and after six months none. Snapshots live in a hidden plugin folder, not in your notes.",

  // --- Settings — Advanced -------------------------------------------------
  "settings.advanced.callTimeoutS.name": "Call timeout (seconds)",
  "settings.advanced.callTimeoutS.desc":
    "Hard timeout per model call. Kept generous by default because just-in-time model loading can take a while.",
  "settings.advanced.stallTimeoutS.name": "Stall timeout (seconds)",
  "settings.advanced.stallTimeoutS.desc":
    "Aborts a call if no new token arrives for this long. Only checked after the first token, so just-in-time model loading is never mistaken for a stall.",

  "settings.advanced.recordCalls.name": "Record every model call",
  "settings.advanced.recordCalls.desc":
    "Writes each model call of a run (full request, raw response, reasoning, duration, status; never headers, keys are redacted) as one line to calls.jsonl.gz in the run folder (<crew folder>/runs/<run>/). Off by default, because run folders are never cleaned up and the recording duplicates the text of the notes that were sent to the model. A crew that runs often therefore adds one such file per run to your vault. Use it to find out why a model answered the way it did.",

  // --- Notices — install --------------------------------------------------
  "notice.install.ok": "Example crews installed ({0} file(s)).",
  "notice.install.exists": "Example crews are already installed.",

  // --- Notices — one per run end (Spec §6.2) ------------------------------
  "notice.run.emptyCollector": "{0}: the collector found 0 matching notes in {1} — check the folder/filter.",
  "notice.run.openLog": "Open log",
  "notice.run.ok": "{0}: run completed — {1} file(s) written.",
  "notice.run.partial": "{0}: run partially completed — {1} file(s) written.",
  "notice.run.failed": "{0}: run failed — {1}",
  "notice.run.refused": "{0}: run refused — {1}",
  "notice.run.aborted": "{0}: run aborted — {1} file(s) written before stopping.",
  "notice.run.alwaysOnThinker": "This model kept reasoning despite 'thinking: off' — suppression does not fully apply.",

  // --- Notices — run-command guard states (main.ts wiring, Task 16b) -------
  "notice.run.inProgress": "A run is already in progress.",
  "notice.run.checkingRecovery": "Vault Crews is still checking the last run. Try again in a moment.",
  "notice.run.needsActiveNote": "{0} works on the note you have open — open a Markdown note, then start it again.",
  "notice.run.inputOutsideScope": "The handed-over note {0} is outside the crew's write_scope: it was read but not changed.",
  "notice.queue.closed": "{0} waiting handover(s) were not run: {1}",
  "notice.queue.lock": "the run lock is held (another run is active, or a crashed run left it behind).",
  "panel.queue.one": "{0} handover waiting",
  "panel.queue.many": "{0} handovers waiting",
  "panel.nextAction.inputOutsideScope": "{0} is outside the crew's write_scope: move the note there or widen write_scope in the crew file, then run again.",
  "notice.run.noActiveRun": "No run is currently active.",
  "notice.run.noTeams": "No crews found — install the example crews first.",
  "notice.run.noLastRun": "No previous run yet — run a crew first.",
  "notice.settingsUnavailable": "Could not open the settings here. Open them from Settings → Community plugins → Vault Crews.",

  // --- Notices — error-kind reason text (matches core ErrorKind 1:1, Spec §7) —
  // used to fill the "{1}" of notice.run.failed/refused with one actionable line.
  "notice.errorKind.endpoint_unreachable": "Start LM Studio, then run again.",
  "notice.errorKind.endpoint_error": "The server rejected the call — see the run log for details.",
  "notice.errorKind.model_missing": "Model not found — choose a model on the active endpoint row, or check the model field in the agent note.",
  "notice.errorKind.timeout": "The call took too long and was stopped.",
  "notice.errorKind.stalled": "The model stopped producing tokens.",
  "notice.errorKind.invalid_output": "The model's output could not be parsed, even after one repair attempt.",
  "notice.errorKind.output_truncated": "The answer ran into the token limit and was cut off — raise max_tokens in the agent note.",
  "notice.errorKind.context_overflow": "The input was too large for the model's context window.",
  "notice.errorKind.crew_invalid": "The team or agent file has an error — check its fields.",
  "notice.errorKind.write_limit": "The write limit for this run was reached.",
  "notice.errorKind.consistency": "Too many proposed changes did not match the source material.",
  "notice.errorKind.aborted": "The run was aborted.",
  "notice.errorKind.io": "A file operation failed unexpectedly.",
  "notice.errorKind.links_not_followed": "This crew moves notes, but Obsidian is not set to update links when notes move. This setting is off by default in Obsidian. Turn on Settings → Files & Links → “Automatically update internal links”; until then the crew does not start.",
  "notice.errorKind.scope_changed": "The crew file or the crew folder changed after the confirmation: the run could touch paths that were not shown. Nothing was started; confirm again.",

  // --- Undo confirmation modal (Snapshot-Undo: Team, Zeitpunkt, Dateien) ------
  "common.cancel": "Cancel",
  "undo.title": "Undo last run",
  "undo.logMarker": "> [!warning] This run was undone.",
  "notice.undo.ok": "Undo complete — restored {0} file(s) to the state before the run.",
  "notice.undo.okSkipped": "Undo complete — restored {0} file(s); {1} moved note(s) were left where they are.",
  "notice.undo.partial": "Undo partly done — restored {0} file(s); {1} note(s) were not restored, the run stays undoable.",
  "undo.discard.title": "Discard run?",
  "undo.discard.intro": "{0} note(s) of this run cannot be restored:",
  "undo.discard.entry": "{0} — {1}",
  "undo.discard.reason.changed": "not at its new path; the old path holds a different file or version",
  "undo.discard.reason.taken": "old path is taken, restorable once it is cleared",
  "undo.discard.reason.blocked": "its path must not be written",
  "undo.discard.warn": "If you discard the run, the pre-run copies of these notes are lost and the run can no longer be undone. Otherwise it stays undoable until its snapshot expires.",
  "undo.discard.confirmButton": "Discard run",
  "notice.undo.discarded": "Run discarded — restored {0} file(s); {1} note(s) could not be restored, their pre-run copies are gone.",
  "notice.undo.discardedKept": "Run discarded — restored {0} file(s); {1} note(s) could not be restored. A copy of the bytes of one of them was kept: {2}",
  "notice.undo.failed": "Undo did not finish — some notes may already be restored; the run stays undoable, try again.",
  "notice.undo.outdated": "Undo cancelled — the last run changed while the dialog was open. Start undo again.",

  // --- Run-panel vocabulary (Spec §6.2, Task 17) ---------------------------
  "panel.header.idle": "Crews",
  "panel.header.running": "Task {0}/{1}: {2}",
  "panel.status.waiting": "Waiting",
  "panel.status.running": "Running",
  "panel.status.ok": "Ok",
  "panel.status.failed": "Failed",
  "panel.status.skipped": "Skipped",
  "panel.status.stale": "Stale",
  // Run-level status vocabulary (RunStatus; extends the task-line vocabulary above with
  // the three values a TaskRecord can never have — ok/failed are shared on purpose).
  "panel.status.partial": "Partial",
  "panel.status.aborted": "Aborted",
  "panel.status.refused": "Refused",
  "panel.thinking": "Thinking… {0} tokens",
  "panel.streamEmpty": "Waiting for output…",
  "panel.cancel": "Cancel",
  "panel.cancelling": "Cancelling…",
  "panel.openLog": "Open log",
  "panel.viewFailure": "View failure",
  "panel.undo": "Undo",
  "panel.status.emptyCollector": "0 matching notes in {0}",
  "panel.nextAction": "Next action",
  "panel.nextAction.ok": "Review the written files, or undo if something looks wrong.",
  "panel.nextAction.emptyCollector": "The collector found 0 matching notes in {0} — check the folder/filter; the log names the source.",
  "panel.nextAction.partial": "Some steps were skipped — check the log for details.",
  "panel.idle.run": "Run",
  "panel.idle.never": "Never run",
  // Modelle je Crew (nur lesend): welches Modell und welche Denkstufe jeder Agent bekommt.
  "panel.models.heading": "Models",
  "panel.models.settings": "Change the fallback model in the settings",
  "panel.models.think.auto": "auto",
  "panel.models.think.on": "on",
  "panel.models.think.off": "off",
  "panel.models.agent": "{0}: {1} · thinking {2}",
  "panel.models.endpoint": "{0}: {1} — the endpoint row's model · thinking {2}",
  "panel.models.conditional": "{0}: {1} if the active endpoint has it, otherwise {2} (endpoint row) · thinking {3}",
  "panel.models.conditionalNone": "{0}: {1} if the active endpoint has it, otherwise no model — the run would stop before it starts · thinking {2}",
  "panel.models.conditionalManaged": "{0}: {1} if the active endpoint has it, otherwise the model the Endpoint Manager picks · thinking {2}",
  "panel.models.none": "{0}: no model chosen — the run would stop before it starts · thinking {1}",
  "panel.models.managed": "{0}: the model the Endpoint Manager picks at the start · thinking {1}",
  "panel.models.lastUsed": "Last run: {0}: {1}",
  "panel.done.filesWritten": "{0} file(s) written",
  "panel.done.duration": "{0}s",
  "panel.relative.justNow": "Just now",
  "panel.relative.minutesAgo": "{0}m ago",
  "panel.relative.hoursAgo": "{0}h ago",
  "panel.relative.daysAgo": "{0}d ago",
  // Hub navigation + honest abort UX (Run-Panel-UI-Überarbeitung)
  "panel.title": "Vault Crews",
  "panel.tab.crews": "Crews",
  "panel.tab.history": "History",
  "panel.idle.empty": "No crews yet.",
  "panel.idle.stray": "{0} file(s) with a crew-kind: field sit directly in the crew folder. Crews are only picked up from teams/ and agents/.",
  "panel.idle.problem": "This crew has a problem and will likely fail: {0}",
  "panel.done.back": "Back to overview",
  "panel.statusLine.running": "▶ {0}/{1} · {2}",
  "panel.statusLine.runningNote": "▶ {0}/{1} · {2} · Note {3} of {4}",
  "panel.statusLine.starting": "▶ Starting…",
  "panel.statusLine.aborting": "⏳ Abort requested…",
  "panel.abortNote.aborted": "Aborted before completion.",
  "panel.abortNote.finishedFirst": "The run finished before the abort took effect — nothing was aborted.",
  "panel.history.empty": "No runs yet.",
  "panel.history.crewsHeading": "Per crew",
  "panel.history.crewRow": "{0} — {1} · {2}",

  // --- Crash-recovery modal (Spec §7 "Obsidian-Crash mid-run", Task 17) ----
  "recovery.title": "Recover interrupted run",
  "recovery.finish": "Finish orphaned run (keep partial changes)",
  "recovery.explain":
    "Obsidian closed unexpectedly during a run of “{0}”. Finishing marks the run as aborted. What it already wrote stays in your vault, and you can undo it with “Undo last run”.",
  // Abschnitt „Anfrage" (Modus structured) — Wortlaut aus lingotuner/src/i18n/strings.ts, 2026-09-30
  "request.desc": "What a run sends with each model call: sampling values and thinking level, per model family.",
  "request.personaHint": "Values in an agent persona (temperature, seed, max_tokens, thinking) override the settings here for that agent.",
  "request.title": "Request",
  "request.dropped": "{0} saved request setting(s) were invalid and were reset to the profile.",
};

export const VAULT_CREWS_STRINGS_DE: Record<string, string> = {
  // --- Commands --------------------------------------------------------------
  "cmd.runCrew": "Crew ausführen…",
  "cmd.runCrewNamed": "Crew {0} ausführen",
  "cmd.abortRun": "Aktuellen Lauf abbrechen",
  "cmd.undoLastRun": "Letzten Lauf rückgängig machen",
  "cmd.openPanel": "Crews-Panel öffnen",
  "cmd.openLastRunLog": "Letztes Lauf-Protokoll öffnen",
  "cmd.installExamples": "Beispiel-Crews installieren",
  "cmd.showCrewFolder": "Crew-Ordner im Datei-Explorer zeigen",
  "notice.crewFolder.hidden": "Der Crew-Ordner ist im Datei-Explorer versteckt — in den Vault-Crews-Einstellungen „Crew-Ordner im Datei-Explorer ausblenden“ ausschalten, um ihn zu sehen.",
  "notice.crewFolder.missing": "Es gibt noch keinen Crew-Ordner — „Beispiel-Crews installieren“ ausführen oder den Ordner aus den Einstellungen anlegen.",
  "notice.crewFolder.noExplorer": "Der Datei-Explorer ist nicht verfügbar — das Kern-Plugin „Dateien“ aktivieren.",

  // --- Settings — Connection --------------------------------------------------
  "settings.connection.endpoints.name": "Endpunkte",
  "settings.connection.endpoints.desc":
    "Adressen lokaler LLM-Server (LM Studio, Ollama). Werden der Reihe nach probiert, bis einer antwortet; der erreichbare wird als aktiv markiert.",
  "settings.connection.endpoints.add": "Endpunkt hinzufügen…",
  "settings.connection.remove": "Entfernen",
  "settings.connection.presetAdd": "+ {0}",
  "settings.connection.probe": "Verbindungen prüfen",
  "settings.connection.deniedEndpoints.name": "Gesperrte Endpunkte",
  "settings.connection.deniedEndpoints.desc":
    "Endpunkte, die niemals verwendet werden, selbst wenn sie oben aufgeführt sind. Port 8080 ist standardmäßig gesperrt, weil er für einen Mono-Consumer-Lokalserver (OpenClaw) reserviert ist, der immer nur eine Verbindung gleichzeitig annimmt.",
  "settings.connection.apiKey.placeholder": "API-Schlüssel (optional)",
  "settings.connection.model.placeholder": "Modell-Id",
  "settings.connection.aria.url": "Endpunkt-URL",
  "settings.connection.aria.add": "Endpunkt-URL hinzufügen",
  "settings.connection.aria.apiKey": "API-Schlüssel für {0}",
  "settings.connection.aria.model": "Modell für {0}",
  "settings.connection.model.hint.unreachable": "Endpunkt nicht erreichbar — zuletzt bekannter Wert.",
  "settings.connection.model.hint.noList": "Dieser Endpunkt meldet keine Modell-Liste — Modell-Id eintragen.",
  "settings.connection.model.saved": "(gespeichert)",
  "settings.connection.model.refresh": "Modell-Liste neu laden",
  "settings.connection.moveToFront": "Zuerst verwenden",
  "settings.connection.thirdParty": "Dieser Endpunkt hat einen API-Schlüssel — Anfragen verlassen deinen Rechner.",
  "settings.connection.probing": "Wird geprüft …",
  "settings.connection.role.active": "Aktiv",
  "settings.connection.role.unreachable": "Nicht erreichbar",
  "settings.connection.role.modelMismatch": "Erreichbar, aber übersprungen (Modell passt nicht)",
  "settings.connection.role.standby": "Bereitschaft — Platz {0}",
  "settings.connection.source.managed": "Endpunkte kommen vom LLM Endpoint Manager",
  "settings.connection.source.managedDesc": "Dieses Plugin nutzt die Endpunkte aus dem Plugin LLM Endpoint Manager. Die lokale Liste bleibt als Rückfall erhalten.",
  "settings.connection.source.openManager": "Manager-Einstellungen öffnen",
  "settings.connection.source.pickEndpoint": "Endpunkt",
  "settings.connection.source.automatic": "automatisch (erster erreichbarer)",
  "settings.connection.source.model": "Modell",
  "settings.connection.source.importLocal": "Lokale Endpunkte in den Manager übernehmen",
  "settings.connection.source.imported": "Übernommen: {0} neu, {1} zusammengeführt.",
  "settings.connection.source.importFailed": "Übernahme fehlgeschlagen.",
  "settings.connection.saveFailed": "Konnte nicht speichern — siehe Konsole.",
  "settings.connection.capabilities.thinking.confirmed": "Reasoning: vom Endpunkt bestätigt",
  "settings.connection.capabilities.thinking.likely": "Reasoning: wahrscheinlich (aus dem Namen geraten)",
  "settings.connection.capabilities.thinking.no": "Reasoning: nicht unterstützt",
  "settings.connection.capabilities.vision.confirmed": "Bilder: vom Endpunkt bestätigt",
  "settings.connection.capabilities.vision.likely": "Bilder: wahrscheinlich (aus dem Namen geraten)",

  // --- Settings — Endpunkt-Status & Eingabe-Warnungen (kind/rule → lokalisiert) -----

  // --- Settings — Crews ---------------------------------------------------
  "settings.crews.crewRoot.name": "Crew-Wurzelordner",
  "settings.crews.crewRoot.desc": "Vault-relativer Ordner mit Agenten, Teams und Lauf-Protokollen.",
  "settings.crews.installExamples.name": "Beispiel-Crews installieren",
  "settings.crews.installExamples.desc":
    "Legt einen Beispiel-Agenten und ein Beispiel-Team an, damit direkt etwas zum Ausführen da ist.",
  "settings.crews.installExamples.button": "Beispiel-Crews installieren",

  // --- Settings — Safety ---------------------------------------------------
  "settings.area.safety": "Sicherheit",
  "settings.area.safetyDesc": "Wie viel ein Lauf schreiben darf und wie lange er dauern darf",
  "settings.area.request": "Anfrage",
  "settings.area.requestDesc": "Was ein Lauf an das Modell sendet",
  "settings.safety.maxWrites.name": "Max. Schreibvorgänge pro Lauf",
  "settings.safety.maxWrites.desc":
    "Plugin-weites Höchstlimit für Dateien, die ein einzelner Lauf schreiben darf. Teams dürfen in ihrer eigenen Datei ein niedrigeres Limit setzen, aber nie ein höheres. 0 stoppt das Schreiben aller Crews.",
  "settings.safety.wallClockMinutes.name": "Zeitlimit (Minuten)",
  "settings.safety.wallClockMinutes.desc":
    "Plugin-weite Höchstlaufzeit für einen einzelnen Lauf. Der Lauf wird abgebrochen, sobald sie überschritten ist — unabhängig von der Team-Datei.",
  "settings.safety.undoHistoryDepth.name": "Undo-Verlauf-Tiefe",
  "settings.safety.undoHistoryDepth.desc":
    "Wie viele Läufe des heutigen Tages einen Undo-Snapshot behalten. Jedes Zurückholen sichert den Stand davor als eigenen Snapshot, der mitzählt. Ältere Tage dünnen automatisch aus: eine Sicherung je Tag eine Woche lang, danach je Woche und je Monat, nach sechs Monaten keine mehr. Snapshots liegen in einem versteckten Plugin-Ordner, nicht in deinen Notizen.",

  // --- Settings — Advanced -------------------------------------------------
  "settings.advanced.callTimeoutS.name": "Aufruf-Timeout (Sekunden)",
  "settings.advanced.callTimeoutS.desc":
    "Hartes Timeout pro Modellaufruf. Standardmäßig großzügig, weil Just-in-Time-Laden des Modells etwas dauern kann.",
  "settings.advanced.stallTimeoutS.name": "Stillstand-Timeout (Sekunden)",
  "settings.advanced.stallTimeoutS.desc":
    "Bricht einen Aufruf ab, wenn so lange kein neues Token kommt. Wird erst nach dem ersten Token scharf geschaltet, damit Just-in-Time-Laden nicht als Stillstand gilt.",

  "settings.advanced.recordCalls.name": "Jeden Modellaufruf mitschneiden",
  "settings.advanced.recordCalls.desc":
    "Schreibt jeden Modellaufruf eines Laufs (volle Anfrage, Rohantwort, Denken, Dauer, Status; nie Kopfzeilen, Schlüssel sind geschwärzt) als eine Zeile nach calls.jsonl.gz im Lauf-Ordner (<Crew-Ordner>/runs/<Lauf>/). Standardmäßig aus, weil Lauf-Ordner nie aufgeräumt werden und der Mitschnitt den Text der Notizen dupliziert, die ans Modell gingen. Eine Crew, die oft läuft, legt so je Lauf eine solche Datei in deinen Vault. Gedacht zur Fehlersuche: warum hat das Modell so geantwortet?",

  // --- Notices — Installation ---------------------------------------------
  "notice.install.ok": "Beispiel-Crews installiert ({0} Datei(en)).",
  "notice.install.exists": "Beispiel-Crews sind bereits installiert.",

  // --- Notices — eine pro Lauf-Ende (Spec §6.2) ---------------------------
  "notice.run.emptyCollector": "{0}: Collector fand 0 passende Notizen in {1} — Ordner/Filter prüfen.",
  "notice.run.openLog": "Protokoll öffnen",
  "notice.run.ok": "{0}: Lauf abgeschlossen — {1} Datei(en) geschrieben.",
  "notice.run.partial": "{0}: Lauf teilweise abgeschlossen — {1} Datei(en) geschrieben.",
  "notice.run.failed": "{0}: Lauf fehlgeschlagen — {1}",
  "notice.run.refused": "{0}: Lauf verweigert — {1}",
  "notice.run.aborted": "{0}: Lauf abgebrochen — {1} Datei(en) vor dem Abbruch geschrieben.",
  "notice.run.alwaysOnThinker": "Dieses Modell hat trotz 'thinking: off' weitergedacht — die Unterdrückung greift nicht vollständig.",

  // --- Notices — Wächter-Zustände der Lauf-Commands (main.ts, Task 16b) ----
  "notice.run.inProgress": "Es läuft bereits ein Lauf.",
  "notice.run.checkingRecovery": "Vault Crews prüft noch den letzten Lauf. Gleich noch einmal versuchen.",
  "notice.run.needsActiveNote": "{0} arbeitet mit der geöffneten Notiz — eine Markdown-Notiz öffnen und erneut starten.",
  "notice.run.inputOutsideScope": "Die übergebene Notiz {0} liegt außerhalb des write_scope der Crew: sie wurde gelesen, aber nicht geändert.",
  "notice.queue.closed": "{0} wartende Übergabe(n) wurden nicht ausgeführt: {1}",
  "notice.queue.lock": "die Lauf-Sperre ist belegt (ein anderer Lauf ist aktiv, oder ein abgebrochener hat sie hinterlassen).",
  "panel.queue.one": "{0} Übergabe wartet",
  "panel.queue.many": "{0} Übergaben warten",
  "panel.nextAction.inputOutsideScope": "{0} liegt außerhalb des write_scope der Crew: die Notiz dorthin verschieben oder write_scope in der Crew-Datei erweitern, dann erneut ausführen.",
  "notice.run.noActiveRun": "Derzeit läuft kein Lauf.",
  "notice.run.noTeams": "Keine Crews gefunden — zuerst die Beispiel-Crews installieren.",
  "notice.run.noLastRun": "Noch kein vorheriger Lauf — zuerst eine Crew ausführen.",
  "notice.settingsUnavailable": "Die Einstellungen ließen sich hier nicht öffnen. Bitte über Einstellungen → Community-Plugins → Vault Crews öffnen.",

  // --- Notices — Fehlerklassen-Text (1:1 zu core-ErrorKind, Spec §7) ------
  "notice.errorKind.endpoint_unreachable": "LM Studio starten, dann erneut ausführen.",
  "notice.errorKind.endpoint_error": "Der Server hat den Aufruf abgelehnt — Details im Run-Log.",
  "notice.errorKind.model_missing": "Modell nicht gefunden — ein Modell in der aktiven Endpunkt-Zeile wählen oder das Modell-Feld der Agenten-Notiz prüfen.",
  "notice.errorKind.timeout": "Der Aufruf hat zu lange gedauert und wurde abgebrochen.",
  "notice.errorKind.stalled": "Das Modell hat aufgehört, Token zu erzeugen.",
  "notice.errorKind.invalid_output": "Die Ausgabe des Modells ließ sich auch nach einem Reparatur-Versuch nicht parsen.",
  "notice.errorKind.output_truncated": "Die Antwort lief ins Token-Limit und wurde abgeschnitten — max_tokens in der Agenten-Notiz erhöhen.",
  "notice.errorKind.context_overflow": "Die Eingabe war zu groß für das Kontextfenster des Modells.",
  "notice.errorKind.crew_invalid": "Die Team- oder Agenten-Datei enthält einen Fehler — Felder prüfen.",
  "notice.errorKind.write_limit": "Das Schreiblimit für diesen Lauf wurde erreicht.",
  "notice.errorKind.consistency": "Zu viele vorgeschlagene Änderungen passten nicht zum Quellmaterial.",
  "notice.errorKind.aborted": "Der Lauf wurde abgebrochen.",
  "notice.errorKind.io": "Eine Dateioperation ist unerwartet fehlgeschlagen.",
  "notice.errorKind.links_not_followed": "Diese Crew verschiebt Notizen, aber Obsidian zieht Links beim Verschieben nicht nach. Diese Einstellung ist in Obsidian standardmäßig aus. Einstellungen → Dateien und Links → „Interne Links automatisch aktualisieren“ einschalten; solange sie aus ist, startet die Crew nicht.",
  "notice.errorKind.scope_changed": "Crew-Datei oder Crew-Ordner haben sich nach der Bestätigung geändert: der Lauf könnte Pfade berühren, die nicht gezeigt wurden. Nichts gestartet; erneut bestätigen.",

  // --- Undo-Bestätigungs-Modal (Snapshot-Undo: Team, Zeitpunkt, Dateien) ------
  "common.cancel": "Abbrechen",
  "undo.title": "Letzten Lauf rückgängig machen",
  "undo.logMarker": "> [!warning] Dieser Lauf wurde rückgängig gemacht.",
  "notice.undo.ok": "Rückgängig gemacht — {0} Datei(en) auf den Stand vor dem Lauf zurückgesetzt.",
  "notice.undo.okSkipped": "Rückgängig gemacht — {0} Datei(en) zurückgesetzt; {1} verschobene Notiz(en) blieben, wo sie sind.",
  "notice.undo.partial": "Rückgängig teilweise — {0} Datei(en) zurückgesetzt; {1} Notiz(en) wurden nicht zurückgesetzt, der Lauf bleibt rückgängig-fähig.",
  "undo.discard.title": "Lauf verwerfen?",
  "undo.discard.intro": "{0} Notiz(en) dieses Laufs können nicht wiederhergestellt werden:",
  "undo.discard.entry": "{0} — {1}",
  "undo.discard.reason.changed": "nicht mehr am neuen Pfad; am alten Pfad liegt eine andere Datei oder Fassung",
  "undo.discard.reason.taken": "alter Pfad belegt, nach dem Freiräumen wiederherstellbar",
  "undo.discard.reason.blocked": "sein Pfad darf nicht beschrieben werden",
  "undo.discard.warn": "Verwirfst du den Lauf, sind die Vorab-Abbilder dieser Notizen verloren und der Lauf lässt sich nicht mehr rückgängig machen. Sonst bleibt er rückgängig-fähig, bis sein Snapshot ausläuft.",
  "undo.discard.confirmButton": "Lauf verwerfen",
  "notice.undo.discarded": "Lauf verworfen — {0} Datei(en) zurückgesetzt; {1} Notiz(en) konnten nicht wiederhergestellt werden, ihre Vorab-Abbilder sind verloren.",
  "notice.undo.discardedKept": "Lauf verworfen — {0} Datei(en) zurückgesetzt; {1} Notiz(en) konnten nicht wiederhergestellt werden. Eine Kopie der Bytes einer davon blieb liegen: {2}",
  "notice.undo.failed": "Rückgängig nicht abgeschlossen — einzelne Notizen können schon zurückgesetzt sein; der Lauf bleibt rückgängig-fähig, bitte erneut versuchen.",
  "notice.undo.outdated": "Rückgängig abgebrochen — der letzte Lauf hat sich geändert, während der Dialog offen war. Rückgängig erneut starten.",

  // --- Run-Panel-Vokabular (Spec §6.2, Task 17) ----------------------------
  "panel.header.idle": "Crews",
  "panel.header.running": "Task {0}/{1}: {2}",
  "panel.status.waiting": "Wartet",
  "panel.status.running": "Läuft",
  "panel.status.ok": "Ok",
  "panel.status.failed": "Fehlgeschlagen",
  "panel.status.skipped": "Übersprungen",
  "panel.status.stale": "Stale",
  "panel.status.partial": "Teilweise",
  "panel.status.aborted": "Abgebrochen",
  "panel.status.refused": "Verweigert",
  "panel.thinking": "Denkt … {0} Token",
  "panel.streamEmpty": "Warte auf Ausgabe …",
  "panel.cancel": "Abbrechen",
  "panel.cancelling": "Wird abgebrochen …",
  "panel.openLog": "Log öffnen",
  "panel.viewFailure": "Fehlerstelle ansehen",
  "panel.undo": "Rückgängig",
  "panel.status.emptyCollector": "0 passende Notizen in {0}",
  "panel.nextAction": "Nächste Handlung",
  "panel.nextAction.ok": "Geschriebene Dateien prüfen oder rückgängig machen, falls etwas nicht stimmt.",
  "panel.nextAction.emptyCollector": "Der Collector fand 0 passende Notizen in {0} — Ordner/Filter prüfen; das Protokoll nennt die Quelle.",
  "panel.nextAction.partial": "Einige Schritte wurden übersprungen — Details im Log.",
  "panel.idle.run": "Ausführen",
  "panel.idle.never": "Noch nie gelaufen",
  "panel.models.heading": "Modelle",
  "panel.models.settings": "Rückfall-Modell in den Einstellungen ändern",
  "panel.models.think.auto": "auto",
  "panel.models.think.on": "an",
  "panel.models.think.off": "aus",
  "panel.models.agent": "{0}: {1} · Denken {2}",
  "panel.models.endpoint": "{0}: {1} — Modell der Endpunkt-Zeile · Denken {2}",
  "panel.models.conditional": "{0}: {1}, falls der aktive Endpunkt es führt, sonst {2} (Endpunkt-Zeile) · Denken {3}",
  "panel.models.conditionalNone": "{0}: {1}, falls der aktive Endpunkt es führt, sonst kein Modell — der Lauf bräche vor dem Start ab · Denken {2}",
  "panel.models.conditionalManaged": "{0}: {1}, falls der aktive Endpunkt es führt, sonst das Modell, das der Endpoint Manager wählt · Denken {2}",
  "panel.models.none": "{0}: kein Modell gewählt — der Lauf bräche vor dem Start ab · Denken {1}",
  "panel.models.managed": "{0}: das Modell, das der Endpoint Manager beim Start wählt · Denken {1}",
  "panel.models.lastUsed": "Zuletzt benutzt: {0}: {1}",
  "panel.done.filesWritten": "{0} Datei(en) geschrieben",
  "panel.done.duration": "{0}s",
  "panel.relative.justNow": "Gerade eben",
  "panel.relative.minutesAgo": "vor {0} Min.",
  "panel.relative.hoursAgo": "vor {0} Std.",
  "panel.relative.daysAgo": "vor {0} Tg.",
  // Hub-Navigation + ehrliche Abbruch-UX (Run-Panel-UI-Überarbeitung)
  "panel.title": "Vault Crews",
  "panel.tab.crews": "Crews",
  "panel.tab.history": "Verlauf",
  "panel.idle.empty": "Noch keine Crews.",
  "panel.idle.stray": "{0} Datei(en) mit einem crew-kind:-Feld liegen direkt im Crew-Ordner. Crews werden nur aus teams/ und agents/ gelesen.",
  "panel.idle.problem": "Diese Crew hat ein Problem und wird vermutlich scheitern: {0}",
  "panel.done.back": "Zurück zur Übersicht",
  "panel.statusLine.running": "▶ {0}/{1} · {2}",
  "panel.statusLine.runningNote": "▶ {0}/{1} · {2} · Notiz {3} von {4}",
  "panel.statusLine.starting": "▶ Startet …",
  "panel.statusLine.aborting": "⏳ Abbruch angefordert …",
  "panel.abortNote.aborted": "Vor Abschluss abgebrochen.",
  "panel.abortNote.finishedFirst": "Lauf war schon fertig, bevor der Abbruch griff — nichts abgebrochen.",
  "panel.history.empty": "Noch keine Läufe.",
  "panel.history.crewsHeading": "Pro Crew",
  "panel.history.crewRow": "{0} — {1} · {2}",

  // --- Crash-Recovery-Modal (Spec §7 „Obsidian-Crash mid-run", Task 17) ----
  "recovery.title": "Unterbrochenen Lauf wiederherstellen",
  "recovery.finish": "Verwaisten Lauf abschließen (Teilstand behalten)",
  "recovery.explain":
    "Obsidian wurde während eines Laufs von „{0}“ unerwartet beendet. Der Abschluss markiert den Lauf als abgebrochen. Was er schon geschrieben hat, bleibt im Vault, und du kannst es mit „Letzten Lauf rückgängig machen“ zurücknehmen.",
  // Abschnitt „Anfrage" (Modus structured) — Wortlaut aus lingotuner/src/i18n/strings.ts, 2026-09-30
  "request.desc": "Was ein Lauf mit jedem Modellaufruf sendet: Sampling-Werte und Denkstufe, je Modellfamilie.",
  "request.personaHint": "Werte in einer Agenten-Persona (temperature, seed, max_tokens, thinking) überschreiben die Einstellungen hier für diesen Agenten.",
  "request.title": "Anfrage",
  "request.dropped": "{0} gespeicherte Anfrage-Einstellung(en) waren ungültig und wurden auf den Profilwert zurückgesetzt.",
};

export const VAULT_CREWS_STRINGS = { en: VAULT_CREWS_STRINGS_EN, de: VAULT_CREWS_STRINGS_DE };

/** Registriert EN/DE bei der vendorten i18n-Engine. Einmalig vor dem ersten t()-Aufruf
 *  (main.ts, Task 16b, ruft dies im onload auf, vor addCommand/addSettingTab). */
export function registerI18n(): void {
  defineStrings(VAULT_CREWS_STRINGS);
}
