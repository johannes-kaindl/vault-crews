// vendored from obsidian-kit@0.166.0, src/obsidian/link-update-setting.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Herkunft: obsidian-kit selbst (Welle 47). Dritter Verbraucher derselben Frage: `apps/vault-crews/obsidian/vault-port` (`linksFollowMoves`), `apps/filename-sanitizer`
// (`obsidian/engine`, `obsidian/settings-tab`), neu `apps/pseudonymizer` (Lauf über Ordner und Vault).
//
// Ist Obsidians Einstellung „Interne Links automatisch aktualisieren“ (`alwaysUpdateLinks`) aus, fragt `fileManager.renameFile` je Datei per Dialog: ein Lauf hängt, und nach
// „Do not update“ bleiben die alten Namen in den Linkzielen stehen. Wer viele Dateien umbenennt, liest die Einstellung vorher und schreibt sonst nichts. Kein Aufrufer stellt sie um.
//
// `Vault#getConfig` steht NICHT in der dokumentierten Obsidian-API (in den Typen fehlt es). Obsidians Standard ist AUS (gemessen im Bundle von 1.15.1).

import type { App } from "obsidian";

/** `true` nur, wenn Obsidian Links beim Umbenennen ohne Nachfrage nachzieht. Nicht lesbar (Methode fehlt, Wurf, kein echtes `true`) heißt „aus“. */
export function linksFollowMoves(app: App): boolean {
  try {
    const vault = app.vault as unknown as { getConfig?: (key: string) => unknown };
    return typeof vault.getConfig === "function" && vault.getConfig("alwaysUpdateLinks") === true;
  } catch {
    return false;
  }
}
