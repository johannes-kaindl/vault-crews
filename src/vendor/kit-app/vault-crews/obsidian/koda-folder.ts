// vendored from obsidian-kit@0.172.0, src/apps/vault-crews/obsidian/koda-folder.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Der Ordner von koda-agent, frisch je Aufruf: aus den Einstellungen des geladenen Plugins, sonst aus seiner `data.json` (ein abgeschaltetes Koda behält seine Skills), ohne diese Datei der Standard.
 *  Gelesen wird nur das eine Feld `kodaFolder`; koda-agent bietet dafür keine API. */
import type { App } from "obsidian";
import { t } from "../../../kit/i18n";
import { errorMessage } from "../../../kit/error-message";
import { normalizeVaultDir } from "../../../kit/vault-path";
import { KODA_DEFAULT_FOLDER, KODA_PLUGIN_ID } from "../../../kit/koda-protected";
import { AGENT_LIBRARY_DEFAULT_FOLDER } from "../../../kit/agent-library";
import { isRecord } from "../../../kit/is-record";
import { pluginWaits } from "../../../kit-obsidian/plugin-api";

const folderIn = (data: unknown, key: "kodaFolder" | "libraryFolder"): string | null => {
  if (!isRecord(data)) return null;
  const value = data[key];
  if (typeof value !== "string") return null;
  // Gesetzt, aber leer (oder `/`) bleibt `""`: Koda arbeitet dann in der Vault-Wurzel.
  return normalizeVaultDir(value.trim());
};

export async function kodaFolderOf(app: App): Promise<string> {
  return kodaSettingFolder(app, "kodaFolder", KODA_DEFAULT_FOLDER);
}

/** Der gemeinsame Ordner für Rollen, Skills und Gedächtnis, so wie Koda ihn eingestellt hat, sonst der Standard. */
export async function libraryFolderOf(app: App): Promise<string> {
  return kodaSettingFolder(app, "libraryFolder", AGENT_LIBRARY_DEFAULT_FOLDER);
}

async function kodaSettingFolder(app: App, key: "kodaFolder" | "libraryFolder", fallback: string): Promise<string> {
  const registry = (app as unknown as { plugins?: { plugins?: Record<string, { settings?: unknown } | undefined> } }).plugins?.plugins;
  // Wartet Koda auf eine lesbare data.json, stehen an seinem `settings` Vorgaben: dann entscheidet die Datei, und solange sie unlesbar ist, wirft das Lesen unten.
  const loaded = registry !== undefined && !pluginWaits(app, KODA_PLUGIN_ID) && Object.prototype.hasOwnProperty.call(registry, KODA_PLUGIN_ID) ? folderIn(registry[KODA_PLUGIN_ID]?.settings, key) : null;
  if (loaded !== null) return loaded;
  const path = `${app.vault.configDir}/plugins/${KODA_PLUGIN_ID}/data.json`;
  // Den Standard gibt es nur, wenn die Datei fehlt: eine vorhandene, unlesbare kann einen anderen Ordner nennen. Dann wirft die Funktion,
  // und der Schreibschritt wird abgelehnt.
  let text: string;
  try {
    text = await app.vault.adapter.read(path);
  } catch (e) {
    if (await app.vault.adapter.exists(path)) throw new Error(t("run.kodaUnreadable", path, errorMessage(e)));
    return fallback;
  }
  try {
    const data = JSON.parse(text) as unknown;
    // Lesbares JSON, das keine Einstellungen sind: Koda startet damit auch nicht (`external-settings`).
    if (data !== null && !isRecord(data)) throw new Error("not an object");
    return folderIn(data, key) ?? fallback;
  } catch (e) {
    throw new Error(t("run.kodaUnreadable", path, errorMessage(e)));
  }
}
