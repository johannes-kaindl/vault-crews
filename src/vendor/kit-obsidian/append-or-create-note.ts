// vendored from obsidian-kit@0.161.0, src/obsidian/append-or-create-note.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Text an eine Notiz anhängen oder die Notiz damit anlegen (Welle 47, E37), ohne still zu überschreiben. Vorlage: lingotuner `obsidian/logbook-io.ts` (`appendLogEntry`); zweiter Träger vault-crews
// `obsidian/vault-port.ts` `append` (prüfte und legte ohne Reservierung an, ohne Elternordner). koda-agent ist kein Träger: `create` und `append` sind dort getrennte Modi.
// Anlass der Reservierung: Obsidians `vault.create` wirft bei zwei gleichzeitigen Aufrufen mit demselben Pfad nicht, der zweite überschreibt den ersten (`path-reservation`).
// - **Der Pfad gilt, wie er kommt** (nur `normalizePath`): er bestimmt, WELCHE Notiz wächst, also wird nichts bereinigt und nichts nummeriert. Namen aus Eingaben säubert der Aufrufer (`safeFileName`).
// - **`header` steht nur in einer neu angelegten Notiz** (Frontmatter, Überschrift); Trennzeilen zwischen Einträgen trägt `text`.
// - Liegt am Pfad etwas, das der Vault nicht als Datei kennt (Ordner, Punkt-Ordner, andere Groß-/Kleinschreibung), wird nichts geschrieben: `code: "exists"`.
// - **Wirft nie.** Benannte Grenze wie bei `createNote`: ein Schreiber, der `vault.create` selbst ruft, sieht die Reservierung nicht.
import { normalizePath, type App, type TFile } from "obsidian";
import { ensureDir } from "../kit/ensure-dir";
import { errorMessage } from "../kit/error-message";
import { vaultDirname } from "../kit/vault-path";
import { pathReserved, reservePath } from "./path-reservation";

export interface AppendOrCreateNoteOptions {
  /** Vault-relativer Pfad samt Endung. */
  path: string;
  text: string;
  /** Nur beim Anlegen vor `text`. */
  header?: string;
}

export type AppendOrCreateNoteResult =
  | { ok: true; file: TFile; path: string; created: boolean }
  | { ok: false; code: "exists" | "invalid-path" | "error"; path: string; message: string };

export async function appendOrCreateNote(app: App, o: AppendOrCreateNoteOptions): Promise<AppendOrCreateNoteResult> {
  let path = o.path;
  try {
    // Am Rohwert geprüft, auch `\` als Trenner: `normalizePath` löst `.` und `..` nicht auf.
    const dotted = o.path.trim().split(/[\\/]/).some((part) => part === "." || part === "..");
    path = normalizePath(o.path.trim());
    if (dotted || path === "" || path === "/") return { ok: false, code: "invalid-path", path: o.path, message: `invalid path: ${o.path}` };
    for (;;) {
      const existing = app.vault.getFileByPath(path);
      if (existing !== null) {
        await app.vault.append(existing, o.text);
        return { ok: true, file: existing, path, created: false };
      }
      // Zwischen Nachsehen und Reservieren liegt kein `await`.
      const release = reservePath(app, path);
      if (release === null) {
        await pathReserved(app, path);
        continue;
      }
      try {
        if (await app.vault.adapter.exists(path)) {
          if (app.vault.getFileByPath(path) !== null) continue; // inzwischen entstanden und gelistet: anhängen
          return { ok: false, code: "exists", path, message: `${path} already exists` };
        }
        await ensureDir(app.vault.adapter, vaultDirname(path));
        const file = await app.vault.create(path, (o.header ?? "") + o.text);
        return { ok: true, file, path, created: true };
      } finally {
        release();
      }
    }
  } catch (error) {
    return { ok: false, code: "error", path, message: errorMessage(error) };
  }
}
