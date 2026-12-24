// vendored from obsidian-kit@0.166.0, src/pure/koda-protected.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Was am Koda-Ordner bestimmt, wie sich Koda künftig verhält: Skills, Arbeiten und das Gedächtnis. Eine Liste für beide Seiten: koda-agent fragt an diesen Stellen nach
 *  (`writePolicy`), vault-crews lehnt das Schreiben ab (eine Crew läuft ohne Nutzer und liest oft fremden Text). Herkunft: koda-agent `core/tools/write-policy.ts`.
 *  Gelesen wird wie das strengste Dateisystem (code-kit `folder-scope`, `reading: "filesystem"`): `skills `, `Skills.` und `Skills:x` sind dort `Skills`.
 *  Ein leerer Koda-Ordner (auch `/`) ist die Vault-Wurzel: Koda liest dann `Skills/`, `Arbeiten/` und `Memory.md` dort. `null` heißt „keine Angabe“ und schützt nichts. */
import { isInFolder } from "./folder-scope";
import { normalizeVaultDir } from "./vault-path";

export const KODA_PLUGIN_ID = "koda-agent";
export const KODA_DEFAULT_FOLDER = "Koda";
export const KODA_SKILLS_SUBFOLDER = "Skills";
export const KODA_WORKS_SUBFOLDER = "Arbeiten";
export const KODA_MEMORY_FILE = "Memory.md";

/** Liegt `path` in Kodas Skills oder Arbeiten oder ist er das Gedächtnis? */
export function isKodaProtected(path: string, kodaFolder: string | null): boolean {
  if (kodaFolder === null) return false;
  const folder = normalizeVaultDir(kodaFolder.trim());
  const prefix = folder === "" ? "" : `${folder}/`;
  return [KODA_SKILLS_SUBFOLDER, KODA_WORKS_SUBFOLDER, KODA_MEMORY_FILE].some((name) => isInFolder(path, `${prefix}${name}`, { self: true, reading: "filesystem" }));
}
