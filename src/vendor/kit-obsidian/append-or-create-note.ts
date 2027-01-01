// vendored from obsidian-kit@0.178.0, src/obsidian/append-or-create-note.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Text an eine Notiz anhängen oder die Notiz damit anlegen (Welle 47, E37), ohne still zu überschreiben. Vorlage: lingotuner `obsidian/logbook-io.ts` (`appendLogEntry`); zweiter Träger vault-crews
// `obsidian/vault-port.ts` `append` (prüfte und legte ohne Reservierung an, ohne Elternordner). koda-agent ist kein Träger: `create` und `append` sind dort getrennte Modi.
// Anlass der Reservierung: Obsidians `vault.create` wirft bei zwei gleichzeitigen Aufrufen mit demselben Pfad nicht, der zweite überschreibt den ersten (`path-reservation`).
// - **Der Pfad gilt, wie er kommt** (nur `normalizePath`): er bestimmt, WELCHE Notiz wächst, also wird nichts bereinigt und nichts nummeriert. Namen aus Eingaben säubert der Aufrufer (`safeFileName`).
// - **`header` steht nur in einer neu angelegten Notiz** (Frontmatter, Überschrift); Trennzeilen zwischen Einträgen trägt `text`.
// - Liegt am Pfad etwas, das der Vault nicht als Datei kennt (Ordner, Punkt-Ordner, andere Groß-/Kleinschreibung), wird nichts geschrieben: `code: "exists"`.
// - **Offene Notiz:** Dort hängt `editNote` an, sonst legt Obsidian beim nächsten Sichern den alten Text darüber (Welle 50). `ok: true` heißt, der Text steht auf der Platte. Alles andere geht über
//   `vault.append`: Es liest nicht, ein langes Protokoll wird nicht je Eintrag neu geschrieben, und Bytes, die kein UTF-8 sind, bleiben stehen.
// - **Wirft nie.** Benannte Grenze wie bei `createNote`: ein Schreiber, der `vault.create` selbst ruft, sieht die Reservierung nicht.
import { MarkdownView, normalizePath, type App, type TFile } from "obsidian";
import { ensureDir } from "../kit/ensure-dir";
import { errorMessage } from "../kit/error-message";
import { vaultDirname } from "../kit/vault-path";
import { editNote } from "./edit-note";
import { editedNoteText, newNoteText, type NoteOrigin } from "./foreign-note";
import { pathReserved, reservePath } from "./path-reservation";

export interface AppendOrCreateNoteOptions {
  /** Vault-relativer Pfad samt Endung. */
  path: string;
  text: string;
  /** Nur beim Anlegen vor `text`. */
  header?: string;
  /** Woher `header` und `text` stammen (`foreign-note`): `"own"` lässt sie, wie sie sind, `"foreign"` macht `<%` und Abfragen zu Text, die Vorgabe nur `<%`. */
  origin?: NoteOrigin;
}

export type AppendOrCreateNoteResult =
  | { ok: true; file: TFile; path: string; created: boolean }
  | { ok: false; code: "exists" | "invalid-path" | "error"; path: string; message: string };

/** Angehängt wird ohne zu lesen, solange der Text mit dem Ende der Notiz zusammen nichts Neues ergeben kann: Er öffnet, schließt und zeichnet nichts, das hier zählt. Sonst wird die Notiz gelesen. */
const READS = /[%`~&=]/;

const isOpen = (app: App, path: string): boolean => app.workspace.getLeavesOfType("markdown").some(({ view }) => view instanceof MarkdownView && view.file?.path === path);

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
        if (isOpen(app, path) || (o.origin !== "own" && /\.md$/i.test(path) && READS.test(o.text))) await editNote(app, existing, (text) => editedNoteText(path, text, text + o.text, o.origin));
        else await app.vault.append(existing, o.text);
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
        const file = await app.vault.create(path, newNoteText(path, (o.header ?? "") + o.text, o.origin));
        return { ok: true, file, path, created: true };
      } finally {
        release();
      }
    }
  } catch (error) {
    return { ok: false, code: "error", path, message: errorMessage(error) };
  }
}
