/** Messrahmen: VaultPort und MetadataPort im Speicher, für Crew-Läufe in Node ohne Obsidian.
 *
 *  Nachgebaut nach `src/vendor/kit-app/vault-crews/obsidian/vault-port.ts` (gleiche Semantik, wo sie für den Lauf zählt): `listMarkdownFiles` und `recentNoteNames` rekursiv über
 *  Kit `pathsInFolder`, `create` verlangt einen vorhandenen Elternordner und einen freien Pfad, `rename` verlangt einen vorhandenen Zielordner, `patchFrontmatter`
 *  setzt, entfernt und vereinigt wie `processFrontMatter`. Frontmatter liest das Paket `yaml` (Obsidians metadataCache liest volles YAML, auch die
 *  verschachtelten Team-Definitionen); geschrieben wird mit `yaml.stringify`, das ist nicht Byte für Byte Obsidians Ausgabe.
 *
 *  Abweichungen, die der Messrahmen in Kauf nimmt: Tags im Notiztext (`#tag`) zählt `listTags` nicht (die Fixtures tragen Tags nur im Frontmatter);
 *  `linksFollowMoves()` ist immer an (die Mess-Crew „ablegen“ verschiebt), Links zieht `rename` nicht nach; Papierkorb heißt Löschen;
 *  `nonUtf8Linkers` ist immer leer (der Speicher hält nur Text, nichts davon ist ungültiges UTF-8), `notesRewrittenByMove` ebenso (`rename` schreibt keine Notiz um). */
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { locateFrontmatter } from '../../src/vendor/kit/frontmatter';
import { pathsInFolder } from '../../src/vendor/kit/folder-scope';
import { quietNote } from '../../src/vendor/kit/quiet-note';
import { StaleNoteError, type MetadataPort, type VaultPort } from '../../src/vendor/kit-app/vault-crews/core/ports';
import type { FmValue } from '../../src/vendor/kit-app/vault-crews/core/types';

function parentOf(path: string): string {
	const i = path.lastIndexOf('/');
	return i < 0 ? '' : path.slice(0, i);
}

/** Wie Kit `foreign-note` im Adapter: In einer Notiz bleibt fremder Text Text. */
function noteText(path: string, content: string): string {
	return /\.md$/i.test(path) ? quietNote(content, '', parseYaml) : content;
}

export class SpeicherVault implements VaultPort, MetadataPort {
	readonly files = new Map<string, string>();
	readonly binaries = new Map<string, Uint8Array>();
	readonly folders = new Set<string>();
	/** Schreibzähler je Pfad, ersetzt `stat.mtime` (für `recentNoteNames`). */
	private readonly mtime = new Map<string, number>();
	private tick = 0;

	/** Legt eine Datei samt Elternordnern an, ohne die Prüfungen von `create` (Aufbau aus dem Fixture). */
	seed(path: string, content: string): void {
		this.addFolder(parentOf(path));
		this.files.set(path, content);
		this.touch(path);
	}

	addFolder(path: string): void {
		const parts = path.split('/').filter((p) => p !== '');
		for (let i = 1; i <= parts.length; i++) this.folders.add(parts.slice(0, i).join('/'));
	}

	private touch(path: string): void { this.mtime.set(path, ++this.tick); }

	private need(path: string): string {
		const c = this.files.get(path);
		if (c === undefined) throw new Error(`vault-crews: Datei nicht gefunden: ${path}`);
		return c;
	}

	private requireParent(path: string): void {
		const dir = parentOf(path);
		if (dir !== '' && !this.folders.has(dir)) throw new Error(`ENOENT: Ordner existiert nicht: ${dir}`);
	}

	// ── VaultPort ────────────────────────────────────────────────────────────────
	async read(path: string): Promise<string> { return this.need(path); }

	async create(path: string, content: string): Promise<string> {
		if (await this.exists(path)) throw new Error(`vault-crews: Datei existiert bereits: ${path}`);
		this.requireParent(path);
		const text = noteText(path, content);
		this.files.set(path, text);
		this.touch(path);
		return text;
	}

	async modify(path: string, content: string): Promise<void> {
		this.need(path);
		this.files.set(path, noteText(path, content));
		this.touch(path);
	}

	async process(path: string, fn: (content: string) => string): Promise<string> {
		const before = this.need(path);
		const after = fn(before);
		if (after !== before) {
			this.files.set(path, after);
			this.touch(path);
		}
		return after;
	}

	async append(path: string, content: string): Promise<void> {
		if (this.files.has(path)) this.files.set(path, (this.files.get(path) ?? '') + content);
		else { this.requireParent(path); this.files.set(path, content); }
		this.touch(path);
	}

	async exists(path: string): Promise<boolean> {
		return this.files.has(path) || this.binaries.has(path) || this.folders.has(path);
	}

	async mkdir(path: string): Promise<void> { this.addFolder(path); }

	async patchFrontmatter(path: string, set: Record<string, FmValue>, remove: string[], add?: Record<string, (string | number)[]>, expected?: Readonly<Record<string, unknown>>): Promise<{ before: string; after: string }> {
		const raw = this.need(path);
		const span = locateFrontmatter(raw);
		const fm = this.fieldsIn(raw);
		// Wie im Adapter: Trägt ein Feld inzwischen etwas anderes (und nicht schon das Ziel), wird nichts geschrieben.
		if (expected !== undefined) for (const key of [...Object.keys(set), ...remove]) if (JSON.stringify(fm[key]) !== JSON.stringify(expected[key]) && JSON.stringify(fm[key]) !== JSON.stringify(remove.includes(key) ? undefined : set[key])) throw new StaleNoteError(path);
		for (const [key, value] of Object.entries(set)) fm[key] = value;
		for (const key of remove) delete fm[key];
		for (const [key, values] of Object.entries(add ?? {})) {
			const before = fm[key];
			let merged: unknown[];
			if (before === undefined || before === null) merged = [];
			else if (Array.isArray(before)) merged = [...(before as unknown[])];
			else if (typeof before === 'string' || typeof before === 'number') merged = [before];
			else throw new Error(`vault-crews: Feld '${key}' ist weder Liste noch Text noch Zahl, nichts hinzugefügt`);
			for (const v of values) if (!merged.includes(v)) merged.push(v);
			fm[key] = merged;
		}
		const body = span === null ? raw : raw.slice(span.bodyFrom);
		const after = `---\n${stringifyYaml(fm).replace(/\n$/, '')}\n---\n${body}`;
		this.files.set(path, after);
		this.touch(path);
		return { before: raw, after };
	}

	fieldsIn(text: string): Record<string, unknown> {
		const span = locateFrontmatter(text);
		const parsed: unknown = span === null || span.empty ? {} : parseYaml(span.raw);
		return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? { ...(parsed as Record<string, unknown>) } : {};
	}

	async rename(from: string, to: string): Promise<void> {
		const content = this.need(from);
		if (await this.exists(to)) throw new Error(`vault-crews: Ziel belegt: ${to}`);
		this.requireParent(to);
		this.files.delete(from);
		this.files.set(to, content);
		this.mtime.delete(from);
		this.touch(to);
	}

	linksFollowMoves(): boolean { return true; }

	async nonUtf8Linkers(): Promise<string[]> { return []; }

	notesRewrittenByMove(): string[] { return []; }

	async trash(path: string): Promise<void> {
		this.need(path);
		this.files.delete(path);
		this.mtime.delete(path);
	}

	async writeBinary(path: string, bytes: Uint8Array): Promise<void> {
		this.requireParent(path);
		this.binaries.set(path, bytes);
	}

	async remove(path: string): Promise<void> {
		this.files.delete(path);
		this.binaries.delete(path);
		this.mtime.delete(path);
	}

	// ── MetadataPort ─────────────────────────────────────────────────────────────
	private markdownPaths(): string[] { return [...this.files.keys()].filter((p) => p.endsWith('.md')); }

	async listMarkdownFiles(folder: string): Promise<string[]> {
		return pathsInFolder(this.markdownPaths(), folder.trim(), { root: true });
	}

	async getFrontmatter(path: string): Promise<Record<string, unknown> | null> {
		const raw = this.files.get(path);
		return raw === undefined ? null : this.frontmatterIn(raw);
	}

	frontmatterIn(raw: string): Record<string, unknown> | null {
		const span = locateFrontmatter(raw);
		if (span === null || span.empty) return null;
		let parsed: unknown;
		try { parsed = parseYaml(span.raw); } catch { return null; }
		return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
	}

	async getBody(path: string): Promise<string> {
		const raw = this.need(path);
		const span = locateFrontmatter(raw);
		return span === null ? raw : raw.slice(span.bodyFrom);
	}

	async listTags(): Promise<{ tag: string; count: number }[]> {
		const counts = new Map<string, number>();
		for (const p of this.markdownPaths()) {
			const fm = await this.getFrontmatter(p);
			const tags: unknown = fm?.tags;
			const raw: unknown[] = Array.isArray(tags) ? tags : typeof tags === 'string' ? tags.split(/[,\s]+/) : [];
			const own = new Set<string>();
			for (const t of raw) if (typeof t === 'string' && t.replace(/^#/, '') !== '') own.add(t.replace(/^#/, ''));
			for (const t of own) counts.set(t, (counts.get(t) ?? 0) + 1);
		}
		return [...counts].map(([tag, count]) => ({ tag, count }));
	}

	async recentNoteNames(folder: string, limit: number): Promise<string[]> {
		const inFolder = pathsInFolder(this.markdownPaths(), folder.trim(), { root: true });
		return inFolder
			.sort((a, b) => (this.mtime.get(b) ?? 0) - (this.mtime.get(a) ?? 0) || (a < b ? -1 : a > b ? 1 : 0))
			.slice(0, Math.max(0, limit))
			.map((p) => (p.split('/').pop() ?? p).replace(/\.md$/, ''));
	}

	async listFolders(parent: string): Promise<string[]> {
		const p = parent.trim().replace(/\/+$/, '');
		return [...this.folders].filter((f) => parentOf(f) === p && f !== p).sort();
	}
}
