// vendored from obsidian-kit@0.169.0, src/apps/vault-crews/core/collectors.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Deterministische Kontext-Beschaffung (Spec §3.2/§4.2): Collectors laufen im Plugin,
 *  nie im LLM. Sie normalisieren YAML-Pathologien ([null]-Listen, fehlende Keys) und
 *  slugifizieren Enum-Werte, damit das Modell nie Emoji-Vokabular sieht. */
import { t } from '../../../kit/i18n';
import { fnv1a32Hex } from '../../../kit/fnv1a';
import { summarizeList } from '../../../kit/list-summary';
import { parseFrontmatter } from '../../../kit/frontmatter';
import { machineReadText } from '../../../kit/machine-read';
import { normalizeVaultPath } from './paths';
import { isDenied } from '../../../kit/path-guard';
import { buildSlugTable, isEnumField } from './slug-mapper';
import type { MetadataPort, VaultPort } from './ports';
import type { Artifact, CollectedFile, CollectorTaskDef, SlugTableData } from './types';
import { isPlainObject } from '../../../kit/settings_schema';
import { nonEmptyUntrimmed } from '../../../kit/read-value';

const PER_FILE_CAP = 32_768;
const TOTAL_CAP = 262_144;

export interface CollectorDeps {
	vault: VaultPort; meta: MetadataPort; denylist: string[];
	/** Die übergebenen Notizen des Laufs (`input.notes`); fehlt ohne Übergabe. */
	input?: readonly string[];
}

/** FNV-1a über UTF-16-Einheiten, 8 Hexstellen (code-kit `fnv1a32Hex`, bitgleich mit der früheren eigenen Schleife: die Werte stehen in
 *  Undo-Manifesten und Lauf-Zuständen auf der Platte). */
export function fnv1a(s: string): string {
	return fnv1a32Hex(s);
}

/** Kürzt Notiz-Inhalt auf die Per-File- und Total-Caps. Geteilt von vault.read und
 *  tasknotes.query#include_content. Gibt gekürzten Text, neue Laufsumme und, falls gekürzt wurde,
 *  die gezeigte und die volle Zeichenzahl zurück (`shown` ohne Marker; 0 = wegen der Gesamtkappung nichts mehr gezeigt). */
function capContent(full: string, runningTotal: number): { content: string; total: number; cut: { shown: number; total: number } | null } {
	const marker = `\n${t('prompt.cut')}`;
	let body = full;
	let content = full;
	if (content.length > PER_FILE_CAP) {
		body = content.slice(0, PER_FILE_CAP);
		content = body + marker;
	}
	if (runningTotal + content.length > TOTAL_CAP) {
		const room = Math.max(0, TOTAL_CAP - runningTotal);
		content = content.slice(0, room) + marker;
		body = body.slice(0, room);
	}
	return {
		content, total: runningTotal + content.length,
		cut: body.length < full.length ? { shown: body.length, total: full.length } : null,
	};
}

function readPaths(def: CollectorTaskDef): string[] {
	return Array.isArray(def.params.paths) ? def.params.paths.filter((p): p is string => typeof p === 'string') : [];
}

/** Woher ein Collector liest — fuer die Meldung „0 Treffer in <Quelle>“. `input`: die übergebenen Notizen (`input.notes`). */
export function collectorSource(def: CollectorTaskDef, input: readonly string[] = []): string {
	if (def.collector === 'vault.read' || def.collector === 'input.notes') {
		const paths = def.collector === 'input.notes' ? [...input] : readPaths(def);
		if (def.collector === 'input.notes' && paths.length === 0) return def.collector;
		const { shown, rest } = summarizeList(paths, 3);
		return rest > 0 ? `${shown.join(', ')}, …` : shown.join(', ');
	}
	const folder = str(def.params.folder) ?? '';
	return folder === '' ? '/' : folder;
}

/** Ein Task, dessen SAEMTLICHE Eingaben Collectors ohne Treffer sind, hat nichts zu tun.
 *  Liefert die Quelle(n) fuer die Meldung, sonst null — schon eine nicht-leere Eingabe
 *  laesst den Task laufen wie bisher. */
export function emptyInputSource(inputIds: string[], emptyBySource: ReadonlyMap<string, string>): string | null {
	if (inputIds.length === 0) return null;
	const sources: string[] = [];
	for (const id of inputIds) {
		const source = emptyBySource.get(id);
		if (source === undefined) return null;
		sources.push(source);
	}
	return sources.join(', ');
}

export async function runCollector(def: CollectorTaskDef, deps: CollectorDeps): Promise<Artifact> {
	switch (def.collector) {
		case 'vault.list': return vaultList(def, deps);
		case 'vault.read': return vaultRead(def, deps);
		case 'tasknotes.query': return tasknotesQuery(def, deps);
		case 'input.notes': return inputNotes(def, deps);
	}
}

function artifact(
	taskId: string, files: CollectedFile[], slugTables: Record<string, SlugTableData> = {},
	truncated: Record<string, { shown: number; total: number }> = {},
): Artifact {
	return {
		taskId, json: { files }, files, slugTables,
		...(Object.keys(truncated).length > 0 ? { truncated } : {}),
	};
}

async function vaultList(def: CollectorTaskDef, deps: CollectorDeps): Promise<Artifact> {
	const folder = str(def.params.folder) ?? '';
	const limit = num(def.params.limit) ?? 100;
	const paths = (await deps.meta.listMarkdownFiles(folder))
		.map(normalizeVaultPath)
		.filter((p) => !isDenied(p, deps.denylist))
		.slice(0, limit);
	const files: CollectedFile[] = [];
	for (const path of paths) {
		files.push({ path, contentHash: fnv1a(await deps.vault.read(path)), frontmatter: null, content: null });
	}
	return artifact(def.id, files);
}

function vaultRead(def: CollectorTaskDef, deps: CollectorDeps): Promise<Artifact> {
	return readNotes(def.id, readPaths(def), deps, (path) => deps.meta.getFrontmatter(path));
}

/** Die übergebenen Notizen eines Laufs: Pfade, Sperrliste und Kappung wie `vault.read`, aber nur Markdown. Das Frontmatter kommt aus dem
 *  gelesenen Inhalt (Kit `frontmatter`), nicht aus dem Metadaten-Cache: die Notiz ist im Hauptfall Sekundenbruchteile alt, und ein leerer
 *  Cache zeigte dem Modell kein Frontmatter. Das Kit liest flache Felder und Listen; Zahlen und Wahrheitswerte kommen als Text. */
function inputNotes(def: CollectorTaskDef, deps: CollectorDeps): Promise<Artifact> {
	const markdown = (deps.input ?? []).filter((p) => p.toLowerCase().endsWith('.md'));
	return readNotes(def.id, markdown, deps, (_path, full) => {
		const parsed = parseFrontmatter(full);
		return Promise.resolve(parsed.order.length === 0 ? null : parsed.data);
	});
}

async function readNotes(
	taskId: string, wanted: readonly string[], deps: CollectorDeps,
	frontmatterOf: (path: string, full: string) => Promise<Record<string, unknown> | null>,
): Promise<Artifact> {
	const files: CollectedFile[] = [];
	const truncated: Record<string, { shown: number; total: number }> = {};
	let total = 0;
	for (const raw of wanted) {
		const path = normalizeVaultPath(raw);
		if (isDenied(path, deps.denylist) || !(await deps.vault.exists(path))) continue;
		const full = await deps.vault.read(path);
		// Zum Modell geht die abgelehnte Form (offene Änderungsmarken steuern nichts); der Vergleichsstand `contentHash` bleibt roh.
		const capped = capContent(machineReadText(full), total);
		total = capped.total;
		if (capped.cut !== null) truncated[path] = capped.cut;
		files.push({
			path,
			contentHash: fnv1a(full),
			frontmatter: await frontmatterOf(path, full),
			content: capped.content,
		});
		// Nach erreichter Gesamtkappung bleiben die übrigen Notizen als Dateien ohne Inhalt (`shown: 0`) im Artefakt, statt still zu fehlen.
	}
	return artifact(taskId, files, {}, truncated);
}

async function tasknotesQuery(def: CollectorTaskDef, deps: CollectorDeps): Promise<Artifact> {
	const folder = str(def.params.folder) ?? '';
	const where = isPlainObject(def.params.where) ? def.params.where : {};
	const whereMissing = Array.isArray(def.params.where_missing)
		? def.params.where_missing.filter((k): k is string => typeof k === 'string') : [];
	const sortKey = str(def.params.sort);
	const limit = num(def.params.limit) ?? 100;
	const fields = Array.isArray(def.params.fields)
		? def.params.fields.filter((f): f is string => typeof f === 'string') : null;

	const paths = (await deps.meta.listMarkdownFiles(folder))
		.map(normalizeVaultPath)
		.filter((p) => !isDenied(p, deps.denylist));

	// 1. Alle Frontmatter laden + normalisieren (Basis für SlugTables UND Filter).
	const entries: { path: string; fm: Record<string, unknown>; raw: string }[] = [];
	for (const path of paths) {
		const fm = normalizeFm(await deps.meta.getFrontmatter(path));
		entries.push({ path, fm, raw: await deps.vault.read(path) });
	}

	// 2. SlugTables je String-wertigem Key über die Ist-Werte des Ordners (Spec §2.5.2).
	const slugTables: Record<string, SlugTableData> = {};
	const keys = new Set<string>([...Object.keys(where), ...(fields ?? entries.flatMap((e) => Object.keys(e.fm)))]);
	for (const key of keys) {
		const values = entries
			.flatMap((e) => (Array.isArray(e.fm[key]) ? (e.fm[key] as unknown[]) : [e.fm[key]]))
			.filter((v): v is string => typeof v === 'string' && v !== '');
		if (isEnumField(values)) slugTables[key] = buildSlugTable(values);
	}

	// 3. Filtern auf Slug-Ebene.
	const matches = entries.filter((e) => {
		for (const [key, wanted] of Object.entries(where)) {
			const allowed = Array.isArray(wanted) ? wanted.filter((w): w is string => typeof w === 'string') : [];
			const values = (Array.isArray(e.fm[key]) ? (e.fm[key] as unknown[]) : [e.fm[key]])
				.filter((v): v is string => typeof v === 'string')
				.map((v) => slugTables[key]?.toSlug[v] ?? v);
			if (!values.some((v) => allowed.includes(v))) return false;
		}
		for (const key of whereMissing) {
			const v = e.fm[key];
			if (!(v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0))) return false;
		}
		return true;
	});

	// 4. Sortieren (deterministisch, Pfad als Tiebreaker) + Limit.
	matches.sort((a, b) => {
		if (sortKey) {
			const av = sortValue(a.fm[sortKey]);
			const bv = sortValue(b.fm[sortKey]);
			if (av !== bv) return av < bv ? -1 : 1;
		}
		return a.path < b.path ? -1 : 1;
	});
	const limited = matches.slice(0, limit);

	// 5. Projektion + Slug-Normalisierung; optional Inhalt (include_content).
	const includeContent = def.params.include_content === true;
	const files: CollectedFile[] = [];
	const truncated: Record<string, { shown: number; total: number }> = {};
	let contentTotal = 0;
	for (const e of limited) {
		const projected: Record<string, unknown> = {};
		for (const key of fields ?? Object.keys(e.fm)) {
			if (!(key in e.fm)) { projected[key] = null; continue; }
			projected[key] = slugify(e.fm[key], slugTables[key]);
		}
		let content: string | null = null;
		if (includeContent) {
			const capped = capContent(machineReadText(e.raw), contentTotal);
			content = capped.content;
			contentTotal = capped.total;
			if (capped.cut !== null) truncated[e.path] = capped.cut;
		}
		files.push({ path: e.path, contentHash: fnv1a(e.raw), frontmatter: projected, content });
	}
	return artifact(def.id, files, slugTables, truncated);
}

function normalizeFm(fm: Record<string, unknown> | null): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(fm ?? {})) {
		out[k] = Array.isArray(v) ? v.filter((x) => x !== null && x !== undefined && x !== '') : v ?? null;
	}
	return out;
}

function slugify(v: unknown, table: SlugTableData | undefined): unknown {
	if (typeof v === 'string') return table?.toSlug[v] ?? v;
	if (Array.isArray(v)) return (v as unknown[]).map((x: unknown) => (typeof x === 'string' ? table?.toSlug[x] ?? x : x));
	return v;
}

function sortValue(v: unknown): string {
	if (typeof v === 'string') return v;
	if (typeof v === 'number') return String(v);
	return '';
}

const str = (v: unknown): string | null => nonEmptyUntrimmed(v) ?? null;
function num(v: unknown): number | null { return typeof v === 'number' ? v : null; }
