// vendored from obsidian-kit@0.161.0, src/apps/vault-crews/obsidian/vault-port.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { appendOrCreateNote } from "../../../kit-obsidian/append-or-create-note";
import { normalizePath, TFile, TFolder, type App } from "obsidian";
import { pathsInFolder } from "../../../kit/folder-scope";
import type { MetadataPort, VaultPort } from "../core/ports";
import type { FmValue } from "../core/types";
import { ensureDir } from "../../../kit/ensure-dir";
import { createExclusive } from "../../../kit-obsidian/path-reservation";
import { nonUtf8Linkers } from "../../../kit-obsidian/non-utf8-linkers";
import { machineReadRange, machineReadText } from "../../../kit/machine-read";

/**
 * Dünner VaultPort-Adapter über app.vault / app.fileManager.
 * Jede Methode delegiert 1:1; alle Pfade laufen durch normalizePath.
 * Guards/Limits/Denylist leben NICHT hier, sondern im puren ActionExecutor.
 */
export class ObsidianVaultPort implements VaultPort {
  constructor(private readonly app: App) {}

  private file(path: string): TFile {
    const np = normalizePath(path);
    const f = this.app.vault.getAbstractFileByPath(np);
    if (!(f instanceof TFile)) throw new Error(`vault-crews: Datei nicht gefunden: ${np}`);
    return f;
  }

  async read(path: string): Promise<string> {
    return this.app.vault.read(this.file(path));
  }

  /** Legt genau den geprüften Pfad an (write_scope, Denylist und Undo-Vorabbild hängen an ihm), deshalb nicht über `createNote`, das den Namen
   *  ein zweites Mal durch `safeFileName` schickt, sondern über Kit `createExclusive`: nie überschreiben, auch nicht bei gleichzeitigem Anlegen. */
  async create(path: string, content: string): Promise<void> {
    const np = normalizePath(path);
    if ((await createExclusive(this.app, np, content)) === null) throw new Error(`vault-crews: Datei existiert bereits: ${np}`);
  }

  async modify(path: string, content: string): Promise<void> {
    await this.app.vault.modify(this.file(path), content);
  }

  async process(path: string, fn: (content: string) => string): Promise<string> {
    // `vault.process` gibt den BOM mit, `vault.read` nicht: `fn` muss denselben Text sehen wie `read`, sonst gilt die Datei als fremd geändert.
    const strip = (text: string): string => text.replace(/^\uFEFF/, "");
    const after = await this.app.vault.process(this.file(path), (raw) => {
      const content = strip(raw);
      const next = fn(content);
      return next === content ? raw : next;
    });
    return strip(after);
  }

  /** Anhängen oder anlegen über das Kit (`appendOrCreateNote`): reserviert den Pfad und legt fehlende Elternordner an. Es wirft, wo das Kit ein Ergebnis liefert. */
  async append(path: string, content: string): Promise<void> {
    const r = await appendOrCreateNote(this.app, { path, text: content });
    if (!r.ok) throw new Error(`vault-crews: Anhängen fehlgeschlagen: ${r.message}`);
  }

  async exists(path: string): Promise<boolean> {
    return this.app.vault.adapter.exists(normalizePath(path));
  }

  async mkdir(path: string): Promise<void> {
    const np = normalizePath(path);
    if (np === "") return;
    await ensureDir(this.app.vault.adapter, np); // rekursiv und idempotent (code-kit)
  }

  async patchFrontmatter(
    path: string,
    set: Record<string, FmValue>,
    remove: string[],
    add?: Record<string, (string | number)[]>,
  ): Promise<void> {
    const f = this.file(path);
    // processFrontMatter patcht nur den YAML-Block und lässt alle anderen Bytes
    // der Datei unangetastet (Spec §2.5: nie ganzes Frontmatter re-serialisieren).
    await this.app.fileManager.processFrontMatter(f, (fm: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(set)) fm[key] = value; // set: auch null-Werte
      for (const key of remove) delete fm[key];                        // remove: Key verschwindet
      // add: Vereinigung aus dem Stand, den Obsidian HIER übergibt (nicht aus einem vorher gelesenen), exakt und ohne Normalisierung.
      for (const [key, values] of Object.entries(add ?? {})) {
        const before = fm[key];
        let merged: unknown[];
        if (before === undefined || before === null) merged = [];
        else if (Array.isArray(before)) merged = [...(before as unknown[])];
        else if (typeof before === "string" || typeof before === "number") merged = [before];
        else throw new Error(`vault-crews: Feld '${key}' ist weder Liste noch Text noch Zahl, nichts hinzugefügt`);
        for (const v of values) if (!merged.includes(v)) merged.push(v);
        fm[key] = merged;
      }
    });
  }

  /** Verschiebt über `fileManager.renameFile`, damit Obsidian die Links auf die Notiz nachzieht (`vault.rename` täte es nicht). Der Zielpfad muss frei
   *  sein: Obsidian hängt sonst keine Nummer an, sondern wirft; der Adapter prüft vorher und nennt den Grund. Den Zielordner legt er nicht an. */
  async rename(from: string, to: string): Promise<void> {
    const f = this.file(from); // wirft, wenn die Quelle fehlt
    const np = normalizePath(to);
    if (await this.exists(np)) throw new Error(`vault-crews: Datei existiert bereits: ${np}`);
    await this.app.fileManager.renameFile(f, np);
  }

  /** Die Notizen mit Verweis auf `path`, deren Bytes kein UTF-8 sind (Kit `non-utf8-linkers`, über `metadataCache.resolvedLinks`). */
  async nonUtf8Linkers(path: string): Promise<string[]> {
    return nonUtf8Linkers(this.app, normalizePath(path));
  }

  /** Liest Obsidians Einstellung „Interne Links automatisch aktualisieren“ (`alwaysUpdateLinks`). Aus: `renameFile` fragt per Dialog, der Lauf wartet.
   *  `Vault#getConfig` steht NICHT in der dokumentierten Obsidian-API (in den Typen fehlt es); dieser Zugriff gehört deshalb nur hierher, in den Adapter.
   *  Obsidians Standard ist AUS (gemessen im Bundle von 1.15.1: `alwaysUpdateLinks: false`, `getConfig` fällt darauf zurück). Nur ein echtes `true` heißt „an“;
   *  fehlt die Funktion, wirft sie oder liefert sie einen Nicht-Boolean, ist die Einstellung nicht lesbar und gilt als „aus“ (die Crew wird verweigert),
   *  weil die Gegenrichtung den Dialog und den hängenden Lauf erzeugt. */
  linksFollowMoves(): boolean {
    try {
      const vault = this.app.vault as unknown as { getConfig?: (key: string) => unknown };
      if (typeof vault.getConfig !== "function") return false;
      return vault.getConfig("alwaysUpdateLinks") === true;
    } catch {
      return false;
    }
  }

  async trash(path: string): Promise<void> {
    const f = this.file(path); // wirft, wenn nicht vorhanden — Aufrufer prüft vorher via exists()
    // trashFile respektiert die Papierkorb-Einstellung des Users (System/.trash/lokal).
    await this.app.fileManager.trashFile(f);
  }

  /** Bytes über den Adapter (`writeBinary` legt an oder ersetzt). Der Mitschnitt packt am Lauf-Ende `calls.jsonl.gz` im bestehenden Lauf-Ordner. */
  async writeBinary(path: string, bytes: Uint8Array): Promise<void> {
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    await this.app.vault.adapter.writeBinary(normalizePath(path), buffer);
  }

  /** Entfernt über den Adapter, ohne Papierkorb: die eigene Zwischendatei `calls.jsonl` soll nicht im Papierkorb des Nutzers landen. */
  async remove(path: string): Promise<void> {
    const np = normalizePath(path);
    if (await this.app.vault.adapter.exists(np)) await this.app.vault.adapter.remove(np);
  }
}

/** Dünner MetadataPort-Adapter über metadataCache + vault.getMarkdownFiles/cachedRead. */
export class ObsidianMetadataPort implements MetadataPort {
  constructor(private readonly app: App) {}

  private file(path: string): TFile | null {
    const f = this.app.vault.getAbstractFileByPath(normalizePath(path));
    return f instanceof TFile ? f : null;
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
    if (!f) throw new Error(`vault-crews: Datei nicht gefunden: ${normalizePath(path)}`);
    const raw = await this.app.vault.cachedRead(f);
    const pos = this.app.metadataCache.getFileCache(f)?.frontmatterPosition;
    // Der Body wird Systemprompt: gelesen in abgelehnter Form (offene Änderungsmarken steuern nichts), aus der ganzen Notiz.
    if (!pos) return machineReadText(raw);
    // Alles nach dem End-Offset der schließenden `---`, plus den folgenden Zeilenumbruch:
    return machineReadRange(raw, pos.end.offset, raw.length).replace(/^\r?\n/, "");
  }
}
