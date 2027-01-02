// vendored from obsidian-kit@0.178.1, src/apps/vault-crews/core/action-executor.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Zweiphasiger Aktions-Executor (Spec §4.3/§4.4) — die unumgehbare Stufe 2 des
 *  constrain-then-verify: Phase 1 validiert ALLE Aktionen (Pfad-Guards, Typ-Checks,
 *  Slug-Rück-Mapping, Stale-Hash, Schreiblimit), erst danach entscheidet die
 *  Konsistenz-Schwelle, und erst Phase 2 schreibt. Quelle: Plan-Detail-Anhang Tasks 9-11. */
import { t } from '../../../kit/i18n';
import { vaultDirname } from '../../../kit/vault-path';
import type {
	Action, ActionOutcome, ActionsTaskDef, CollectedFile, FmValue, NoteAppendAction, PlannedAction, ResolvedAction, RunLimits, SectionReplaceAction, SlugTableData, TeamDef,
} from './types';
import { StaleNoteError, WriteUnsavedError, type VaultPort } from './ports';
import { normalizeVaultPath } from './paths';
import { globMatch } from '../../../kit/glob-match';
import { isDenied } from '../../../kit/path-guard';
import { fnv1a } from './collectors';
import { foldCase } from '../../../kit/fold-case';
import { errorMessage } from '../../../kit/error-message';
import { plainNoteText } from '../../../kit/note-edit';
import { machineReadLines } from '../../../kit/machine-read';
import { parseCritic } from '../../../kit/critic-markup';
import { frontmatterEnd } from '../../../kit/critic-review';
import { baseName } from '../../../kit/rel-path';
import { RUN_MD } from './waiting-run';

export interface ExecutorContext {
	team: TeamDef;
	task: ActionsTaskDef;
	limits: RunLimits;
	/** Pfade der Notizen, die dieser Lauf bisher geschrieben hat. `max_writes` zählt Notizen, nicht Aktionen: eine Aktion verbraucht
	 *  nur dann einen Schreibvorgang, wenn ihr Pfad weder hier noch in diesem Durchgang schon vorkommt. */
	writtenPaths: ReadonlySet<string>;
	sources: readonly Pick<CollectedFile, 'path' | 'contentHash'>[];
	/** Nur beim Planen: Pfade, die frühere Schritte desselben Plans belegen. */
	planned?: PlannedPaths;
	/** Nur beim Anwenden: was die Karte je Aktion gezeigt hat. Weicht die erneute Prüfung davon ab, ist die Aktion `stale`. */
	expected?: ReadonlyMap<Action, ResolvedAction>;
	/** Slug-Tabellen der Input-Artefakte (key = Frontmatter-Key); für byte-genaues Rück-Mapping. */
	slugTables: Record<string, SlugTableData>;
	/** Denylist mit injiziertem configDir (buildDenylist) — überstimmt jede Whitelist. */
	denylist: string[];
	/** Pfade, die das Verhalten eines anderen Plugins bestimmen (Kodas Skills, Arbeiten, Gedächtnis): wie die Sperrliste, mit eigenem Grund. */
	protectedPath?: (path: string) => boolean;
	/** Copy-on-Write-Hook (Design-Spec §6): vor jedem ANGEWANDTEN Write mit dem
	 *  aufgelösten Pfad aufgerufen — der Orchestrator snapshottet hier den Pre-Image.
	 *  Ein Throw wird wie ein Write-Fehler behandelt (Aktion failed). Optional:
	 *  Tests/Läufe ohne Undo lassen ihn weg. */
	preWrite?: (path: string) => Promise<void>;
	/** Wie `preWrite`, aber für `note.move`: vor dem Verschieben mit altem und neuem Pfad aufgerufen (`preWrite` läuft für eine Verschiebung nicht).
	 *  Ein Throw heißt: die Aktion ist `failed`, die Notiz bleibt liegen. Optional: Tests/Läufe ohne Undo lassen ihn weg. */
	preMove?: (from: string, to: string) => Promise<void>;
	/** Der Stand, auf dem gleich geschrieben (oder der verschoben) wird: bei `note.append`/`section.replace` der im `process`-Callback gelesene, sonst unmittelbar davor gelesen. Weicht er vom Stand beim
	 *  Sichern ab, hat jemand dazwischen geändert, und das Rückgängig darf ihn nicht stillschweigend überschreiben. Darf nicht werfen. */
	sawBase?: (path: string, current: string) => void;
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
	/** Nur beim Planen: warum diese Aktion nicht in `state.json` warten darf (`maskedReason`); null heißt, sie darf. */
	unstorable?: (planned: PlannedAction) => string | null;
}

/** Pfade, die frühere Schritte desselben Plans belegen; gefaltet (`foldCase`). */
export interface PlannedPaths { written: ReadonlySet<string>; taken: ReadonlySet<string>; movedAway: ReadonlySet<string> }

export const CREW_MARKER = (teamId: string): { start: string; end: string } => ({
	start: `<!-- crew:${teamId} -->`,
	end: `<!-- /crew:${teamId} -->`,
});

/** Was die Prüfung von einer Notiz gesehen hat und der Schreibschritt an den Stellen, die er überschreibt, noch vorfinden muss. Je Pfad geteilt: eigene Schreibvorgänge führen es nach. */
interface CheckedState {
	/** Eigenschaften (`frontmatter.patch`). */
	fields: Record<string, unknown>;
	/** Der Crew-Abschnitt samt Marken (`section.replace`); `null`: kein vollständiger da. */
	block: string | null;
}

function crewBlock(text: string, teamId: string): string | null {
	const { start, end } = CREW_MARKER(teamId);
	const plain = plainNoteText(text); // der offene Editor führt `\n`, die Datei vielleicht `\r\n`
	const si = plain.indexOf(start);
	const ei = si === -1 ? -1 : plain.indexOf(end, si + start.length);
	return ei === -1 ? null : plain.slice(si, ei + end.length);
}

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
	constructor() { super(t('why.openMark')); }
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
	const tooBigReason = t('why.valueTooBig', key, ctx.limits.maxNoteBytes);
	const unknownReason = (el: string): string => t('why.valueUnknown', el, key);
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

/** Die ersten fünf Pfade, der Rest als Zahl. */
function shortList(paths: readonly string[]): string {
	return paths.slice(0, 5).join(', ') + (paths.length > 5 ? t('why.andMore', paths.length - 5) : '');
}

async function validateAction(action: Action, ctx: ExecutorContext, vault: VaultPort, checked: Map<string, CheckedState>): Promise<ValidatedAction> {
	const v: ValidatedAction = { action, path: '', to: '', outcome: null, mappedSet: null, mappedAdd: null };

	// Beim Planen ist eine weggeplante Notiz nicht mehr da und ein geplantes Ziel belegt, wie im direkten Lauf nach dem früheren Schritt.
	const exists = async (p: string): Promise<boolean> => ctx.planned?.movedAway.has(foldCase(p)) === true ? false : vault.exists(p);
	const taken = async (p: string): Promise<boolean> => ctx.planned?.taken.has(foldCase(p)) === true || exists(p);
	// 1. Pfad-Normalisierung — '..' ist hart verboten
	try {
		v.path = normalizeVaultPath(action.path);
	} catch {
		v.outcome = outcomeOf(action, 'rejected', t('why.pathInvalid', action.path));
		return v;
	}
	// 1b. Der Dateiname einer neuen Notiz ist ein Modellvorschlag: durch die Namensrichtlinie, bevor die Wächter ihn sehen.
	if (action.type === 'note.create' && ctx.safeName !== undefined) {
		const base = baseName(v.path);
		const name = ctx.safeName(base);
		// Ein Sanitizer (auch ein Fremdplugin) liefert ein Segment; alles andere ist kein Dateiname und schreibt nichts.
		if (name === '' || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
			v.outcome = outcomeOf(action, 'rejected', t('why.nameUnusable', action.path));
			return v;
		}
		v.path = `${v.path.slice(0, v.path.length - base.length)}${name}`;
	}
	// 2. Denylist überstimmt jede Whitelist
	if (isDenied(v.path, ctx.denylist)) {
		v.outcome = outcomeOf(action, 'rejected', t('why.denied', v.path));
		return v;
	}
	if (ctx.protectedPath?.(v.path) === true) {
		v.outcome = outcomeOf(action, 'rejected', t('why.kodaProtected', v.path));
		return v;
	}
	// 3. write_scope-Whitelist des Teams
	if (!ctx.team.writeScope.some((g) => globMatch(g, v.path))) {
		v.outcome = outcomeOf(action, 'rejected', t('why.outOfScope', v.path));
		return v;
	}
	// 4. Aktionstyp + typspezifische Checks
	if (!ctx.task.allowedActions.includes(action.type)) {
		v.outcome = outcomeOf(action, 'rejected', t('why.actionType', action.type));
		return v;
	}
	/** Der zuletzt gelesene Stand der Notiz, für den Schreibschritt. */
	let read: string | null = null;
	if (action.type === 'note.move') {
		// Quelle und Ziel laufen durch dieselben Wächter; die Quelle ist `action.path` und hat die Schritte 1 bis 3 schon passiert.
		try {
			v.to = normalizeVaultPath(action.to);
		} catch {
			v.outcome = outcomeOf(action, 'rejected', t('why.targetInvalid', action.to));
			return v;
		}
		if (isDenied(v.to, ctx.denylist)) {
			v.outcome = outcomeOf(action, 'rejected', t('why.targetDenied', v.to));
			return v;
		}
		if (ctx.protectedPath?.(v.to) === true) {
			v.outcome = outcomeOf(action, 'rejected', t('why.kodaProtected', v.to));
			return v;
		}
		if (!ctx.team.writeScope.some((g) => globMatch(g, v.to))) {
			v.outcome = outcomeOf(action, 'rejected', t('why.targetOutOfScope', v.to));
			return v;
		}
		if (!v.path.endsWith('.md') || !v.to.endsWith('.md')) {
			v.outcome = outcomeOf(action, 'rejected', t('why.mdOnly', `${v.path} → ${v.to}`));
			return v;
		}
		if (!(await exists(v.path))) {
			v.outcome = outcomeOf(action, 'failed', t('why.noSource', v.path));
			return v;
		}
		const folder = vaultDirname(v.to);
		if (folder && !(await vault.exists(folder))) {
			v.outcome = outcomeOf(action, 'rejected', t('why.noFolder', folder), 'blocked');
			return v;
		}
		if (await taken(v.to)) {
			v.outcome = outcomeOf(action, 'rejected', t('why.targetTaken', v.to), 'blocked');
			return v;
		}
		// Obsidian zieht beim Verschieben die Verweise nach und schreibt dafür auch eine Notiz neu, die für Crews gesperrt ist (Kodas Skills, Crew-Dateien). Beide Sperren
		// gelten deshalb auch hier. Ausgenommen ist das Protokoll eines Laufs: vault-crews schreibt es selbst, es steuert nichts, und ein Verweis darin hielte die Notiz sonst für immer fest.
		const locked = vault.notesRewrittenByMove(v.path, v.to, (p) => ctx.protectedPath?.(p) === true || (isDenied(p, ctx.denylist) && !RUN_MD.test(p)));
		if (locked.length > 0) {
			v.outcome = outcomeOf(action, 'rejected', t('why.linkersLocked', shortList(locked)), 'blocked');
			return v;
		}
		// Neu geschrieben wird als UTF-8: eine Latin-1-Notiz verlöre ihre Umlaute, ohne dass ein Schnappschuss ihre Bytes hält.
		// Deshalb vorab abweisen (nichts verschoben, nichts gesichert), mit den Pfaden.
		const bad = await vault.nonUtf8Linkers(v.path, v.to);
		if (bad.length > 0) {
			v.outcome = outcomeOf(action, 'rejected', t('why.linkersNotUtf8', shortList(bad)), 'blocked');
			return v;
		}
	} else if (action.type === 'frontmatter.patch') {
		const keys = [...Object.keys(action.set), ...action.remove, ...Object.keys(action.add ?? {})];
		const allowed = ctx.task.allowedKeys ?? [];
		const badKey = keys.find((k) => !allowed.includes(k));
		if (badKey !== undefined) {
			v.outcome = outcomeOf(action, 'rejected', t('why.badKey', badKey));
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
		if (!(await exists(v.path))) {
			v.outcome = outcomeOf(action, 'failed', t('why.noFile', v.path));
			return v;
		}
		v.mappedSet = mapped;
	} else if (action.type === 'note.create') {
		if (!v.path.endsWith('.md')) {
			v.outcome = outcomeOf(action, 'rejected', t('why.mdOnly', v.path));
			return v;
		}
		if (await taken(v.path)) {
			v.outcome = outcomeOf(action, 'rejected', t('why.exists', v.path), 'exists');
			return v;
		}
		if (byteLength(action.content) > ctx.limits.maxNoteBytes) {
			v.outcome = outcomeOf(action, 'rejected', t('why.contentTooBig', ctx.limits.maxNoteBytes));
			return v;
		}
	} else if (action.type === 'note.append') {
		if (!(await exists(v.path))) {
			v.outcome = outcomeOf(action, 'failed', t('why.createFirst', v.path));
			return v;
		}
		if (byteLength(action.content) > ctx.limits.maxNoteBytes) {
			v.outcome = outcomeOf(action, 'rejected', t('why.contentTooBig', ctx.limits.maxNoteBytes));
			return v;
		}
		const current = await vault.read(v.path);
		if (action.heading !== null && findHeadingLine(readableLines(current), action.heading) === -1) {
			v.outcome = outcomeOf(action, 'failed', t('why.headingIn', action.heading, v.path));
			return v;
		}
		const blocked = openMarkReason(() => appendContent(current, action.heading, action.content), v.path);
		if (blocked !== null) {
			v.outcome = outcomeOf(action, 'failed', blocked);
			return v;
		}
	} else {
		// section.replace
		if (!(await exists(v.path)) && ctx.task.createIfMissing !== true) {
			v.outcome = outcomeOf(action, 'failed', t('why.createFirstNoCreate', v.path));
			return v;
		}
		const marker = CREW_MARKER(ctx.team.id);
		if (action.content.includes(marker.start) || action.content.includes(marker.end)) {
			v.outcome = outcomeOf(action, 'rejected', t('why.markerInjection'));
			return v;
		}
		if (byteLength(action.content) > ctx.limits.maxNoteBytes) {
			v.outcome = outcomeOf(action, 'rejected', t('why.contentTooBig', ctx.limits.maxNoteBytes));
			return v;
		}
		if (await exists(v.path)) {
			const current = await vault.read(v.path);
			read = current;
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
			} catch (e) {
				// Sie ist da, lässt sich aber gerade nicht lesen: den Grund nennt `checkedAction`.
				if (await vault.exists(v.path)) throw e;
				// Die Datei verschwand zwischen der Existenzprüfung (oder ihrem Auslassen bei create_if_missing) und dem Lesen.
				v.outcome = outcomeOf(action, 'failed', t('why.gone', v.path));
				return v;
			}
			read = current;
			const hash = fnv1a(current);
			if (hash !== src.contentHash && hash !== ctx.ownHashes?.get(v.path)) {
				v.outcome = { action, result: 'stale', reason: t('why.stale', v.path) };
				return v;
			}
		}
	}
	// Auch ohne Quellmaterial gilt ab hier: was nach der Prüfung von Hand gesetzt wird, überschreibt der Schritt nicht.
	if ((action.type === 'frontmatter.patch' || action.type === 'section.replace' || action.type === 'note.move') && !checked.has(v.path)) {
		// Eine Verschiebung nimmt den Stand mit; ist die Notiz dafür nicht lesbar, verschiebt sie trotzdem.
		if (action.type === 'note.move') read ??= await vault.read(v.path).catch(() => null);
		if (action.type === 'note.move' && read === null) return v;
		const text = read ?? (action.type === 'frontmatter.patch' ? await vault.read(v.path) : null);
		checked.set(v.path, { fields: text === null ? {} : vault.fieldsIn(text), block: text === null ? null : crewBlock(text, ctx.team.id) });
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
	if (start === -1) throw new Error(t('why.heading', heading));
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
			throw new Error(t('why.markerBroken', si, strayEnd));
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
		throw new Error(t('why.markerBroken', si, ei));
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

/** Der Text nach der Aktion. Derselbe Code, mit dem geschrieben wird; wirft wie das Schreiben (Marke, Überschrift). `current: null`: die Notiz fehlt. */
export function renderAction(action: NoteAppendAction | SectionReplaceAction, teamId: string, current: string | null): string {
	if (action.type === 'note.append') {
		if (current === null) throw new Error(t('why.createFirst', action.path));
		return appendContent(current, action.heading, action.content);
	}
	// replaceSection('') erzeugt einen führenden Zeilenumbruch (Append-Semantik) — im frisch angelegten File unerwünscht.
	if (current === null) return replaceSection('', teamId, action.content).replace(/^\n/, '');
	return replaceSection(current, teamId, action.content);
}

/** Schreibt die Aktion. Liefert den geschriebenen Text, `null`, wo Obsidian ihn bildet (Frontmatter, Verschiebung). */
async function applyAction(v: ValidatedAction, ctx: ExecutorContext, vault: VaultPort, state: CheckedState | undefined): Promise<string | null> {
	const action = v.action;
	// Ohne Callback-Zugriff auf den Text (Frontmatter, Verschiebung): direkt vor dem Schreiben lesen. Unlesbar heißt: nichts zu vergleichen, die Aktion selbst meldet es.
	if (action.type === 'frontmatter.patch' || action.type === 'note.move') {
		try { ctx.sawBase?.(v.path, await vault.read(v.path)); } catch { /* s. o. */ }
	}
	const seen = (current: string): string => { ctx.sawBase?.(v.path, current); return current; };
	/** `note.append`/`section.replace` im Schreibzug. `section.replace` ersetzt nur den Crew-Abschnitt: Trägt er inzwischen etwas anderes, wird nichts geschrieben; außerhalb Geändertes bleibt stehen. */
	const rewrite = async (write: NoteAppendAction | SectionReplaceAction): Promise<string> => {
		let base = '';
		const written = await vault.process(v.path, (current) => {
			base = seen(current);
			if (write.type === 'section.replace' && state !== undefined && crewBlock(current, ctx.team.id) !== state.block) throw new StaleNoteError(v.path);
			return renderAction(write, ctx.team.id, current);
		});
		// Den eigenen Stand nachführen, aber nur, wenn davor nichts Fremdes im Abschnitt stand.
		if (state !== undefined && crewBlock(base, ctx.team.id) === state.block) state.block = crewBlock(written, ctx.team.id);
		return written;
	};
	const created = async (content: string): Promise<string> => {
		const written = await vault.create(v.path, content);
		if (state !== undefined) state.block = crewBlock(written, ctx.team.id);
		return written;
	};
	if (action.type === 'frontmatter.patch') {
		const set = v.mappedSet ?? {};
		const { before, after } = await vault.patchFrontmatter(v.path, set, action.remove, v.mappedAdd ?? undefined, state?.fields);
		// Als gesehen gilt, was dieser Schreibzug geschrieben hat (kein zweites Lesen), und nur, wo davor nichts Fremdes stand.
		if (state !== undefined) {
			const had = vault.fieldsIn(before), now = vault.fieldsIn(after);
			for (const key of [...Object.keys(set), ...action.remove, ...Object.keys(v.mappedAdd ?? {})]) {
				if (JSON.stringify(had[key]) === JSON.stringify(state.fields[key])) state.fields = { ...state.fields, [key]: now[key] };
			}
		}
	} else if (action.type === 'note.move') {
		await vault.rename(v.path, v.to);
	} else if (action.type === 'note.create') {
		const folder = vaultDirname(v.path);
		if (folder) await vault.mkdir(folder); // wie bei section.replace: mkdir ist idempotent + rekursiv (VaultPort); Wurzelziele legen keinen Ordner an
		return created(action.content);
	} else if (action.type === 'note.append') {
		return rewrite(action);
	} else {
		if (!(await vault.exists(v.path))) {
			const folder = vaultDirname(v.path);
			if (folder) await vault.mkdir(folder); // mkdir ist idempotent + rekursiv (VaultPort)
			const fresh = renderAction(action, ctx.team.id, null);
			return created(fresh);
		}
		return rewrite(action);
	}
	return null;
}

function resolvedOf(v: ValidatedAction): ResolvedAction {
	return {
		path: v.path,
		...(v.action.type === 'note.move' ? { to: v.to } : {}),
		...(v.mappedSet !== null ? { set: v.mappedSet } : {}),
		...(v.mappedAdd !== null ? { add: v.mappedAdd } : {}),
	};
}

/** Lässt sich die Notiz gerade nicht lesen (Obsidian lädt oder sichert sie noch), scheitert diese Aktion mit dem Grund, nicht der ganze Lauf. */
async function checkedAction(action: Action, ctx: ExecutorContext, vault: VaultPort, checked: Map<string, CheckedState>): Promise<ValidatedAction> {
	try {
		return await validateAction(action, ctx, vault, checked);
	} catch (e) {
		return { action, path: '', to: '', outcome: outcomeOf(action, 'failed', `io: ${errorMessage(e)}`), mappedSet: null, mappedAdd: null };
	}
}

/** Mehr als die Hälfte `rejected`/`stale`; Ergebnisse mit `code` zählen nicht, `null` ist eine noch gültige Aktion. */
function mostlyInvalid(outcomes: readonly (ActionOutcome | null)[]): boolean {
	const counted = outcomes.filter((o) => o?.code === undefined);
	return counted.filter((o) => o !== null && (o.result === 'rejected' || o.result === 'stale')).length * 2 > counted.length;
}

/** Phase 1 samt Schwelle: ALLE Aktionen validieren, bevor irgendetwas geschrieben wird. */
async function checkActions(actions: Action[], ctx: ExecutorContext, vault: VaultPort): Promise<{ validated: ValidatedAction[]; taskFailed: boolean; checked: Map<string, CheckedState> }> {
	const checked = new Map<string, CheckedState>();
	let taskFailed = false;

	// Phase 1: ALLE Aktionen validieren, bevor irgendetwas geschrieben wird.
	// Pfade werden gefaltet verglichen (Kit foldCase): auf macOS und Windows sind `Angebot.md` und `angebot.md` dieselbe Datei.
	const validated: ValidatedAction[] = [];
	const budgeted = new Set<string>(); // Notizen, die in diesem Durchgang schon einen Schreibvorgang verbrauchen
	const plannedCreates = new Set<string>();
	const plannedTargets = new Set<string>();   // Pfade, die in diesem Durchgang neu belegt werden (note.create, Ziel von note.move)
	const plannedMoveSources = new Set<string>();
	const alreadyWritten = new Set([...[...ctx.writtenPaths].map(foldCase), ...(ctx.planned?.written ?? [])]);
	for (const action of actions) {
		const v = await checkedAction(action, ctx, vault, checked);
		if (v.outcome === null) {
			const key = foldCase(v.path);
			const targetKey = action.type === 'note.move' ? foldCase(v.to) : key;
			if (action.type === 'note.create' && plannedCreates.has(key)) {
				v.outcome = outcomeOf(action, 'rejected', t('why.pathTwice', v.path), 'duplicate');
			} else if (action.type === 'note.move' && plannedMoveSources.has(key)) {
				// Ohne `code`: dieselbe Notiz zweimal zu verschieben ist ein Fehler der Antwort.
				v.outcome = outcomeOf(action, 'rejected', t('why.sourceTwice', v.path));
			} else if ((action.type === 'note.move' || action.type === 'note.create') && plannedTargets.has(targetKey)) {
				v.outcome = outcomeOf(action, 'rejected', t('why.targetTwice', action.type === 'note.move' ? v.to : v.path), action.type === 'note.move' ? 'blocked' : undefined);
			} else if (!alreadyWritten.has(key) && !budgeted.has(key) && alreadyWritten.size + budgeted.size + 1 > ctx.team.maxWrites) {
				// 6. Schreiblimit (Notizen aus dem Lauf + in diesem Task budgetierte Notizen)
				v.outcome = outcomeOf(action, 'rejected', `write_limit: ${t('why.writeLimit', ctx.team.maxWrites)}`);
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

	// Beim Anwenden: nie etwas schreiben, das die Vorschau nicht so gezeigt hat (Namensrichtlinie geändert, Zustandsdatei verändert).
	if (ctx.expected !== undefined) {
		for (const v of validated) {
			if (v.outcome !== null) continue;
			const shown = ctx.expected.get(v.action);
			if (shown === undefined || JSON.stringify(shown) !== JSON.stringify(resolvedOf(v))) {
				v.outcome = { action: v.action, result: 'stale', reason: t('why.previewDiffers') };
			}
		}
	}

	// Konsistenz-Schwelle: > 50 % rejected/stale → Task-Fail, KEINE Aktion anwenden.
	// Ablehnungen mit `code` (Titel belegt oder doppelt, Verschieben am Stand des Vaults nicht möglich) zählen weder im Zähler noch im Nenner.
	// Beim Anwenden (`expected`) entfällt die Schwelle: sie misst die Güte einer Modellantwort, hier hat der Nutzer jede Aktion einzeln freigegeben,
	// und eine veraltete darf die frischen nicht mitreißen.
	if (ctx.expected === undefined && mostlyInvalid(validated.map((v) => v.outcome))) {
		taskFailed = true;
		for (const v of validated) {
			if (v.outcome === null) {
				v.outcome = outcomeOf(v.action, 'rejected', `consistency: ${t('why.consistency')}`);
			}
		}
	}
	return { validated, taskFailed, checked };
}

/** Phase 1 ohne Phase 2: was bestanden hat, ist `planned`; im Vault wird nichts verändert. */
export async function planActions(
	actions: Action[],
	ctx: ExecutorContext,
	vault: VaultPort,
): Promise<{ outcomes: ActionOutcome[]; taskFailed: boolean; paths: PlannedPaths }> {
	const { validated, taskFailed } = await checkActions(actions, ctx, vault);
	const written = new Set(ctx.planned?.written);
	const taken = new Set(ctx.planned?.taken);
	const movedAway = new Set(ctx.planned?.movedAway);
	const outcomes = validated.map((v): ActionOutcome => {
		if (v.outcome !== null) return v.outcome;
		const planned = { action: v.action, resolved: resolvedOf(v) };
		const unstorable = ctx.unstorable?.(planned) ?? null;
		if (unstorable !== null) return outcomeOf(v.action, 'rejected', unstorable);
		written.add(foldCase(v.path));
		if (v.action.type === 'note.create') taken.add(foldCase(v.path));
		if (v.action.type === 'note.move') { taken.add(foldCase(v.to)); movedAway.add(foldCase(v.path)); }
		return { ...planned, result: 'planned', reason: null };
	});
	return { outcomes, taskFailed, paths: { written, taken, movedAway } };
}

export async function executeActions(
	actions: Action[],
	ctx: ExecutorContext,
	vault: VaultPort,
): Promise<{ outcomes: ActionOutcome[]; writes: string[]; moves: { from: string; to: string }[]; taskFailed: boolean }> {
	const checked = await checkActions(actions, ctx, vault);
	const { validated } = checked;
	let { taskFailed } = checked;

	// Phase 2: anwenden.
	const outcomes: ActionOutcome[] = [];
	const writes: string[] = [];
	const moves: { from: string; to: string }[] = [];
	let staleAtWrite = false;
	for (const v of validated) {
		if (v.outcome !== null) {
			outcomes.push(v.outcome);
			continue;
		}
		try {
			// Pre-Image sichern, BEVOR geschrieben wird; eine Verschiebung hat ihren eigenen Haken (altes und neues Ziel).
			if (v.action.type === 'note.move') await ctx.preMove?.(v.path, v.to);
			else await ctx.preWrite?.(v.path);
			const written = await applyAction(v, ctx, vault, checked.checked.get(v.path));
			// Unter dem neuen Pfad liegt jetzt die verschobene Notiz: Ihr gesehener Stand wandert mit.
			if (v.action.type === 'note.move') {
				const moved = checked.checked.get(v.path);
				if (moved === undefined) checked.checked.delete(v.to); else checked.checked.set(v.to, { ...moved });
			}
			if (v.action.type === 'note.move') await ctx.postMove?.(v.path, v.to);
			else await ctx.postWrite?.(v.path, written);
			if (!writes.includes(v.path)) writes.push(v.path);
			if (v.action.type === 'note.move') moves.push({ from: v.path, to: v.to });
			outcomes.push({ action: v.action, result: 'applied', reason: null });
		} catch (e) {
			if (e instanceof StaleNoteError) {
				staleAtWrite = true;
				outcomes.push({ action: v.action, result: 'stale', reason: t('why.stale', v.path) });
				continue;
			}
			taskFailed = true;
			if (e instanceof WriteUnsavedError) {
				await ctx.postWrite?.(v.path, e.text);
				if (!writes.includes(v.path)) writes.push(v.path);
			}
			outcomes.push(outcomeOf(v.action, 'failed', `io: ${errorMessage(e)}`));
		}
	}
	// Wie bei der Prüfung: Ist der Schritt überwiegend veraltet, gilt er als gescheitert; was geschrieben ist, bleibt.
	if (staleAtWrite && ctx.expected === undefined && mostlyInvalid(outcomes)) taskFailed = true;
	return { outcomes, writes, moves, taskFailed };
}
