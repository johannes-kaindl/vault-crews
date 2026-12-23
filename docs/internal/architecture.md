---
plugin: vault-crews
bereich: internal
summary: "Aufbau und Grenzen des Plugins, zum Nachschlagen."
---

# Architektur von vault-crews

Aufbau und Grenzen des Plugins, zum Nachschlagen. Was beim Arbeiten beißt, steht im Kern der `AGENTS.md` und in `.claude/rules/`; das Warum in `decisions.md`.

## Schichten

- Seit Welle 42 liegt der ganze Code im obsidian-kit (App `src/apps/vault-crews/`, Fachtests `tests/apps/vault-crews/`), hier vendort nach `src/vendor/kit-app/vault-crews/`. Eigen sind `src/main.ts` (montiert die App), `styles.css` als Kopie der App-Konstante (`npm run styles`), die Beispiele unter `assets/examples/` (ein Test hält sie byte-gleich zur App), GUI-Smoke, README-Aufnahme, Messrahmen und Verdrahtungstests. Verhalten ändert man im Kit.
- `src/vendor/kit-app/vault-crews/core/` ist rein: kein `obsidian`-Import, Ports werden injiziert (`src/vendor/kit-app/vault-crews/core/ports.ts`). Hier laufen die Pipeline (`orchestrator.ts`: collector → llm → actions), die Pfad-Guards (`paths.ts`), der Executor (`action-executor.ts`), die Validierung (`output-validator.ts`, `schemas.ts`), die Anfrage (`crew-request.ts`), der Lauf-Log (`run-log.ts`) und der Undo-Plan (`undo-plan.ts`).
- `src/vendor/kit-app/vault-crews/obsidian/` sind die Adapter: Vault-Port, Panel, Settings, Snapshot-Store (git-freies Undo), Wiederherstellung nach einem Absturz, Transporte. `src/vendor/kit-app/vault-crews/obsidian/app.ts` verdrahtet beides.
- `src/vendor/` sind Kopien aus code-kit (`kit/`, rein) und obsidian-kit (`kit/`, `kit-obsidian/`, `kit-app/`). Nicht von Hand ändern; Pins und Quelle in `src/vendor/kit/VENDOR.json` und `tools/kit-sync.json`.
- `src/vendor/kit-app/vault-crews/strings.ts` hält die Wörterbücher (EN und DE).
- Gate `check:pure` bewacht die Reinheit von `src/vendor`, ausgenommen `src/vendor/kit-obsidian/`, `src/vendor/kit-app/vault-crews/obsidian/` und `src/vendor/kit-app/vault-crews/index.ts`; der pure Kern der App ist damit erfasst.

## Ausgabe-Familien und Schreibwege (Schritt 1 der Crew-Fähigkeiten)

- Jede Familie (`frontmatter.set` mit `values`/`add_to`, `section.write`, `text.append`, `notes.create`, `note.file`) ist eine Variante von `OutputSpec` (`types.ts`) und eine Fabrik in `schemas.ts`; sie prüft die Modellantwort und erzeugt die Aktionsliste. `SchemaRuntime` trägt, was erst zur Laufzeit feststeht (Zeit, Pfad der Notiz bei `per_note`, Zielliste). Der Parser (`crew-parser.ts`) prüft feste Ordner früh gegen Sperrliste und `write_scope` (`checkFixedFolder` in `paths.ts`), Wertemengen löst `value-sources.ts` zur Laufzeit auf (`MetadataPort.listTags`, `recentNoteNames`, `listFolders`).
- `per_note` ruft `callModel` je Notiz (`orchestrator.ts`, `runPerNote`); das Artefakt des Schritts vereinigt Dateien und Tabellen und trägt `{ output, actions }`.
- Der Executor kennt `note.move` (Phase 1 prüft Quelle, Ziel, Zielordner; Phase 2 ruft `preMove`, dann `VaultPort.rename` über `fileManager.renameFile`). Der Snapshot hält den Zug als `movedFrom` am neuen Pfad (`SnapshotStore.captureMove`); `buildUndoPlan` liefert `moves` (neu nach alt) vor dem Zurückschreiben und führt Einträge, deren Notiz nicht mehr am neuen Pfad liegt oder deren alter Pfad belegt ist, als Konflikt in `skipped`.
- `TeamDef.review` ist in Schritt 1 immer `false`; der Parser verlangt es für Crews mit `note.create`, `note.append` oder `note.move` und lehnt `true` ab. Schritt 2 (die Vorschau, der wartende Lauf) hebt beides auf.

## Startweg, Lauf-Schlange und Plugin-API

- Jeder Lauf geht über `RunQueue` (`src/vendor/kit-app/vault-crews/core/run-queue.ts`) und trägt ein Ticket und einen Aufrufer: Seitenleiste, Befehl und Intervall rufen `startNow` (`vault-crews:panel`/`:command`/`:interval`, nie eingereiht), nur die Plugin-API ruft `submit` (FIFO, höchstens 20 wartende). `obsidian/app.ts` der App liefert der Schlange `execute`, `queueClosed` (eine zusammengefasste Notice bei `endpoint_unreachable` oder Lauf-Sperre `io`) und `changed` (Anzeige der Wartenden).
- `src/vendor/kit-app/vault-crews/core/crew-run.ts` ist die Naht zum Orchestrator: `inspectCrew` liest die eine Crew-Datei frisch (Prüfung bei der Annahme), `runJob` führt den Lauf mit `RunDeps.input` und meldet je Aufgabenbeginn den Fortschritt.
- `src/vendor/kit-app/vault-crews/core/api.ts` baut das eine API-Objekt für die Kit-Verträge `vault-crews-source` und `tool-provider`. Die Nutzer-Referenz ist `docs/API.md`.
- Übergebene Notizen liest der Collector `input.notes`; Aufrufer und Pfade stehen in `state.json` und `run.md` und laufen damit durch `persist()`.

## Historische Spezifikation (eingefroren, weiter gültig als Referenz)

Die V1-Design-Grundlagen liegen nicht mehr im Repo: Specs und Pläne liegen im Vault-Cockpit unter `_SDD/` (CORE-META-14), eingefroren, aber als Referenz für Architektur-Entscheidungen weiter gültig; neue SDD-Artefakte gehen ebenfalls dorthin. In dieser Reihenfolge lesen:

1. Spec: `_SDD/2026-07-02-vault-crews-design.md`
2. Interface-Skelett (bindende Pfade/Typen/Signaturen): `_SDD/2026-07-02-vault-crews-v1-interfaces.md`
3. Implementierungsplan (19 Tasks): `_SDD/2026-07-02-vault-crews-v1.md` + Detail-Anhänge `_SDD/tasks-09-11-executor-gitplan-runlog.md` und `_SDD/tasks-14-15-gitport-adapter.md`

## Grenzen von V1

Kurzfassung von README.md „V1 limitations" — bei Rückfragen dort das Detail:

- Kein Mid-Run-Transport-Retry/Endpoint-Re-Resolve (V2) — ein fehlgeschlagener Lauf ist immer sicher (Snapshot + Log) und dank `section.replace`-Idempotenz + Overwrite-Verweigerung billig wiederholbar.
- Crash-Recovery geht von EINEM Gerät aus; zwei gleichzeitig laufende Obsidian-Desktops auf demselben gesyncten Vault sind out of scope (Spec §10 Risiko 8).
- „Fehlerstelle ansehen" öffnet `run.md` am Dateianfang (kein Ephemeral-Scroll zum fehlgeschlagenen Task).
- Endpunkt- und Timeout-Änderungen wirken mit dem nächsten Lauf: `executeRunFor()` baut den `LlmClient` am Start jedes Laufs frisch aus den aktuellen Settings (`buildLlmClient`, `src/vendor/kit-app/vault-crews/obsidian/app.ts`); ein Plugin-Reload ist nicht nötig (gemessen am Code 2026-09-26, vorher stand hier das Gegenteil).
- Abbruch ist kooperativ (greift an Task-Grenzen + im LLM-Stream). Schnelle Läufe (1–2 s, MoE) können durch sein, bevor der Klick einen Checkpoint trifft → Lauf endet `ok` — das ist *korrekt* (Arbeit war fertig), kein verlorener Klick. Das Panel ist darüber ehrlich (Run-Panel-UI-Überarbeitung, `feat/run-panel-ui`): Statuszeile zeigt „Abbruch angefordert …", und wenn der Lauf zuerst fertig wurde, sagt die Ergebnis-Karte „Lauf war schon fertig, bevor der Abbruch griff — nichts abgebrochen". Bewusst KEIN Mechanismus, der fertig gerechnete Arbeit verwirft.
