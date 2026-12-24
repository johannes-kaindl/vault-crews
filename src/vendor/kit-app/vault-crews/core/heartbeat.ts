// vendored from obsidian-kit@0.164.3, src/apps/vault-crews/core/heartbeat.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Heartbeat: Crews mit `trigger: interval` laufen wiederkehrend ohne Menschen (Dach-AGENTS § Zuständigkeits-Zuschnitt). Lesen des Intervalls und
 *  Fälligkeit sind der Baustein `time-text` aus code-kit (`parseIntervalMinutes`, `dueByInterval`); hier steht nur die Untergrenze dieses Plugins. */

/** Untergrenze, damit ein Tippfehler (`1m`) keinen Dauerlauf gegen das Modell auslöst. */
export const MIN_INTERVAL_MINUTES = 5;
