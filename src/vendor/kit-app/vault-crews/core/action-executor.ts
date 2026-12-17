// vendored from obsidian-kit@0.159.2, src/apps/vault-crews/core/action-executor.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Zweiphasiger Aktions-Executor (Spec §4.3/§4.4) — die unumgehbare Stufe 2 des
 *  constrain-then-verify: Phase 1 validiert ALLE Aktionen (Pfad-Guards, Typ-Checks,
 *  Slug-Rück-Mapping, Stale-Hash, Schreiblimit), erst danach entscheidet die
 *  Konsistenz-Schwelle, und erst Phase 2 schreibt. Quelle: Plan-Detail-Anhang Tasks 9-11. */
import type {
	Action, ActionOutcome, ActionsTaskDef, CollectedFile, FmValue, RunLimits, SlugTableData, TeamDef,
} from './types';
import type { VaultPort } from './ports';
import { normalizeVaultPath } from './paths';
import { globMatch } from '../../../kit/glob-match';
import { isDenied } from '../../../kit/path-guard';
import { fnv1a } from './collectors';
import { foldCase } from '../../../kit/fold-case';
import { errorMessage } from '../../../kit/error-message';
import { machineReadLines } from '../../../kit/machine-read';
import { parseCritic } from '../../../kit/critic-markup';
import { frontmatterEnd } from '../../../kit/critic-review';

export interface ExecutorContext {
	team: TeamDef;
	task: ActionsTaskDef;
	limits: RunLimits;
	/** Pfade der Notizen, die dieser Lauf bisher geschrieben hat. `max_writes` zählt Notizen, nicht Aktionen: eine Aktion verbraucht
	 *  nur dann einen Schreibvorgang, wenn ihr Pfad weder hier noch in diesem Durchgang schon vorkommt. */
	writtenPaths: ReadonlySet<string>;
	sources: CollectedFile[];
	/** Slug-Tabellen der Input-Artefakte (key = Frontmatter-Key); für byte-genaues Rück-Mapping. */
	slugTables: Record<string, SlugTableData>;
	/** Denylist mit injiziertem configDir (buildDenylist) — überstimmt jede Whitelist. */
	denylist: string[];
	/** Copy-on-Write-Hook (Design-Spec §6): vor jedem ANGEWANDTEN Write mit dem
	 *  aufgelösten Pfad aufgerufen — der Orchestrator snapshottet hier den Pre-Image.
	 *  Ein Throw wird wie ein Write-Fehler behandelt (Aktion failed). Optional:
	 *  Tests/Läufe ohne Undo lassen ihn weg. */
	preWrite?: (path: string) => Promise<void>;
	/** Wie `preWrite`, aber für `note.move`: vor dem Verschieben mit altem und neuem Pfad aufgerufen (`preWrite` läuft für eine Verschiebung nicht).
	 *  Ein Throw heißt: die Aktion ist `failed`, die Notiz bleibt liegen. Optional: Tests/Läufe ohne Undo lassen ihn weg. */
	preMove?: (from: string, to: string) => Promise<void>;
	/** Direkt nach einem gelungenen Schreiben: `text` ist genau das, was die Aktion geschrieben hat; `null`, wenn Obsidian den Inhalt bildet (`frontmatter.patch`) und er von der Platte zu
	 *  lesen ist. Darf nicht werfen (die Aktion ist angewandt). */
	postWrite?: (path: string, text: string | null) => Promise<void>;
	/** Direkt nach einer gelungenen Verschiebung; Obsidian kann dabei Verweise in der Notiz selbst und in anderen Notizen nachgezogen haben. Darf nicht werfen. */
	postMove?: (from: string, to: string) => Promise<void>;
	/** Bringt den Dateinamen (das letzte Segment, kein Pfad) einer vom Modell vorgeschlagenen neuen Notiz in die Namensrichtlinie des Vaults
	 *  (main.ts: `safeFileName` des Kits, erst die API des Plugins `filename-sanitizer`, sonst die Kit-Regeln). Läuft VOR Denylist und
	 *  write_scope, die also den bereinigten Pfad sehen. Optional: Tests und Umgebungen ohne Verdrahtung lassen ihn weg. Nur `note.create`
	 *  bildet einen Namen aus Modellvorschlag; das Ziel von `section.replace` nennt der Team-Autor. */
	safeName?: (segment: string) => string;
	/** Pfad → `fnv1a` des Inhalts, den dieser Lauf zuletzt selbst geschrieben hat. Ein späterer Schritt darf auf eine Notiz schreiben,
	 *  die ein früherer Schritt desselben Laufs verändert hat: ihr Stand gilt neben dem gesammelten als nicht veraltet. Eine fremde Änderung
	 *  (weder gesammelter noch eigener Stand) bleibt `stale`. Optional: Tests und Läufe ohne frühere Schreibschritte lassen es weg. */
	ownHashes?: ReadonlyMap<string, string>;
}

export const CREW_MARKER = (teamId: string): { start: string; end: string } => ({
	start: `<!-- crew:${teamId} -->`,
	end: `<!-- /crew:${teamId} -->`,
});

interface ValidatedAction {
	action: Action;
	path: string;
	/** Nur `note.move`: der normalisierte Zielpfad. */
	to: string;
	outcome: ActionOutcome | null; // null = Validierung bestanden, wird in Phase 2 angewendet
	mappedSet: Record<string, FmValue> | null; // rückgemappte Werte (frontmatter.patch)
	mappedAdd: Record<string, (string | number)[]> | null; // rückgemappte Werte, die zur Liste hinzukommen (frontmatter.patch)
}

function byteLength(s: string): number {
	return new TextEncoder().encode(s).length;
}

function outcomeOf(
	action: Action, result: 'rejected' | 'stale' | 'failed', reason: string, code?: ActionOutcome['code'],
): ActionOutcome {
	return code === undefined ? { action, result, reason } : { action, result, reason, code };
}

/** Die Schreibstelle liegt in einer CriticMarkup-Marke: mit der Entscheidung über den Vorschlag ginge der Text der Crew (oder der Vorschlag) verloren. */
class OpenMarkError extends Error {
	constructor() { super('offene Änderung oder Kommentar an der Schreibstelle — zuerst entscheiden'); }
}

/** Wirft, wenn eine Marke (auch Kommentar und Hervorhebung) eine der Stellen `points` in `text` umschließt. Gelesen wie `machineReadText`: das Frontmatter zählt nicht. */
function assertOutsideMarks(text: string, points: readonly number[]): void {
	const head = frontmatterEnd(text);
	for (const m of parseCritic(text.slice(head), { skipFrontmatter: false }).marks) {
		if (points.some((p) => head + m.start < p && head + m.end > p)) throw new OpenMarkError();
	}
}

/** Die Zeilen in abgelehnter Form (offene Vorschläge steuern nicht, wo die Crew schreibt). */
/** Wirft, wenn eine offene Änderung (Einfügung, Löschung, Ersetzung) ganz oder teilweise in `[from, to)` liegt: wer den Bereich ersetzt, verwürfe sie unentschieden (Opus B7).
 *  Kommentare und Hervorhebungen im Crew-Block sind sein Inhalt und gehen mit. */
function assertNoChangeIn(text: string, from: number, to: number): void {
	const head = frontmatterEnd(text);
	for (const m of parseCritic(text.slice(head), { skipFrontmatter: false }).marks) {
		const change = m.kind === 'insertion' || m.kind === 'deletion' || m.kind === 'substitution';
		if (change && head + m.start < to && head + m.end > from) throw new OpenMarkError();
	}
}

function readableLines(text: string): string[] {
	return machineReadLines(text, 0, text.split('\n').length - 1);
}

function findHeadingLine(lines: string[], heading: string): number {
	return lines.findIndex((l) => {
		const m = /^#{1,6}\s+(.*?)\s*$/.exec(l);
		return m !== null && m[1] === heading;
	});
}

/** Prüft einen Wert für ein Frontmatter-Feld (Größe, Wertemenge) und mappt Kurzformen auf die Originalwerte zurück. */
function mapFmValue(key: string, value: FmValue, ctx: ExecutorContext): { ok: true; value: FmValue } | { ok: false; reason: string } {
	const table = Object.hasOwn(ctx.slugTables, key) ? ctx.slugTables[key] : undefined;
	const tooBig = (el: string | number | null): boolean => typeof el === 'string' && byteLength(el) > ctx.limits.maxNoteBytes;
	const tooBigReason = `Wert für '${key}' überschreitet maxNoteBytes (${ctx.limits.maxNoteBytes})`;
	const unknownReason = (el: string): string => `Wert '${el}' für '${key}' nicht in enumerierter Wertemenge`;
	if (Array.isArray(value)) {
		const list: (string | number)[] = [];
		for (const el of value) {
			if (tooBig(el)) return { ok: false, reason: tooBigReason };
			if (typeof el === 'string' && table !== undefined) {
				const original = Object.hasOwn(table.fromSlug, el) ? table.fromSlug[el] : undefined;
				if (original === undefined) return { ok: false, reason: unknownReason(el) };
				list.push(original);
			} else {
				list.push(el);
			}
		}
		return { ok: true, value: list };
	}
	if (tooBig(value)) return { ok: false, reason: tooBigReason };
	if (typeof value === 'string' && table !== undefined) {
		const original = Object.hasOwn(table.fromSlug, value) ? table.fromSlug[value] : undefined;
		if (original === undefined) return { ok: false, reason: unknownReason(value) };
		return { ok: true, value: original };
	}
	return { ok: true, value };
}

async function validateAction(action: Action, ctx: ExecutorContext, vault: VaultPort): Promise<ValidatedAction> {
	const v: ValidatedAction = { action, path: '', to: '', outcome: null, mappedSet: null, mappedAdd: null };

	// 1. Pfad-Normalisierung — '..' ist hart verboten
	try {
		v.path = normalizeVaultPath(action.path);
	} catch {
		v.outcome = outcomeOf(action, 'rejected', `Pfad ungültig ('..' oder NUL): ${action.path}`);
		return v;
	}
	// 1b. Der Dateiname einer neuen Notiz ist ein Modellvorschlag: durch die Namensrichtlinie, bevor die Wächter ihn sehen.
	if (action.type === 'note.create' && ctx.safeName !== undefined) {
		const slash = v.path.lastIndexOf('/');
		const name = ctx.safeName(v.path.slice(slash + 1));
		// Ein Sanitizer (auch ein Fremdplugin) liefert ein Segment; alles andere ist kein Dateiname und schreibt nichts.
		if (name === '' || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
			v.outcome = outcomeOf(action, 'rejected', `Dateiname von der Namensrichtlinie nicht brauchbar: ${action.path}`);
			return v;
		}
		v.path = `${v.path.slice(0, slash + 1)}${name}`;
	}
	// 2. Denylist überstimmt jede Whitelist
	if (isDenied(v.path, ctx.denylist)) {
		v.outcome = outcomeOf(action, 'rejected', `Pfad auf Denylist: ${v.path}`);
		return v;
	}
	// 3. write_scope-Whitelist des Teams
	if (!ctx.team.writeScope.some((g) => globMatch(g, v.path))) {
		v.outcome = outcomeOf(action, 'rejected', `Pfad außerhalb write_scope: ${v.path}`);
		return v;
	}
	// 4. Aktionstyp + typspezifische Checks
	if (!ctx.task.allowedActions.includes(action.type)) {
		v.outcome = outcomeOf(action, 'rejected', `Aktionstyp nicht in allowed_actions: ${action.type}`);
		return v;
	}
	if (action.type === 'note.move') {
		// Quelle und Ziel laufen durch dieselben Wächter; die Quelle ist `action.path` und hat die Schritte 1 bis 3 schon passiert.
		try {
			v.to = normalizeVaultPath(action.to);
		} catch {
			v.outcome = outcomeOf(action, 'rejected', `Zielpfad ungültig ('..' oder NUL): ${action.to}`);
			return v;
		}
		if (isDenied(v.to, ctx.denylist)) {
			v.outcome = outcomeOf(action, 'rejected', `Ziel auf Denylist: ${v.to}`);
			return v;
		}
		if (!ctx.team.writeScope.some((g) => globMatch(g, v.to))) {
			v.outcome = outcomeOf(action, 'rejected', `Ziel außerhalb write_scope: ${v.to}`);
			return v;
		}
		if (!v.path.endsWith('.md') || !v.to.endsWith('.md')) {
			v.outcome = outcomeOf(action, 'rejected', `nur .md-Dateien erlaubt: ${v.path} → ${v.to}`);
			return v;
		}
		if (!(await vault.exists(v.path))) {
			v.outcome = outcomeOf(action, 'failed', `Quelle existiert nicht: ${v.path}`);
			return v;
		}
		const slash = v.to.lastIndexOf('/');
		if (slash > 0 && !(await vault.exists(v.to.slice(0, slash)))) {
			v.outcome = outcomeOf(action, 'rejected', `Zielordner existiert nicht (wird nicht angelegt): ${v.to.slice(0, slash)}`);
			return v;
		}
		if (await vault.exists(v.to)) {
			v.outcome = outcomeOf(action, 'rejected', `Zielpfad belegt — note.move überschreibt nie: ${v.to}`);
			return v;
		}
		// Obsidian zieht beim Verschieben die Verweise nach und schreibt dafür jede verlinkende Notiz als UTF-8 neu: eine Latin-1-Notiz verlöre ihre Umlaute, ohne dass ein Schnappschuss ihre Bytes hält.
		// Deshalb vorab abweisen (nichts verschoben, nichts gesichert), mit den Pfaden.
		const bad = await vault.nonUtf8Linkers(v.path);
		if (bad.length > 0) {
			const shown = bad.slice(0, 5).join(', ') + (bad.length > 5 ? ` und ${bad.length - 5} weitere` : '');
			v.outcome = outcomeOf(action, 'rejected', `verlinkende Notiz(en) nicht UTF-8 — Obsidian schriebe sie beim Verschieben mit Ersatzzeichen neu, nichts verschoben: ${shown}`);
			return v;
		}
	} else if (action.type === 'frontmatter.patch') {
		const keys = [...Object.keys(action.set), ...action.remove, ...Object.keys(action.add ?? {})];
		const allowed = ctx.task.allowedKeys ?? [];
		const badKey = keys.find((k) => !allowed.includes(k));
		if (badKey !== undefined) {
			v.outcome = outcomeOf(action, 'rejected', `Key nicht in allowed_keys: ${badKey}`);
			return v;
		}
		// set und add laufen durch dieselbe Prüfung: Größe, Wertemenge, Rück-Mapping der Kurzformen auf die Originalwerte.
		const mapped: Record<string, FmValue> = {};
		for (const [key, value] of Object.entries(action.set)) {
			const r = mapFmValue(key, value, ctx);
			if (!r.ok) { v.outcome = outcomeOf(action, 'rejected', r.reason); return v; }
			mapped[key] = r.value;
		}
		let mappedAdd: Record<string, (string | number)[]> | null = null;
		for (const [key, list] of Object.entries(action.add ?? {})) {
			const r = mapFmValue(key, list, ctx);
			if (!r.ok) { v.outcome = outcomeOf(action, 'rejected', r.reason); return v; }
			mappedAdd ??= {};
			mappedAdd[key] = r.value as (string | number)[];
		}
		v.mappedAdd = mappedAdd;
		if (!(await vault.exists(v.path))) {
			v.outcome = outcomeOf(action, 'failed', `Datei existiert nicht: ${v.path}`);
			return v;
		}
		v.mappedSet = mapped;
	} else if (action.type === 'note.create') {
		if (!v.path.endsWith('.md')) {
			v.outcome = outcomeOf(action, 'rejected', `nur .md-Dateien erlaubt: ${v.path}`);
			return v;
		}
		if (await vault.exists(v.path)) {
			v.outcome = outcomeOf(action, 'rejected', `existiert bereits — note.create überschreibt nie: ${v.path}`, 'exists');
			return v;
		}
		if (byteLength(action.content) > ctx.limits.maxNoteBytes) {
			v.outcome = outcomeOf(action, 'rejected', `content überschreitet maxNoteBytes (${ctx.limits.maxNoteBytes})`);
			return v;
		}
	} else if (action.type === 'note.append') {
		if (!(await vault.exists(v.path))) {
			v.outcome = outcomeOf(action, 'failed', `Ziel existiert nicht: ${v.path} — zuerst anlegen`);
			return v;
		}
		if (byteLength(action.content) > ctx.limits.maxNoteBytes) {
			v.outcome = outcomeOf(action, 'rejected', `content überschreitet maxNoteBytes (${ctx.limits.maxNoteBytes})`);
			return v;
		}
		const current = await vault.read(v.path);
		if (action.heading !== null && findHeadingLine(readableLines(current), action.heading) === -1) {
			v.outcome = outcomeOf(action, 'failed', `Heading '${action.heading}' nicht gefunden in ${v.path}`);
			return v;
		}
		const blocked = openMarkReason(() => appendContent(current, action.heading, action.content), v.path);
		if (blocked !== null) {
			v.outcome = outcomeOf(action, 'failed', blocked);
			return v;
		}
	} else {
		// section.replace
		if (!(await vault.exists(v.path)) && ctx.task.createIfMissing !== true) {
			v.outcome = outcomeOf(action, 'failed', `Ziel existiert nicht: ${v.path} — zuerst anlegen (create_if_missing: false)`);
			return v;
		}
		const marker = CREW_MARKER(ctx.team.id);
		if (action.content.includes(marker.start) || action.content.includes(marker.end)) {
			v.outcome = outcomeOf(action, 'rejected', `content enthält Crew-Marker — abgelehnt zum Schutz vor Marker-Injection`);
			return v;
		}
		if (byteLength(action.content) > ctx.limits.maxNoteBytes) {
			v.outcome = outcomeOf(action, 'rejected', `content überschreitet maxNoteBytes (${ctx.limits.maxNoteBytes})`);
			return v;
		}
		if (await vault.exists(v.path)) {
			const current = await vault.read(v.path);
			const blocked = openMarkReason(() => replaceSection(current, ctx.team.id, action.content), v.path);
			if (blocked !== null) {
				v.outcome = outcomeOf(action, 'failed', blocked);
				return v;
			}
		}
	}
	// 5. Stale-Guard: nur wo die Datei im Quellmaterial liegt; note.create ausgenommen
	if (action.type !== 'note.create') {
		const src = ctx.sources.find((f) => f.path === v.path);
		if (src !== undefined) {
			let current: string;
			try {
				current = await vault.read(v.path);
			} catch {
				// Die Datei verschwand zwischen der Existenzprüfung (oder ihrem Auslassen bei create_if_missing) und dem Lesen.
				v.outcome = outcomeOf(action, 'failed', `Datei nicht mehr vorhanden: ${v.path}`);
				return v;
			}
			const hash = fnv1a(current);
			if (hash !== src.contentHash && hash !== ctx.ownHashes?.get(v.path)) {
				v.outcome = { action, result: 'stale', reason: `Datei seit Collect geändert: ${v.path}` };
				return v;
			}
		}
	}
	return v;
}

/** Probe vor dem Sichern: der Grund, wenn die Schreibstelle in einer Marke läge. Andere Fehler (beschädigte Crew-Marker) meldet erst das Anwenden. */
function openMarkReason(write: () => string, path: string): string | null {
	try { write(); } catch (e) { if (e instanceof OpenMarkError) return `${e.message}: ${path}`; }
	return null;
}

function appendContent(current: string, heading: string | null, content: string): string {
	const block = content.endsWith('\n') ? content : `${content}\n`;
	if (heading === null) {
		const base = current === '' || current.endsWith('\n') ? current : `${current}\n`;
		const next = base + block;
		assertOutsideMarks(next, [base.length, next.length]);
		return next;
	}
	// Überschrift und Abschnittsende zählen nur außerhalb offener Änderungen; eingefügt wird in den rohen Text.
	const lines = current.split('\n');
	const seen = readableLines(current);
	const start = findHeadingLine(seen, heading);
	if (start === -1) throw new Error(`Heading '${heading}' nicht gefunden`);
	let end = lines.length;
	for (let i = start + 1; i < lines.length; i++) {
		if (/^#{1,6}\s/.test(seen[i] ?? '')) {
			end = i;
			break;
		}
	}
	let insertAt = end;
	while (insertAt > start + 1 && (lines[insertAt - 1] ?? '').trim() === '') insertAt -= 1;
	const before = lines.slice(0, insertAt).join('\n');
	const next = [...lines.slice(0, insertAt), ...content.split('\n'), ...lines.slice(insertAt)].join('\n');
	const at = before.length + 1;
	assertOutsideMarks(next, [at, at + content.length]);
	return next;
}

function replaceSection(current: string, teamId: string, content: string): string {
	const { start, end } = CREW_MARKER(teamId);
	const si = current.indexOf(start);
	if (si === -1) {
		// Ein einsamer End-Marker ohne Start ist beschädigt; sonst frischer Block ans Ende.
		const strayEnd = current.indexOf(end);
		if (strayEnd !== -1) {
			throw new Error(`Crew-Marker beschädigt (start=${si}, end=${strayEnd}) — Block manuell reparieren`);
		}
		const base = current === '' || current.endsWith('\n') ? current : `${current}\n`;
		const next = `${base}\n${start}\n${content}\n${end}\n`;
		assertOutsideMarks(next, [base.length, next.length]);
		return next;
	}
	// End-Marker NACH dem Start suchen — verhindert, dass ein in den content
	// eingebetteter (bei validateAction abgelehnter, aber defense-in-depth
	// trotzdem hier abgesichert) Marker-String vom vorigen Lauf als Ende gefunden wird.
	const ei = current.indexOf(end, si + start.length);
	if (ei === -1) {
		throw new Error(`Crew-Marker beschädigt (start=${si}, end=${ei}) — Block manuell reparieren`);
	}
	const from = si + start.length;
	// Beide Fassungen: ein Vorschlag, der in den Block hineinragt, verlöre durch das Ersetzen seine eine Klammer (nur alt sichtbar); der neue Text darf keinen aufmachen (nur neu sichtbar).
	// Die Marken selbst müssen frei stehen: eine Marke um Start- oder Endmarke schlösse sonst auch die Grenze des Blocks ein.
	assertOutsideMarks(current, [si, from, ei, ei + end.length]);
	assertNoChangeIn(current, from, ei);
	const next = `${current.slice(0, from)}\n${content}\n${current.slice(ei)}`;
	assertOutsideMarks(next, [si, from, from + content.length + 2, from + content.length + 2 + end.length]);
	return next;
}

/** Schreibt die Aktion. Liefert den geschriebenen Text, `null`, wo Obsidian ihn bildet (Frontmatter, Verschiebung). */
async function applyAction(v: ValidatedAction, ctx: ExecutorContext, vault: VaultPort): Promise<string | null> {
	const action = v.action;
	if (action.type === 'frontmatter.patch') {
		if (v.mappedAdd !== null) await vault.patchFrontmatter(v.path, v.mappedSet ?? {}, action.remove, v.mappedAdd);
		else await vault.patchFrontmatter(v.path, v.mappedSet ?? {}, action.remove);
	} else if (action.type === 'note.move') {
		await vault.rename(v.path, v.to);
	} else if (action.type === 'note.create') {
		const slash = v.path.lastIndexOf('/');
		if (slash > 0) await vault.mkdir(v.path.slice(0, slash)); // wie bei section.replace: mkdir ist idempotent + rekursiv (VaultPort); Wurzelziele legen keinen Ordner an
		await vault.create(v.path, action.content);
		return action.content;
	} else if (action.type === 'note.append') {
		const current = await vault.read(v.path);
		const next = appendContent(current, action.heading, action.content);
		await vault.modify(v.path, next);
		return next;
	} else {
		if (!(await vault.exists(v.path))) {
			const slash = v.path.lastIndexOf('/');
			if (slash > 0) await vault.mkdir(v.path.slice(0, slash)); // mkdir ist idempotent + rekursiv (VaultPort)
			// replaceSection('') erzeugt einen führenden Zeilenumbruch (Append-Semantik) —
			// im frisch angelegten File unerwünscht, daher strippen.
			const fresh = replaceSection('', ctx.team.id, action.content).replace(/^\n/, '');
			await vault.create(v.path, fresh);
			return fresh;
		}
		const current = await vault.read(v.path);
		const next = replaceSection(current, ctx.team.id, action.content);
		await vault.modify(v.path, next);
		return next;
	}
	return null;
}

export async function executeActions(
	actions: Action[],
	ctx: ExecutorContext,
	vault: VaultPort,
): Promise<{ outcomes: ActionOutcome[]; writes: string[]; moves: { from: string; to: string }[]; taskFailed: boolean }> {
	let taskFailed = false;

	// Phase 1: ALLE Aktionen validieren, bevor irgendetwas geschrieben wird.
	// Pfade werden gefaltet verglichen (Kit foldCase): auf macOS und Windows sind `Angebot.md` und `angebot.md` dieselbe Datei.
	const validated: ValidatedAction[] = [];
	const budgeted = new Set<string>(); // Notizen, die in diesem Durchgang schon einen Schreibvorgang verbrauchen
	const plannedCreates = new Set<string>();
	const plannedTargets = new Set<string>();   // Pfade, die in diesem Durchgang neu belegt werden (note.create, Ziel von note.move)
	const plannedMoveSources = new Set<string>();
	const alreadyWritten = new Set([...ctx.writtenPaths].map(foldCase));
	for (const action of actions) {
		const v = await validateAction(action, ctx, vault);
		if (v.outcome === null) {
			const key = foldCase(v.path);
			const targetKey = action.type === 'note.move' ? foldCase(v.to) : key;
			if (action.type === 'note.create' && plannedCreates.has(key)) {
				v.outcome = outcomeOf(action, 'rejected', `derselbe Pfad zweimal in einem Durchgang: ${v.path}`, 'duplicate');
			} else if (action.type === 'note.move' && plannedMoveSources.has(key)) {
				// Ohne `code`: nur Ablehnungen von note.create nehmen sich aus der Konsistenz-Schwelle.
				v.outcome = outcomeOf(action, 'rejected', `dieselbe Quelle zweimal verschoben in einem Durchgang: ${v.path}`);
			} else if ((action.type === 'note.move' || action.type === 'note.create') && plannedTargets.has(targetKey)) {
				v.outcome = outcomeOf(action, 'rejected', `derselbe Zielpfad zweimal in einem Durchgang: ${action.type === 'note.move' ? v.to : v.path}`);
			} else if (!alreadyWritten.has(key) && !budgeted.has(key) && alreadyWritten.size + budgeted.size + 1 > ctx.team.maxWrites) {
				// 6. Schreiblimit (Notizen aus dem Lauf + in diesem Task budgetierte Notizen)
				v.outcome = outcomeOf(action, 'rejected', `write_limit: max_writes (${ctx.team.maxWrites}) erreicht`);
				taskFailed = true;
			} else {
				budgeted.add(key);
				if (action.type === 'note.create') { plannedCreates.add(key); plannedTargets.add(key); }
				if (action.type === 'note.move') { plannedMoveSources.add(key); plannedTargets.add(targetKey); }
			}
		} else if (v.outcome.result === 'failed') {
			taskFailed = true;
		}
		validated.push(v);
	}

	// Konsistenz-Schwelle: > 50 % rejected/stale → Task-Fail, KEINE Aktion anwenden.
	// Ablehnungen mit `code` (Titel belegt, Titel doppelt) zählen weder im Zähler noch im Nenner.
	const counted = validated.filter((v) => v.outcome?.code === undefined);
	const invalidCount = counted.filter(
		(v) => v.outcome !== null && (v.outcome.result === 'rejected' || v.outcome.result === 'stale'),
	).length;
	if (counted.length > 0 && invalidCount * 2 > counted.length) {
		taskFailed = true;
		for (const v of validated) {
			if (v.outcome === null) {
				v.outcome = outcomeOf(v.action, 'rejected', 'consistency: > 50% der Aktionen rejected/stale — keine Aktion angewendet');
			}
		}
	}

	// Phase 2: anwenden.
	const outcomes: ActionOutcome[] = [];
	const writes: string[] = [];
	const moves: { from: string; to: string }[] = [];
	for (const v of validated) {
		if (v.outcome !== null) {
			outcomes.push(v.outcome);
			continue;
		}
		try {
			// Pre-Image sichern, BEVOR geschrieben wird; eine Verschiebung hat ihren eigenen Haken (altes und neues Ziel).
			if (v.action.type === 'note.move') await ctx.preMove?.(v.path, v.to);
			else await ctx.preWrite?.(v.path);
			const written = await applyAction(v, ctx, vault);
			if (v.action.type === 'note.move') await ctx.postMove?.(v.path, v.to);
			else await ctx.postWrite?.(v.path, written);
			if (!writes.includes(v.path)) writes.push(v.path);
			if (v.action.type === 'note.move') moves.push({ from: v.path, to: v.to });
			outcomes.push({ action: v.action, result: 'applied', reason: null });
		} catch (e) {
			taskFailed = true;
			outcomes.push(outcomeOf(v.action, 'failed', `io: ${errorMessage(e)}`));
		}
	}
	return { outcomes, writes, moves, taskFailed };
}
