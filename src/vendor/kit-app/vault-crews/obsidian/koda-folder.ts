// vendored from obsidian-kit@0.164.3, src/apps/vault-crews/obsidian/koda-folder.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Der Ordner von koda-agent, frisch je Aufruf: aus den Einstellungen des geladenen Plugins, sonst aus seiner `data.json` (ein abgeschaltetes Koda behält seine Skills), ohne diese Datei der Standard.
 *  Gelesen wird nur das eine Feld `kodaFolder`; koda-agent bietet dafür keine API. */
import type { App } from "obsidian";
import { t } from "../../../kit/i18n";
import { errorMessage } from "../../../kit/error-message";
import { normalizeVaultDir } from "../../../kit/vault-path";
import { KODA_DEFAULT_FOLDER, KODA_PLUGIN_ID } from "../../../kit/koda-protected";
import { isRecord } from "../../../kit/is-record";

const folderIn = (data: unknown): string | null => {
  if (!isRecord(data) || typeof data.kodaFolder !== "string") return null;
  // Gesetzt, aber leer (oder `/`) bleibt `""`: Koda arbeitet dann in der Vault-Wurzel.
  return normalizeVaultDir(data.kodaFolder.trim());
};

export async function kodaFolderOf(app: App): Promise<string> {
  const registry = (app as unknown as { plugins?: { plugins?: Record<string, { settings?: unknown } | undefined> } }).plugins?.plugins;
  const loaded = registry !== undefined && Object.prototype.hasOwnProperty.call(registry, KODA_PLUGIN_ID) ? folderIn(registry[KODA_PLUGIN_ID]?.settings) : null;
  if (loaded !== null) return loaded;
  const path = `${app.vault.configDir}/plugins/${KODA_PLUGIN_ID}/data.json`;
  // Den Standard gibt es nur, wenn die Datei fehlt: eine vorhandene, unlesbare kann einen anderen Ordner nennen. Dann wirft die Funktion,
  // und der Schreibschritt wird abgelehnt.
  let text: string;
  try {
    text = await app.vault.adapter.read(path);
  } catch (e) {
    if (await app.vault.adapter.exists(path)) throw new Error(t("run.kodaUnreadable", path, errorMessage(e)));
    return KODA_DEFAULT_FOLDER;
  }
  try {
    return folderIn(JSON.parse(text) as unknown) ?? KODA_DEFAULT_FOLDER;
  } catch (e) {
    throw new Error(t("run.kodaUnreadable", path, errorMessage(e)));
  }
}
