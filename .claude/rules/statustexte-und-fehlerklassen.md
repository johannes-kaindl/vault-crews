---
paths:
  - "src/vendor/kit-app/vault-crews/obsidian/settings.ts"
  - "src/vendor/kit-app/vault-crews/core/types.ts"
  - "src/vendor/kit-app/vault-crews/core/run-log.ts"
  - "src/vendor/kit-app/vault-crews/strings.ts"
  - "src/vendor/kit-app/vault-crews/obsidian/app.ts"
  - "src/vendor/kit-app/vault-crews/core/panel-view-model.ts"
  - "src/vendor/kit-obsidian/endpoint-status-text.ts"
---

Der Code liegt seit Welle 42 im obsidian-kit (App `src/apps/vault-crews/`, Fachtests `tests/apps/vault-crews/`). Die Pfade hier zeigen auf die vendorte Kopie; geändert wird im Kit.

# Statusklassen und Fehlerklassen — Nähte zwischen Kit, Core und `t()`

Gotchas zu den Sätzen, die aus Kit-Aufzählungen und Core-Typen über `t()` in die Oberfläche gelangen.

- **Seit obsidian-kit 0.56.0 (Welle 18, 2026-10-12) kommen die Sätze zu den Statusklassen und Eingabe-Hinweisen aus dem Kit:** `endpointStatusText`/`endpointWarningText` (`src/vendor/kit-obsidian/endpoint-status-text.ts`, über `LLM_CONNECTION_STRINGS_EN/DE.endpointList` in `src/vendor/kit-app/vault-crews/obsidian/settings.ts`), EN und DE. Die eigene Zuordnung (`endpoint-labels.ts`, die Wörterbuchzeilen `settings.endpoint.*`) und der Wächter `tests/apps/vault-crews/i18n-status-keys.test.ts` (obsidian-kit) sind weg. **Der Wächter ist jetzt der Kit-Test `tests/endpoint-status-text.test.ts` in obsidian-kit** (je Marke und Sprache vorhanden und verschieden von „unknown“, mit Mutationsprobe). Die Begründung bleibt: ein Schlüssel, der still ausfällt, sieht in der Oberfläche wie ein plausibler String aus. Wer eine Kit-Aufzählung an `t()` anschließt, zieht einen Wächter mit (**CORE-TEST-04**); das lebende Muster ist `tests/apps/vault-crews/i18n-error-kinds.test.ts` (obsidian-kit) in diesem Repo (`Record<…, true>` plus Abgleich gegen die Quelle) und der Kit-Test `tests/endpoint-status-text.test.ts`.

- **Dieselbe Naht existiert ein zweites Mal — bei den Fehlerklassen (seit 2026-08-18).** `ErrorKind` ist ein Core-Typ, die Sätze dazu führt die Obsidian-Schicht über `t("notice.errorKind." + kind)` (`main.ts`, `panel-view-model.ts`). Ein neuer Kind ohne Satz fällt genauso still auf den rohen Schlüssel zurück. Wächter: `tests/apps/vault-crews/i18n-error-kinds.test.ts` (obsidian-kit) — `Record<ErrorKind, true>` (Typ-Ebene) plus ein Abgleich gegen `ERROR_KINDS` aus `run-log.ts`, weil run.md und Oberfläche sonst auseinanderlaufen können, ohne dass irgendwo etwas bricht. Beide Stufen sind per Gegenprobe belegt (TS2741 bzw. „EN fehlt: notice.errorKind.…"). **Wer einen `ErrorKind` hinzufügt, fasst drei Stellen an: `types.ts`, `run-log.ts` und beide Sprachblöcke in `strings.ts`** — der Wächter erzwingt genau das.
