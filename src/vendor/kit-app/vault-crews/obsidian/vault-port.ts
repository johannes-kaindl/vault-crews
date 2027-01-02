// vendored from obsidian-kit@0.178.1, src/apps/vault-crews/obsidian/vault-port.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { t } from "../../../kit/i18n";
import { appendOrCreateNote } from "../../../kit-obsidian/append-or-create-note";
import { editFrontmatter } from "../../../kit-obsidian/edit-frontmatter";
import { editNote, NoteNotSavedError } from "../../../kit-obsidian/edit-note";
import { NoteFieldRevertError } from "../../../kit/note-edit";
import { flushNote } from "../../../kit-obsidian/note-flush";
import { editedNoteText, newNoteText } from "../../../kit-obsidian/foreign-note";
import { unquietValue } from "../../../kit/quiet-marks";
import { sameNoteText } from "../../../kit/note-edit";
import { obsidianWritePorts } from "../../../kit-obsidian/write-ports";
import { isRecord } from "../../../kit/is-record";
import { noteName } from "../../../kit/rel-path";
import { getFrontMatterInfo, normalizePath, parseYaml, TFile, TFolder, type App } from "obsidian";
import { pathsInFolder } from "../../../kit/folder-scope";
import { StaleNoteError, WriteUnsavedError, type MetadataPort, type VaultPort } from "../core/ports";
import type { FmValue } from "../core/types";
import { linksFollowMoves } from "../../../kit-obsidian/link-update-setting";
import { vaultAdapterPort, type VaultAdapterPort } from "../../../kit-obsidian/vault-adapter-port";
import { createExclusive } from "../../../kit-obsidian/path-reservation";
import { nonUtf8Linkers } from "../../../kit-obsidian/non-utf8-linkers";
import { notesRewrittenByMove } from "../../../kit-obsidian/notes-rewritten-by-move";
import { machineReadRange, machineReadText } from "../../../kit/machine-read";

/** Die Eigenschaften im Text, wie `editFrontmatter` sie liest; `null` ohne Kopf und bei einem, der sich nicht als Eigenschaften lesen lässt. */
function fieldsOfText(text: string): Record<string, unknown> | null {
  const info = getFrontMatterInfo(text);
  if (!info.exists) return null;
  try {
    const fields: unknown = parseYaml(info.frontmatter);
    return isRecord(fields) ? fields : null;
  } catch {
    return null; // kaputtes YAML: auch der Cache führt dann keine Eigenschaften
  }
}

/**
 * Dünner VaultPort-Adapter über app.vault / app.fileManager.
 * Jede Methode delegiert 1:1; alle Pfade laufen durch normalizePath.
 * Guards/Limits/Denylist leben NICHT hier, sondern im puren ActionExecutor.
 */
export class ObsidianVaultPort implements VaultPort {
  constructor(private readonly app: App) {}

  private get files(): VaultAdapterPort {
    return vaultAdapterPort(this.app.vault.adapter);
  }

  private file(path: string): TFile {
    const np = normalizePath(path);
    const f = this.app.vault.getFileByPath(np);
    if (f === null) throw new Error(`vault-crews: ${t('port.notFound', np)}`);
    return f;
  }

  /** Eine offene Notiz wird vorher gesichert: Der Lauf sieht, was die Person sieht, und das Vorabbild für das Rückgängig enthält es. Kommt sie nicht zur Ruhe, wirft es mit ihrem Namen. */
  async read(path: string): Promise<string> {
    const f = this.file(path);
    if (f.extension === "md") await flushNote(this.app, f.path);
    return this.app.vault.read(f);
  }

  /** Legt genau den geprüften Pfad an (write_scope, Denylist und Undo-Vorabbild hängen an ihm), deshalb nicht über `createNote`, das den Namen
   *  ein zweites Mal durch `safeFileName` schickt, sondern über Kit `createExclusive`: nie überschreiben, auch nicht bei gleichzeitigem Anlegen. */
  async create(path: string, content: string): Promise<string> {
    const np = normalizePath(path), text = newNoteText(np, content, "foreign");
    if ((await createExclusive(this.app, np, text)) === null) throw new Error(`vault-crews: ${t('port.exists', np)}`);
    return text;
  }

  async modify(path: string, content: string): Promise<void> {
    const f = this.file(path), text = newNoteText(f.path, content, "foreign");
    // Eine Notiz wie bei `process` über `editNote`: Ist sie offen, legte Obsidians nächstes Sichern sonst den alten Text wieder darüber.
    if (f.extension === "md") await editNote(this.app, f, () => text);
    else await this.app.vault.modify(f, text);
  }

  /** Führt ein Schreiben aus. Scheitert nur das Sichern, trägt der offene Editor die Änderung schon, und bei `NoteFieldRevertError` ist sie geschrieben: Dann wirft es `WriteUnsavedError` statt des Fehlers von
   *  `editNote`, damit der Lauf die Notiz als berührt führt. */
  private async orUnsaved<T>(path: string, act: () => Promise<T>, text: () => string | null): Promise<T> {
    const inEditor = (): string | null => obsidianWritePorts(this.app).editorFor(path)?.getValue() ?? null;
    const before = inEditor();
    try {
      return await act();
    } catch (e) {
      if (e instanceof NoteNotSavedError && e.cause instanceof NoteFieldRevertError) throw new WriteUnsavedError(e.message, text());
      const now = inEditor();
      if (!(e instanceof NoteNotSavedError) || now === null || now === before) throw e;
      throw new WriteUnsavedError(t('port.unsaved', noteName(path)), text());
    }
  }

  /** Eine Notiz geht über `editNote`: im offenen Editor, sonst an der Datei, und Rückkehr heißt, die Änderung steht auf der Platte. Alles andere (Sperre, Zustand) hat keinen Editor. */
  async process(path: string, fn: (content: string) => string): Promise<string> {
    const f = this.file(path);
    if (f.extension === "md") {
      let left: string | null = null;
      const { after } = await this.orUnsaved(f.path, () => editNote(this.app, f, (text) => (left = editedNoteText(f.path, text, fn(text), "foreign"))), () => left);
      // Der Editor führt `\n`, die Datei vielleicht `\r\n`: Zurück kommt die Fassung der Datei, denn an ihr misst der Lauf später, ob jemand anderes geschrieben hat. Geschrieben ist hier schon.
      try {
        const disk = await this.app.vault.read(f);
        return sameNoteText(disk, after) ? disk : after;
      } catch {
        return after;
      }
    }
    // `vault.process` gibt den BOM mit, `vault.read` nicht: `fn` muss denselben Text sehen wie `read`, sonst gilt die Datei als fremd geändert.
    const strip = (text: string): string => text.replace(/^\uFEFF/, "");
    const after = await this.app.vault.process(f, (raw) => {
      const content = strip(raw);
      const next = fn(content);
      return next === content ? raw : next;
    });
    return strip(after);
  }

  /** Anhängen oder anlegen über das Kit (`appendOrCreateNote`): reserviert den Pfad und legt fehlende Elternordner an. Es wirft, wo das Kit ein Ergebnis liefert. */
  async append(path: string, content: string): Promise<void> {
    const r = await appendOrCreateNote(this.app, { path, text: content });
    if (!r.ok) throw new Error(`vault-crews: ${t('port.appendFailed', r.message)}`);
  }

  async exists(path: string): Promise<boolean> {
    return this.files.exists(path);
  }

  async mkdir(path: string): Promise<void> {
    await this.files.mkdir(path); // rekursiv und idempotent (Kit `vaultAdapterPort`), die Wurzel ist ein No-op
  }

  async patchFrontmatter(
    path: string,
    set: Record<string, FmValue>,
    remove: string[],
    add?: Record<string, (string | number)[]>,
    expected?: Readonly<Record<string, unknown>>,
  ): Promise<{ before: string; after: string }> {
    // Kit `editFrontmatter`: ändert wie Obsidian nur den YAML-Block (Spec §2.5: nie ganzes Frontmatter re-serialisieren), aber über den offenen Editor, sonst legte dessen Sichern den alten Kopf darüber.
    const f = this.file(path);
    return this.orUnsaved(f.path, () => editFrontmatter(this.app, f, (fm) => {
      // Im Schreibzug selbst: `fm` ist der Stand, auf dem geschrieben wird. Ein Wurf hier schreibt nichts.
      if (expected !== undefined) for (const key of [...Object.keys(set), ...remove]) if (JSON.stringify(fm[key]) !== JSON.stringify(expected[key]) && JSON.stringify(fm[key]) !== JSON.stringify(remove.includes(key) ? undefined : set[key])) throw new StaleNoteError(f.path);
      for (const [key, value] of Object.entries(set)) fm[key] = value; // set: auch null-Werte
      for (const key of remove) delete fm[key];                        // remove: Key verschwindet
      // add: Vereinigung aus dem Stand, den der Schreibzug HIER übergibt (nicht aus einem vorher gelesenen), exakt und ohne Normalisierung.
      for (const [key, values] of Object.entries(add ?? {})) {
        const before = fm[key];
        let merged: unknown[];
        if (before === undefined || before === null) merged = [];
        else if (Array.isArray(before)) merged = [...(before as unknown[])];
        else if (typeof before === "string" || typeof before === "number") merged = [before];
        else throw new Error(`vault-crews: ${t('port.notAList', key)}`);
        for (const v of values) if (!merged.some((m) => m === v || unquietValue(m) === v)) merged.push(v);
        fm[key] = merged;
      }
    }, [...Object.keys(set), ...Object.keys(add ?? {})]), () => null);
  }

  fieldsIn(text: string): Record<string, unknown> {
    return fieldsOfText(text) ?? {};
  }

  /** Verschiebt über `fileManager.renameFile`, damit Obsidian die Links auf die Notiz nachzieht (`vault.rename` täte es nicht). Der Zielpfad muss frei
   *  sein: Obsidian hängt sonst keine Nummer an, sondern wirft; der Adapter prüft vorher und nennt den Grund. Den Zielordner legt er nicht an. */
  async rename(from: string, to: string): Promise<void> {
    const f = this.file(from); // wirft, wenn die Quelle fehlt
    const np = normalizePath(to);
    if (await this.exists(np)) throw new Error(`vault-crews: ${t('port.exists', np)}`);
    await this.app.fileManager.renameFile(f, np);
  }

  /** Die Notizen mit Verweis auf `path`, deren Bytes kein UTF-8 sind (Kit `non-utf8-linkers`, über `metadataCache.resolvedLinks`). */
  async nonUtf8Linkers(path: string, to?: string): Promise<string[]> {
    return nonUtf8Linkers(this.app, normalizePath(path), to === undefined ? undefined : normalizePath(to));
  }

  notesRewrittenByMove(from: string, to: string, among: (path: string) => boolean): string[] {
    return notesRewrittenByMove(this.app, normalizePath(from), normalizePath(to), among);
  }

  /** Aus: `renameFile` fragt per Dialog und der Lauf wartet; die Crew wird dann verweigert (Kit `link-update-setting`, nicht lesbar heißt „aus“). */
  linksFollowMoves(): boolean {
    return linksFollowMoves(this.app);
  }

  async trash(path: string): Promise<void> {
    const f = this.file(path); // wirft, wenn nicht vorhanden — Aufrufer prüft vorher via exists()
    // trashFile respektiert die Papierkorb-Einstellung des Users (System/.trash/lokal).
    await this.app.fileManager.trashFile(f);
  }

  /** Bytes über den Adapter (`writeBinary` legt an oder ersetzt). Der Mitschnitt packt am Lauf-Ende `calls.jsonl.gz` im bestehenden Lauf-Ordner. */
  async writeBinary(path: string, bytes: Uint8Array): Promise<void> {
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    await this.files.writeBinary(path, buffer);
  }

  /** Entfernt über den Adapter, ohne Papierkorb: die eigene Zwischendatei `calls.jsonl` soll nicht im Papierkorb des Nutzers landen. */
  async remove(path: string): Promise<void> {
    if (await this.files.exists(path)) await this.files.remove(path);
  }
}

/** Dünner MetadataPort-Adapter über metadataCache + vault.getMarkdownFiles/cachedRead. */
export class ObsidianMetadataPort implements MetadataPort {
  constructor(private readonly app: App) {}

  private file(path: string): TFile | null {
    return this.app.vault.getFileByPath(normalizePath(path));
  }

  async listMarkdownFiles(folder: string): Promise<string[]> {
    // Kit `folder-scope`: ganze Segmente (Foo vs Foo-Archiv), Unicode-NFC, UTF-16-Sortierung (Determinismus-Zusage §6.3).
    // Ein leerer Ordner (und `/`) heißt hier die Vault-Wurzel: `root: true`, weil ein Crew-Collector ohne `folder` alles sammelt.
    return pathsInFolder(this.app.vault.getMarkdownFiles().map((f) => f.path), folder.trim(), { root: true });
  }

  async getFrontmatter(path: string): Promise<Record<string, unknown> | null> {
    const f = this.file(path);
    if (!f) return null;
    const cache = this.app.metadataCache.getFileCache(f);
    // Rohes Cache-Objekt durchreichen — Normalisierung/Kopie macht der Collector (core).
    return cache?.frontmatter ?? null;
  }

  frontmatterIn(text: string): Record<string, unknown> | null {
    return fieldsOfText(text);
  }

  /** Tags aus `cache.tags` (im Text) und `cache.frontmatter.tags` (Liste oder Text mit Komma/Leerraum), ohne `#`, je Notiz einmal.
   *  Bewusst ohne `getAllTags` (Modulfunktion, im Test-Mock nicht vorhanden) und ohne Änderung der Schreibweise. */
  async listTags(): Promise<{ tag: string; count: number }[]> {
    const counts = new Map<string, number>();
    for (const f of this.app.vault.getMarkdownFiles()) {
      const cache = this.app.metadataCache.getFileCache(f);
      const own = new Set<string>();
      const inline = cache?.tags ?? [];
      // Ein Tag, den nur ein offener Vorschlag einfügt, erweitert die Wertemenge nicht (sie geht ans Modell und begrenzt, was geschrieben werden darf).
      const raw0 = inline.length > 0 ? await this.app.vault.cachedRead(f) : "";
      const open = raw0.includes("{++") || raw0.includes("{~~");
      for (const t of inline) {
        const at = t.position;
        if (open && at !== undefined && machineReadRange(raw0, at.start.offset, at.end.offset) !== raw0.slice(at.start.offset, at.end.offset)) continue;
        own.add(t.tag.replace(/^#/, ""));
      }
      const fmTags: unknown = cache?.frontmatter?.tags;
      const raw: unknown[] = Array.isArray(fmTags) ? fmTags : typeof fmTags === "string" ? fmTags.split(/[,\s]+/) : [];
      for (const t of raw) if (typeof t === "string" && t.replace(/^#/, "") !== "") own.add(t.replace(/^#/, ""));
      own.delete("");
      for (const t of own) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return [...counts].map(([tag, count]) => ({ tag, count }));
  }

  async recentNoteNames(folder: string, limit: number): Promise<string[]> {
    const files = this.app.vault.getMarkdownFiles();
    const inFolder = new Set(pathsInFolder(files.map((f) => f.path), folder.trim(), { root: true }));
    return files
      .filter((f) => inFolder.has(f.path))
      .sort((a, b) => b.stat.mtime - a.stat.mtime || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
      .slice(0, Math.max(0, limit))
      .map((f) => f.basename);
  }

  async listFolders(parent: string): Promise<string[]> {
    const folder = this.app.vault.getFolderByPath(normalizePath(parent.trim()));
    if (folder === null) return [];
    return folder.children.filter((c): c is TFolder => c instanceof TFolder).map((c) => c.path).sort();
  }

  async getBody(path: string): Promise<string> {
    const f = this.file(path);
    if (!f) throw new Error(`vault-crews: ${t('port.notFound', normalizePath(path))}`);
    const raw = await this.app.vault.cachedRead(f);
    const pos = this.app.metadataCache.getFileCache(f)?.frontmatterPosition;
    // Der Body wird Systemprompt: gelesen in abgelehnter Form (offene Änderungsmarken steuern nichts), aus der ganzen Notiz.
    if (!pos) return machineReadText(raw);
    // Alles nach dem End-Offset der schließenden `---`, plus den folgenden Zeilenumbruch:
    return machineReadRange(raw, pos.end.offset, raw.length).replace(/^\r?\n/, "");
  }
}
