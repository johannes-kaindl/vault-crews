// vendored from obsidian-kit@0.172.0, src/apps/vault-crews/css.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Vault Crews — das CSS des Plugins (Welle 42): die eigenen Regeln zwischen den Kit-Konstanten der Bausteine, die Lauf-Panel, Modale und Einstellungs-Tab zeichnen. Das Kit injiziert kein CSS: das Plugin kopiert
// `VAULT_CREWS_CSS` mit Kopf in seine `styles.css` (`npm run styles`); der Verdrahtungstest des Plugins vergleicht beide. Die Reihenfolge entspricht der bisherigen `styles.css` (Kaskade). Nur Theme-Variablen (UI-STANDARD §3).
import { MODAL_TITLE_CSS } from "../../kit-obsidian/confirm";
import { COLLAPSIBLE_CSS } from "../../kit-obsidian/collapsible";
import { COPY_BUTTON_CSS } from "../../kit-obsidian/copy-button";
import { ENDPOINT_LIST_CSS } from "../../kit-obsidian/endpoint-list";
import { HUB_CSS } from "../../kit-obsidian/hub";
import { LINE_LIST_CSS } from "../../kit-obsidian/line-list-setting";
import { REDLINE_CSS } from "../../kit-obsidian/redline";
import { REVIEW_LIST_CSS } from "../../kit-obsidian/review-list";
import { REQUEST_SECTION_CSS } from "../../kit-obsidian/request-section";
import { SETTING_BODY_HOST_CSS } from "../../kit-obsidian/setting-body-host";
import { SETTING_STATUS_CSS } from "../../kit-obsidian/setting-status";
import { SETTINGS_OVERVIEW_CSS } from "../../kit-obsidian/settings-overview";
import { SNAPSHOT_BROWSER_CSS } from "../../kit-obsidian/snapshot-browser";
import { STATUS_INDICATOR_CSS } from "../../kit-obsidian/status-indicator";
import { STREAM_AREA_CSS } from "../../kit-obsidian/stream-area";
import { VERSION_LIST_CSS } from "../../kit-obsidian/version-list";
import { DROPDOWN_MEASURE_CSS } from "../../kit-obsidian/dropdown-measure";
import { SEGMENTED_CONTROL_CSS } from "../../kit-obsidian/segmented-control";

const OWN_0 = `/* Vault Crews — Run-Panel (UI-STANDARD §3).
   Ein Präfix (vault-crews-), nur Obsidian-Theme-Variablen, kein !important,
   keine hardcodierten Farben/Fonts. Layout: flex + gap statt Margin-Stacking. */

.vault-crews-panel {
  padding: var(--size-4-3);
  background: var(--background-primary);
}

.vault-crews-title {
  margin: 0 0 var(--size-4-2) 0;
}

/* ── Tab-Leiste (obsidian-kit Hub, Präfix okit-hub-) ───────────────────────────
 * Übernommen aus HUB_CSS in src/vendor/kit-obsidian/hub.ts (wortgleich, der Test
 * tests/vendor/kit-css.test.ts misst die Kopie). Beim Re-Vendoring mitziehen. */
`;

const OWN_1 = `

/* Panel-Rahmen: Titel oben, Hub füllt den Rest, die Statuszeile mit dem einzigen
   Abbrechen-Knopf bleibt unten und für alle Tabs gemeinsam (liegt außerhalb des Hub-Roots). */
.vault-crews-panel {
  display: flex;
  flex-direction: column;
}
.vault-crews-panel > .vault-crews-hub {
  flex: 1 1 auto;
  min-height: 0;
  height: auto;
}
.vault-crews-panel > .vault-crews-statusline-host {
  flex: 0 0 auto;
}
.vault-crews-panel .okit-hub-content {
  padding-top: var(--size-4-3);
}

/* ── Content-Container ─────────────────────────────────────────────────────── */

.vault-crews-content {
  display: flex;
  flex-direction: column;
  gap: var(--size-4-2);
}

.vault-crews-empty {
  color: var(--text-muted);
  font-size: var(--font-ui-small);
  padding: var(--size-4-2) 0;
}

/* ── Crew-Liste (idle) ─────────────────────────────────────────────────────── */

.vault-crews-team-list {
  display: flex;
  flex-direction: column;
  gap: var(--size-4-2);
}

.vault-crews-team-row {
  display: flex;
  flex-direction: column;
  gap: var(--size-4-1);
  padding: var(--size-4-2);
  background: var(--background-secondary);
  border: 1px solid var(--background-modifier-border);
  border-radius: var(--radius-m);
}

.vault-crews-team-name {
  font-weight: var(--font-semibold);
  color: var(--text-normal);
}
.vault-crews-team-desc {
  color: var(--text-muted);
  font-size: var(--font-ui-small);
}
.vault-crews-team-status {
  color: var(--text-faint);
  font-size: var(--font-ui-smaller);
}
.vault-crews-run {
  align-self: flex-start;
}

/* Modelle je Crew (nur lesend): ein Aufklapper mit einer Zeile je Agent und ein Link in die Einstellungen. */
.vault-crews-team-models {
  color: var(--text-muted);
  font-size: var(--font-ui-smaller);
}
.vault-crews-team-models-summary {
  cursor: pointer;
  color: var(--text-muted);
}
.vault-crews-team-models-summary:hover { color: var(--text-normal); }
.vault-crews-team-models-summary:focus-visible {
  outline: 2px solid var(--interactive-accent);
  outline-offset: 2px;
  border-radius: var(--radius-s);
}
.vault-crews-team-models-list {
  margin: var(--size-4-1) 0;
  padding-inline-start: var(--size-4-4);
  overflow-wrap: anywhere;
}
.vault-crews-team-models-last { color: var(--text-normal); }
.vault-crews-team-models-settings { display: inline-block; }

/* ── Laufende Task-Liste (running) ─────────────────────────────────────────── */

.vault-crews-task-list {
  display: flex;
  flex-direction: column;
  gap: var(--size-4-1);
}
/* Status-Indikator (UI-STANDARD §8, obsidian-kit \`status-indicator\`, STATUS_INDICATOR_CSS wortgleich aus 0.76.0 kopiert; das Kit injiziert kein CSS).
   Die Zeile einer Aufgabe ist selbst \`okit-status\`; \`vault-crews-task-row\` ist nur ihr Haken im Panel. */
`;

const OWN_2 = `
/* Kopier-Knopf (obsidian-kit \`createCopyButton\`, COPY_BUTTON_CSS wortgleich aus src/vendor/kit-obsidian/copy-button.ts, seit obsidian-kit 0.89.0 eigene Konstante;
   der Test tests/vendor/kit-css.test.ts misst die Kopie). */
`;

const OWN_3 = `
/* Streaming-Antwortbereich (UI-STANDARD §8, obsidian-kit \`buildStreamArea\`).
   Übernommen aus STREAM_AREA_CSS in src/vendor/kit-obsidian/stream-area.ts — das Kit
   injiziert kein CSS, Consumer kopieren es (Vertrag, kein Import). Beim Re-Vendoring
   (tools/sync-kit.sh) prüfen, ob sich STREAM_AREA_CSS geändert hat, und hier nachziehen. */
`;

const OWN_4 = `

/* Eigene Ergänzung (kein Teil von STREAM_AREA_CSS): der alte Live-Bereich begrenzte
   sich auf 40vh, damit die Task-Liste + Statuszeile bei langen Antworten sichtbar
   bleiben. Der Body ist hier weiterhin ein eigener Scroll-Container (kein scrollEl-Host). */
.vault-crews-stream .okit-stream-body {
  max-height: 40vh;
}

/* ── Ergebnis-Karte (done + Verlauf-jüngster-Lauf) ─────────────────────────── */

.vault-crews-summary {
  display: flex;
  flex-direction: column;
  gap: var(--size-4-1);
  padding: var(--size-4-3);
  background: var(--background-secondary);
  border: 1px solid var(--background-modifier-border);
  border-radius: var(--radius-m);
}
.vault-crews-summary-heading {
  margin: 0;
}
.vault-crews-summary-team {
  color: var(--text-muted);
  font-size: var(--font-ui-small);
}
.vault-crews-summary-files,
.vault-crews-summary-commit,
.vault-crews-summary-duration {
  color: var(--text-muted);
  font-size: var(--font-ui-smaller);
}
.vault-crews-summary-abort {
  color: var(--text-faint);
  font-size: var(--font-ui-smaller);
  font-style: italic;
}
.vault-crews-files {
  display: flex;
  flex-direction: column;
  gap: var(--size-4-1);
}
.vault-crews-team-buttons { display: flex; flex-wrap: wrap; gap: var(--size-4-2); }
.vault-crews-team-problem-text { color: var(--text-warning); font-size: var(--font-ui-smaller); }
.vault-crews-file { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--size-4-1) var(--size-4-2); }
.vault-crews-file-note { color: var(--text-muted); font-size: var(--font-ui-smaller); }
.vault-crews-file-change { flex-basis: 100%; font-size: var(--font-ui-smaller); white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
.vault-crews-summary-actions {
  display: flex;
  gap: var(--size-4-2);
  margin-top: var(--size-4-1);
}
.vault-crews-next-action {
  display: flex;
  gap: var(--size-4-1);
  margin-top: var(--size-4-1);
  font-size: var(--font-ui-smaller);
}
.vault-crews-next-action-label {
  color: var(--text-faint);
}
.vault-crews-next-action-text {
  color: var(--text-muted);
}
.vault-crews-back {
  align-self: flex-start;
  margin-top: var(--size-4-2);
}

/* ── Verlauf: Per-Crew-Liste ───────────────────────────────────────────────── */

.vault-crews-section {
  border-top: 1px solid var(--background-modifier-border);
  margin-top: var(--size-4-3);
  padding-top: var(--size-4-3);
}
.vault-crews-section-heading {
  color: var(--text-muted);
  font-size: var(--font-ui-smaller);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  margin-bottom: var(--size-4-2);
}
.vault-crews-history-list {
  display: flex;
  flex-direction: column;
  gap: var(--size-4-1);
}
.vault-crews-history-row {
  padding: var(--size-4-1) var(--size-4-2);
  border-radius: var(--radius-s);
  color: var(--text-normal);
  font-size: var(--font-ui-small);
  cursor: pointer;
}
.vault-crews-history-row:hover {
  background: var(--background-modifier-hover);
}
.vault-crews-history-row:focus-visible { outline: 2px solid var(--interactive-accent); outline-offset: -2px; }

/* ── Statuszeile (persistent während eines Laufs, trägt den EINZIGEN Abbrechen) */

.vault-crews-statusline {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--size-4-2);
  margin-top: var(--size-4-3);
  padding: var(--size-4-2);
  background: var(--background-secondary);
  border-top: 1px solid var(--background-modifier-border);
  border-radius: var(--radius-s);
}
.vault-crews-statusline-text {
  color: var(--text-muted);
  font-size: var(--font-ui-small);
}
/* Wartende Übergaben der Plugin-API: über der Statuszeile, auch ohne sichtbaren Lauf. */
.vault-crews-queue {
  margin-top: var(--size-4-2);
}

/* Endpoint-Zeilen-Editor (Settings → Connection): Per-Zeile-Status + Eingabe-Warnung.
   A11y: Status über Form (Icon) UND Farbe UND aria-label, nicht nur Farbe. */
/* ── Endpunkt-Zeilen-Editor (obsidian-kit, Präfix okit-) ──────────────────────
 * Übernommen aus ENDPOINT_LIST_CSS in src/vendor/kit-obsidian/endpoint-list.ts.
 * Beim Re-Vendoring mitziehen — das Modul bringt sein CSS als exportierte
 * Konstante mit, kann es aber nicht selbst in die styles.css schreiben. */
`;

const OWN_5 = `

/* Hinweis auf Crew-Dateien, die flach im crewRoot liegen und deshalb nicht geladen werden.
   Kein CTA — der eine CTA des leeren Zustands bleibt "Beispiel-Crews installieren"
   (UI-STANDARD §8 Empty-State: optional GENAU ein mod-cta). */
.vault-crews-stray {
  color: var(--text-muted);
  font-size: var(--font-ui-smaller);
  background: var(--background-secondary);
  border-left: 3px solid var(--text-warning);
  border-radius: var(--radius-s);
  padding: var(--size-4-2) var(--size-4-3);
  margin-bottom: var(--size-4-3);
}

/* Warndreieck vor dem Crew-Namen: die Definition parst nicht vollstaendig. Die Zeile bleibt
   startbar (der Preflight zeigt den echten Fehler) — das Icon nimmt nur den Umweg
   "starten, scheitern, Log oeffnen" ab. Form + Farbe + aria-label, nie Farbe allein. */
.vault-crews-team-problem {
  display: inline-flex;
  align-items: center;
  margin-right: var(--size-4-1);
  vertical-align: middle;
}
.vault-crews-team-problem svg { width: 14px; height: 14px; }
.vault-crews-team-problem.is-warning { color: var(--text-warning); }

/* Klick-Weg zum Protokoll in der Lauf-Notice */
.vault-crews-notice-link {
  color: var(--text-accent);
  cursor: pointer;
  text-decoration: underline;
}
.vault-crews-notice-link:focus-visible { outline: 2px solid var(--interactive-accent); outline-offset: -2px; }

/* obsidian-kit collapsible — COLLAPSIBLE_CSS, verbatim (section "Request"). The kit injects no CSS itself; the consumer pastes it. */
`;

const OWN_6 = `

/* obsidian-kit buildRequestSection — REQUEST_SECTION_CSS, verbatim (.okit-request-*). */
`;

const OWN_7 = `

/* Kit: setting-body-host (obsidian-kit 0.126.0, SETTING_BODY_HOST_CSS) */
`;

const OWN_8 = `
`;

const OWN_9 = `

/* Kit: Einstellungs-Übersicht (SETTINGS_OVERVIEW_CSS, obsidian-kit 0.133.0) */
`;

const OWN_10 = `

/* Kit: Zeilenliste der Sperrliste (LINE_LIST_CSS) */
`;

const OWN_11 = `

/* Kit: Statuszeile unter einer Einstellungszeile (SETTING_STATUS_CSS) */
`;

const OWN_WAITING = `
/* Wartende Läufe: Abschnitt über dem Crew-Inhalt. */
.vault-crews-waiting:not(:empty) { display: flex; flex-direction: column; gap: var(--size-4-2); margin-bottom: var(--size-4-3); }
.vault-crews-waiting-run { border: var(--border-width) solid var(--background-modifier-border); border-radius: var(--radius-m); padding: var(--size-4-2); }
.vault-crews-waiting-heading { cursor: pointer; }
.vault-crews-waiting-hint, .vault-crews-waiting-reason { color: var(--text-muted); font-size: var(--font-ui-small); }
`;

export const VAULT_CREWS_OWN_CSS = [DROPDOWN_MEASURE_CSS, OWN_0, OWN_1, OWN_2, OWN_3, OWN_4, OWN_5, OWN_6, OWN_7, OWN_8, OWN_9, OWN_10, OWN_11, OWN_WAITING].join("");

export const VAULT_CREWS_CSS = [DROPDOWN_MEASURE_CSS, MODAL_TITLE_CSS, OWN_0, HUB_CSS, OWN_1, STATUS_INDICATOR_CSS.trim(), OWN_2, COPY_BUTTON_CSS.trim(), OWN_3, STREAM_AREA_CSS.trim(), OWN_4, ENDPOINT_LIST_CSS.trim(), OWN_5, COLLAPSIBLE_CSS, OWN_6, REQUEST_SECTION_CSS.trim(), OWN_7, SETTING_BODY_HOST_CSS.trim(), OWN_8, VERSION_LIST_CSS, REDLINE_CSS, SNAPSHOT_BROWSER_CSS, OWN_9, SETTINGS_OVERVIEW_CSS.trim(), OWN_10, LINE_LIST_CSS.trim(), OWN_11, SETTING_STATUS_CSS.trim(), REVIEW_LIST_CSS, SEGMENTED_CONTROL_CSS, OWN_WAITING].join("");
