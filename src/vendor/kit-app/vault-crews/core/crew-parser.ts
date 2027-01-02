// vendored from obsidian-kit@0.178.1, src/apps/vault-crews/core/crew-parser.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Parser + Preflight-Validierung für Agent-/Team-Definitionen aus dem Vault.
 *  Grundsatz (Spec §2.1/§3.1): ALLE Fehler sammeln, zeilenverständlich melden
 *  (`<datei>: <feld>: <problem>`), und zwar BEVOR irgendein LLM-Call passiert. */
import { t } from '../../../kit/i18n';
import { noteName } from '../../../kit/rel-path';
import { checkFixedFolder, normalizeVaultPath } from './paths';
import { isDenied } from '../../../kit/path-guard';
import { foldCase } from '../../../kit/fold-case';
import { normalizeRelPath } from '../../../kit/rel-path';
import type { FmValue as KitFmValue } from '../../../kit/frontmatter';
import { rangeFor } from '../../../kit/sampling-profiles';
import { MIN_INTERVAL_MINUTES } from './heartbeat';
import { parseIntervalMinutes } from '../../../kit/time-text';
import { DESTINATIONS_FROM_MAX, VALUES_MAX } from './value-sources';
import { NO_DESTINATION } from './schemas';
import type {
	ActionType, AgentDef, CollectorId, Destination, LlmTaskDef, OutputSpec, RunLimits, TaskDef, TeamDef, ValueSource,
} from './types';
import { isPlainObject } from '../../../kit/settings_schema';

export type ParseResult<T> = { ok: true; value: T } | { ok: false; errors: string[] };

const COLLECTORS: CollectorId[] = ['vault.list', 'vault.read', 'tasknotes.query', 'input.notes'];
/** Obergrenze von `max_chars` bei `text.append` (wie der Standard von `section.write`); Standard 4000. */
const MAX_OUTPUT_CHARS = 16_000;
const TEXT_APPEND_DEFAULT_CHARS = 4000;
const NOTES_CREATE_DEFAULT_ITEMS = 5;
/** Obergrenze von `max_items` bei `notes.create` (wie `MAX_TRIAGE_ITEMS` der Triage). */
const NOTES_CREATE_MAX_ITEMS = 50;
/** Ein Feldname im festen Frontmatter: ein Wort ohne `:`, `#`, Anführungszeichen und Zeilenumbruch, damit die Zeile `<name>: <wert>` stimmt. */
const FRONTMATTER_KEY = /^[\p{L}\p{N}_][\p{L}\p{N}_ -]*$/u;
/** Aktionen, die Notizen anlegen, anhängen oder verschieben: eine Crew damit wartet ohne die Angabe `review` auf die Freigabe. */
const REVIEW_ACTIONS: ActionType[] = ['note.create', 'note.append', 'note.move'];
const ACTIONS: ActionType[] = ['frontmatter.patch', 'note.create', 'note.append', 'section.replace', 'note.move'];

/** Schlüssel, unter dem zwei `target`-Angaben als dieselbe Datei gelten: `normalizeVaultPath` (`./`, `//`, `\`, führendes `/`) und `foldCase`
 *  (Groß-/Kleinschreibung, NFC), wie das Dateisystem sie vergleicht. Die Platzhalter `{{…}}` bleiben unverändert, nur der Text
 *  dazwischen wird gefaltet. Ein Pfad, den die Normalisierung ablehnt (`..`), bleibt im Rohtext. */
function targetKey(target: string): string {
	let norm = target;
	try { norm = normalizeVaultPath(target); } catch { /* bleibt Rohtext */ }
	return norm.split(/(\{\{[a-z]+\}\})/).map((part, i) => (i % 2 === 1 ? part : foldCase(part))).join('');
}

/** Löst die Legacy-`output_schema:`-IDs auf ein OutputSpec auf. Einzige Stelle,
 *  an der triage-v1/briefing-v1 zu Familien werden. */
function resolveSchemaAlias(id: string): OutputSpec | null {
	switch (id) {
		case 'triage-v1': return { family: 'frontmatter.set', allowedKeys: '*', values: {}, addTo: [] };
		case 'briefing-v1': return { family: 'section.write', maxChars: 16_000, wording: 'briefing' };
		default: return null;
	}
}

/** `values:` an `frontmatter.set`: je Feld eine Wertemenge (`from: list|tags|notes`). Ein Feld muss in `allowed_keys` stehen. */
function parseValues(
	raw: unknown,
	feld: string,
	allowedKeys: string[],
	err: (feld: string, problem: string) => void,
	denylist: string[],
): Record<string, ValueSource> | null {
	if (raw === undefined) return {};
	if (!isPlainObject(raw)) { err(feld, t('crew.notMapping')); return null; }
	const out: Record<string, ValueSource> = {};
	let ok = true;
	for (const [key, entry] of Object.entries(raw)) {
		const f = `${feld}.${key}`;
		if (!allowedKeys.includes(key)) { err(f, t('crew.notInKeys', key, allowedKeys.join(', '))); ok = false; continue; }
		if (!isPlainObject(entry)) { err(`${f}.from`, t('crew.fromMissing')); ok = false; continue; }
		const from = entry.from;
		const stray = (names: string[]): void => {
			for (const n of names) if (entry[n] !== undefined) { err(`${f}.${n}`, t('crew.notForFrom', String(from))); ok = false; }
		};
		if (from === 'tags') {
			stray(['list', 'folder']);
			out[key] = { kind: 'tags' };
		} else if (from === 'list') {
			stray(['folder']);
			const list = entry.list;
			if (!Array.isArray(list) || list.length === 0 || !list.every((v): v is string => typeof v === 'string' && v.trim() !== '')) {
				err(`${f}.list`, t('crew.listMissing'));
				ok = false;
			} else if (list.length > VALUES_MAX) {
				err(`${f}.list`, t('crew.listTooLong', list.length, VALUES_MAX));
				ok = false;
			} else {
				out[key] = { kind: 'list', list: [...list] };
			}
		} else if (from === 'notes') {
			stray(['list']);
			const folder = typeof entry.folder === 'string' ? entry.folder.trim() : '';
			const rel = folder === '' ? null : normalizeRelPath(folder, { absolute: 'strip', allowEmpty: false });
			if (folder === '') {
				err(`${f}.folder`, t('crew.valuesFolderMissing'));
				ok = false;
			} else if (rel === null || !rel.ok || rel.path === '') {
				err(`${f}.folder`, t('crew.notAFolder', folder));
				ok = false;
			} else if (isDenied(`${rel.path}/x.md`, denylist)) {
				err(`${f}.folder`, t('crew.protected', rel.path));
				ok = false;
			} else {
				out[key] = { kind: 'notes', folder: rel.path };
			}
		} else {
			err(`${f}.from`, t('crew.expectedSources', show(from)));
			ok = false;
		}
	}
	return ok ? out : null;
}

/** `add_to:` an `frontmatter.set`: Felder, deren Wert zur vorhandenen Liste hinzukommt statt sie zu ersetzen. */
function parseAddTo(
	raw: unknown,
	feld: string,
	allowedKeys: string[],
	err: (feld: string, problem: string) => void,
): string[] | null {
	if (raw === undefined) return [];
	if (!Array.isArray(raw) || !raw.every((k): k is string => typeof k === 'string' && k.trim() !== '')) {
		err(feld, t('crew.notFieldList'));
		return null;
	}
	let ok = true;
	for (const k of raw) if (!allowedKeys.includes(k)) { err(feld, t('crew.notInKeys', k, allowedKeys.join(', '))); ok = false; }
	return ok ? [...raw] : null;
}

/** `output: { family: notes.create }`: fester Ordner (läuft durch `checkFixedFolder`), festes Frontmatter, optional der Name des Feldes für den Quell-Link. */
function parseNotesCreate(
	raw: Record<string, unknown>,
	feld: string,
	err: (feld: string, problem: string) => void,
	denylist: string[],
	writeScope: string[],
): OutputSpec | null {
	let ok = true;
	if (raw.allowed_keys !== undefined) { err(`${feld}.allowed_keys`, t('crew.onlyFrontmatterSet')); ok = false; }

	let folder = '';
	if (typeof raw.folder !== 'string' || raw.folder.trim() === '') {
		err(`${feld}.folder`, t('crew.notesFolderMissing'));
		ok = false;
	} else {
		const problem = checkFixedFolder(raw.folder, { writeScope }, denylist);
		if (problem !== null) { err(`${feld}.folder`, problem); ok = false; }
		else folder = normalizeVaultPath(raw.folder);
	}

	let maxItems = NOTES_CREATE_DEFAULT_ITEMS;
	if (raw.max_items !== undefined) {
		const m = raw.max_items;
		if (typeof m !== 'number' || !Number.isInteger(m) || m < 1 || m > NOTES_CREATE_MAX_ITEMS) {
			err(`${feld}.max_items`, t('crew.intRange', show(m), NOTES_CREATE_MAX_ITEMS));
			ok = false;
		} else {
			maxItems = m;
		}
	}

	const frontmatter: Record<string, KitFmValue> = {};
	if (raw.frontmatter !== undefined) {
		if (!isPlainObject(raw.frontmatter)) {
			err(`${feld}.frontmatter`, t('crew.frontmatterNotMapping'));
			ok = false;
		} else {
			for (const [key, value] of Object.entries(raw.frontmatter)) {
				const f = `${feld}.frontmatter.${key}`;
				if (!FRONTMATTER_KEY.test(key) || key !== key.trim()) {
					err(`${feld}.frontmatter`, t('crew.badFieldName', key));
					ok = false;
				} else if (typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
					frontmatter[key] = value;
				} else if (Array.isArray(value) && value.every((v): v is string => typeof v === 'string')) {
					frontmatter[key] = [...value];
				} else {
					err(f, t('crew.badFieldValue', show(value)));
					ok = false;
				}
			}
		}
	}

	let linkSource: string | null = null;
	if (raw.link_source !== undefined) {
		const l = raw.link_source;
		if (typeof l !== 'string' || !FRONTMATTER_KEY.test(l) || l !== l.trim()) {
			err(`${feld}.link_source`, t('crew.linkSource', show(l)));
			ok = false;
		} else if (Object.hasOwn(frontmatter, l)) {
			err(`${feld}.link_source`, t('crew.linkSourceTaken', l));
			ok = false;
		} else {
			linkSource = l;
		}
	}
	return ok ? { family: 'notes.create', folder, maxItems, frontmatter, linkSource } : null;
}

/** Ein einzeiliger Hinweistext (`when`) einer Zielliste: höchstens 200 Zeichen, damit eine Zeile im Prompt eine Zeile bleibt. */
const WHEN_MAX_CHARS = 200;

/** `destinations:` an `note.file`: eine Liste von `{ folder, when? }`. Jeder Ordner ist ein fester Ordner (`checkFixedFolder`, ohne Platzhalter), `none` ist
 *  reserviert, zwei Einträge für denselben Ordner (gefaltet) sind ein Fehler. */
function parseDestinations(
	raw: unknown,
	feld: string,
	err: (feld: string, problem: string) => void,
	writeScope: string[],
	denylist: string[],
): Destination[] | null {
	if (raw === undefined) return [];
	if (!Array.isArray(raw)) { err(feld, t('crew.destNotList')); return null; }
	if (raw.length > DESTINATIONS_FROM_MAX) { err(feld, t('crew.destTooMany', raw.length, DESTINATIONS_FROM_MAX)); return null; }
	const out: Destination[] = [];
	const seen = new Set<string>();
	let ok = true;
	const entries: unknown[] = raw;
	for (let i = 0; i < entries.length; i++) {
		const e: unknown = entries[i];
		const f = `${feld}[${i}]`;
		if (!isPlainObject(e)) { err(f, t('crew.destNotObject')); ok = false; continue; }
		const unknown = Object.keys(e).filter((k) => k !== 'folder' && k !== 'when');
		if (unknown.length > 0) { err(f, t('crew.destUnknown', unknown.join("', '"))); ok = false; continue; }
		if (typeof e.folder !== 'string' || e.folder.trim() === '') { err(`${f}.folder`, t('crew.destFolderMissing')); ok = false; continue; }
		if (e.folder.includes('{{')) { err(`${f}.folder`, t('crew.destPlaceholder', e.folder)); ok = false; continue; }
		const problem = checkFixedFolder(e.folder, { writeScope }, denylist);
		if (problem !== null) { err(`${f}.folder`, problem); ok = false; continue; }
		const folder = normalizeVaultPath(e.folder);
		if (foldCase(folder) === NO_DESTINATION) {
			err(`${f}.folder`, t('crew.destReserved', folder, NO_DESTINATION));
			ok = false;
			continue;
		}
		if (seen.has(foldCase(folder))) { err(`${f}.folder`, t('crew.destTwice', folder)); ok = false; continue; }
		seen.add(foldCase(folder));
		let when: string | null = null;
		if (e.when !== undefined) {
			const w = typeof e.when === 'string' ? e.when.trim() : '';
			if (w === '' || /[\r\n]/.test(w) || w.length > WHEN_MAX_CHARS) {
				err(`${f}.when`, t('crew.destWhen', show(e.when), WHEN_MAX_CHARS));
				ok = false;
				continue;
			}
			when = w;
		}
		out.push({ folder, when });
	}
	return ok ? out : null;
}

/** `output: { family: note.file }`: feste Zielordner und/oder ein Ordner, dessen Unterordner zur Laufzeit dazukommen. */
function parseNoteFile(
	raw: Record<string, unknown>,
	feld: string,
	err: (feld: string, problem: string) => void,
	denylist: string[],
	writeScope: string[],
): OutputSpec | null {
	let ok = true;
	const destinations = parseDestinations(raw.destinations, `${feld}.destinations`, err, writeScope, denylist);
	if (destinations === null) ok = false;
	let destinationsFrom: string | null = null;
	if (raw.destinations_from !== undefined) {
		const d = raw.destinations_from;
		let norm: string | null = null;
		if (typeof d === 'string') { try { norm = normalizeVaultPath(d); } catch { /* bleibt null */ } }
		if (norm === null || norm === '' || norm.includes('*') || norm.includes('{{')) {
			err(`${feld}.destinations_from`, t('crew.destFrom', show(d)));
			ok = false;
		} else if (isDenied(`${norm}/x.md`, denylist)) {
			err(`${feld}.destinations_from`, t('crew.protected', norm));
			ok = false;
		} else {
			destinationsFrom = norm;
		}
	}
	if (ok && (destinations?.length ?? 0) === 0 && destinationsFrom === null) {
		err(`${feld}.destinations`, t('crew.destNone'));
		ok = false;
	}
	if (raw.allowed_keys !== undefined) { err(`${feld}.allowed_keys`, t('crew.onlyFrontmatterSet')); ok = false; }
	return ok && destinations !== null ? { family: 'note.file', destinations, destinationsFrom } : null;
}

/** Parst den neuen `output:`-Block einer llm-Task auf ein OutputSpec. */
function parseOutputBlock(
	raw: unknown,
	feld: string,
	err: (feld: string, problem: string) => void,
	denylist: string[],
	writeScope: string[],
): OutputSpec | null {
	if (!isPlainObject(raw)) { err(feld, t('crew.outputNotObject')); return null; }
	const family = raw.family;
	if (family === 'frontmatter.set') {
		if (!Array.isArray(raw.allowed_keys) || raw.allowed_keys.length === 0) {
			err(`${feld}.allowed_keys`, t('crew.keysMissing'));
			return null;
		}
		const keys = raw.allowed_keys.filter((k): k is string => typeof k === 'string');
		if (keys.length !== raw.allowed_keys.length) { err(`${feld}.allowed_keys`, t('crew.keysNonString')); return null; }
		const values = parseValues(raw.values, `${feld}.values`, keys, err, denylist);
		const addTo = parseAddTo(raw.add_to, `${feld}.add_to`, keys, err);
		return values === null || addTo === null ? null : { family: 'frontmatter.set', allowedKeys: keys, values, addTo };
	}
	if ((family === 'section.write' || family === 'text.append' || family === 'notes.create' || family === 'note.file') && (raw.values !== undefined || raw.add_to !== undefined)) {
		err(`${feld}.${raw.values !== undefined ? 'values' : 'add_to'}`, t('crew.onlyFrontmatterSet'));
		return null;
	}
	if (family === 'section.write') {
		if (raw.allowed_keys !== undefined) { err(`${feld}.allowed_keys`, t('crew.onlyFrontmatterSet')); return null; }
		const maxChars = typeof raw.max_chars === 'number' && raw.max_chars > 0 ? raw.max_chars : 16_000;
		return { family: 'section.write', maxChars, wording: 'neutral' };
	}
	if (family === 'text.append') {
		if (raw.allowed_keys !== undefined) { err(`${feld}.allowed_keys`, t('crew.onlyFrontmatterSet')); return null; }
		let ok = true;
		let maxChars = TEXT_APPEND_DEFAULT_CHARS;
		if (raw.max_chars !== undefined) {
			const m = raw.max_chars;
			if (typeof m !== 'number' || !Number.isInteger(m) || m < 1 || m > MAX_OUTPUT_CHARS) {
				err(`${feld}.max_chars`, t('crew.intRange', show(m), MAX_OUTPUT_CHARS));
				ok = false;
			} else {
				maxChars = m;
			}
		}
		let heading: string | null = null;
		if (raw.heading !== undefined) {
			const h = typeof raw.heading === 'string' ? raw.heading.trim() : '';
			if (h === '' || /[\r\n]/.test(h)) {
				err(`${feld}.heading`, t('crew.headingSingle', show(raw.heading)));
				ok = false;
			} else if (h.startsWith('#')) {
				err(`${feld}.heading`, t('crew.headingHash', show(raw.heading)));
				ok = false;
			} else {
				heading = h;
			}
		}
		return ok ? { family: 'text.append', maxChars, heading } : null;
	}
	if (family === 'notes.create') return parseNotesCreate(raw, feld, err, denylist, writeScope);
	if (family === 'note.file') return parseNoteFile(raw, feld, err, denylist, writeScope);
	err(`${feld}.family`, t('crew.family', show(family)));
	return null;
}

export function parseAgentDef(path: string, fm: Record<string, unknown> | null, body: string): ParseResult<AgentDef> {
	const errors: string[] = [];
	const err = (feld: string, problem: string): void => { errors.push(`${path}: ${feld}: ${problem}`); };
	if (fm === null) {
		return { ok: false, errors: [t('crew.noFrontmatter', path, 'agent')] };
	}
	if (fm['crew-kind'] !== 'agent') err('crew-kind', t('crew.expected', show(fm['crew-kind']), 'agent'));
	const name = typeof fm.name === 'string' && fm.name.trim() !== '' ? fm.name.trim() : null;
	if (name === null) err('name', t('crew.nameString'));
	const systemPrompt = body.trim();
	if (systemPrompt === '') err('systemPrompt', t('crew.bodyEmpty'));

	const model = typeof fm.model === 'string' && fm.model.trim() !== '' ? fm.model.trim() : null;
	// Zahlenfelder der Persona: Typ und Spanne aus dem Kit (`rangeFor`, wie `validateOverride`); ein falscher Wert ist ein Fehler mit Feldname, kein stilles Weglassen.
	const numberField = (field: 'temperature' | 'max_tokens'): number | undefined => {
		const raw = fm[field];
		if (raw === undefined) return undefined;
		const r = rangeFor(field);
		if (typeof raw === 'number' && Number.isFinite(raw) && raw >= r.min && raw <= r.max && (!r.int || Number.isInteger(raw))) return raw;
		err(field, r.int ? t('crew.intFrom', show(raw), r.min) : t('crew.numberInt', show(raw), r.min, r.max));
		return undefined;
	};
	const temperature = numberField('temperature');
	const ownMaxTokens = numberField('max_tokens');
	const maxTokens = ownMaxTokens ?? 2048;
	// Zufallsstartwert: eine ganze Zahl ab 0 (die Spanne des Kits, `RANGES.seed`). Fehlt das Feld, gibt es keinen; alles andere ist ein Fehler, kein stilles Weglassen.
	const agentSeed = fm.seed;
	if (agentSeed !== undefined && !(typeof agentSeed === 'number' && Number.isSafeInteger(agentSeed) && agentSeed >= 0)) {
		err('seed', t('crew.intFrom', show(agentSeed), 0));
	}
	const thinkingRaw = fm.thinking;
	const thinking = thinkingRaw === 'on' || thinkingRaw === 'off' || thinkingRaw === 'auto' ? thinkingRaw : 'auto';
	if (thinkingRaw !== undefined && thinking !== thinkingRaw) err('thinking', t('crew.thinking', show(thinkingRaw)));

	if (errors.length > 0) return { ok: false, errors };
	return {
		ok: true,
		value: {
			id: noteName(path), name: name ?? '', model, ...(temperature !== undefined ? { temperature } : {}),
			...(typeof agentSeed === 'number' ? { seed: agentSeed } : {}),
			maxTokens, thinking, systemPrompt, ...(ownMaxTokens !== undefined ? { maxTokensSet: true as const } : {}),
		},
	};
}

/** Nimmt die Crew übergebene Notizen an (Collector `input.notes`)? */
export function acceptsNotes(team: Pick<TeamDef, 'tasks'>): boolean {
	return team.tasks.some((t) => t.kind === 'collector' && t.collector === 'input.notes');
}

export interface TeamParseOpts { knownAgents: string[]; maxima: RunLimits; denylist: string[]; }

export function parseTeamDef(path: string, fm: Record<string, unknown> | null, opts: TeamParseOpts): ParseResult<TeamDef> {
	const errors: string[] = [];
	const err = (feld: string, problem: string): void => { errors.push(`${path}: ${feld}: ${problem}`); };
	if (fm === null) {
		return { ok: false, errors: [t('crew.noFrontmatter', path, 'team')] };
	}
	if (fm['crew-kind'] !== 'team') err('crew-kind', t('crew.expected', show(fm['crew-kind']), 'team'));
	const name = typeof fm.name === 'string' && fm.name.trim() !== '' ? fm.name.trim() : null;
	if (name === null) err('name', t('crew.emptyField'));
	if (fm.version !== 1) err('version', t('crew.version', show(fm.version)));
	const trigger = fm.trigger === 'interval' ? 'interval' : 'manual';
	let intervalMinutes: number | null = null;
	if (fm.trigger === 'interval') {
		intervalMinutes = parseIntervalMinutes(fm.interval, MIN_INTERVAL_MINUTES);
		if (intervalMinutes === null) err('interval', t('crew.interval', show(fm.interval), MIN_INTERVAL_MINUTES));
	} else if (fm.trigger !== 'manual') {
		err('trigger', t('crew.trigger', show(fm.trigger)));
	}
	const description = typeof fm.description === 'string' ? fm.description : '';

	const limits = isPlainObject(fm.limits) ? fm.limits : {};
	let maxWrites = typeof limits.max_writes === 'number' ? limits.max_writes : opts.maxima.maxWrites;
	if (maxWrites > opts.maxima.maxWrites) {
		err('limits.max_writes', t('crew.maxWritesOver', maxWrites, opts.maxima.maxWrites));
		maxWrites = opts.maxima.maxWrites;
	}
	if (maxWrites < 0) err('limits.max_writes', t('crew.maxWritesNegative', maxWrites));

	const writeScope: string[] = [];
	if (!Array.isArray(fm.write_scope) || fm.write_scope.length === 0) {
		err('write_scope', t('crew.scopeEmpty'));
	} else {
		for (const g of fm.write_scope) {
			if (typeof g !== 'string' || g.trim() === '') { err('write_scope', t('crew.scopeEntry', show(g))); continue; }
			const raw = g.trim();
			// Ein `..`-Segment (auch mit Leerraum drumherum, auch mit `\` als Trenner) gehört in keinen write_scope: es
			// führt aus dem Vault hinaus oder an der Denylist vorbei, ein NUL-Byte ebenso. Vor der Denylist, damit die Meldung die Ursache nennt.
			const rel = normalizeRelPath(raw, { absolute: 'strip', allowEmpty: true });
			if (!rel.ok) {
				if (rel.problem === 'traversal') err('write_scope', t('crew.scopeTraversal', raw));
				else if (rel.problem === 'nul') err('write_scope', t('crew.scopeNul', raw.replaceAll('\0', '\\0')));
				else err('write_scope', t('crew.scopeEntry', show(g)));
				continue;
			}
			// Ein Eintrag, der zur Vault-Wurzel würde (`.`, `./`, `/`), meinte als Schreibgrenze den ganzen Vault: Definitionsfehler.
			if (rel.path === '') { err('write_scope', t('crew.scopeEntry', show(g))); continue; }
			// Gespeichert und geprüft wird die normalisierte Form (wie `normalizeVaultPath` den Pfad der Aktion): sonst trifft
			// `./a/**` oder `a\b/**` zur Laufzeit nie. Der Schutz der Denylist ändert das nicht, `isDenied` liest jede Schreibweise selbst.
			const glob = rel.path;
			// Whitelist darf die Denylist nicht anfassen: ein Scope, dessen Wurzel in einem
			// Denylist-Bereich liegt, ist immer ein Definitionsfehler.
			const root = glob.split('*')[0] ?? glob;
			if (isDenied(`${root.replace(/\/$/, '')}/x`, opts.denylist) || isDenied(root, opts.denylist)) {
				err('write_scope', t('crew.protected', glob));
				continue;
			}
			// Ein führender Trenner ist ein absoluter Pfad, `write_scope` ist vault-relativ: eine andere Absicht als `abs/**`, die
			// still umzudeuten gäbe Schreibrecht an einer Stelle, die der Autor nicht meinte. Nach der Denylist, die `/_crews/**` weiter benennt.
			if (/^[\\/]/.test(raw)) {
				err('write_scope', t('crew.scopeAbsolute', raw));
				continue;
			}
			// Ein Ordner-Ende (`a/`, `a/**/`, `a/.`) traf als Rohglob nie einen Pfad (Pfade enden nicht auf `/`); die Normalisierung
			// ließe es fallen und gäbe dem Eintrag Wirkung. Sie gibt nie mehr Schreibrecht, als der Wortlaut hatte: Definitionsfehler.
			const last = (raw.split(/[\\/]/).pop() ?? '').trim();
			if (last === '' || last === '.') {
				err('write_scope', t('crew.scopeSlash', raw));
				continue;
			}
			writeScope.push(glob);
		}
	}

	const tasks: TaskDef[] = [];
	if (!Array.isArray(fm.tasks) || fm.tasks.length === 0) {
		err('tasks', t('crew.tasksEmpty'));
	} else {
		const seenIds = new Set<string>();
		const rawTasks: unknown[] = fm.tasks;
		for (let i = 0; i < rawTasks.length; i++) {
			const raw: unknown = rawTasks[i];
			const label = `tasks[${i}]`;
			if (!isPlainObject(raw)) { err(label, t('crew.taskNotObject')); continue; }
			const id = typeof raw.id === 'string' && raw.id.trim() !== '' ? raw.id.trim() : null;
			if (id === null) { err(`${label}.id`, t('crew.emptyField')); continue; }
			if (seenIds.has(id)) err(`${label}.id`, t('crew.duplicateId', id));
			// Eine Verschiebung ändert den Pfad der Notiz: jeder spätere Schritt fände sie nicht mehr. Der Schritt mit note.move steht deshalb ganz am Ende.
			const mover = tasks.find((t) => t.kind === 'actions' && t.allowedActions.includes('note.move'));
			if (mover !== undefined) err(label, t('crew.moveLast', mover.id));
			const inputs = parseInputs(raw, `${label}.inputs`, seenIds, err);
			switch (raw.kind) {
				case 'collector': {
					const collector = COLLECTORS.includes(raw.collector as CollectorId) ? (raw.collector as CollectorId) : null;
					if (collector === null) { err(`${label}.collector`, t('crew.collector', show(raw.collector), COLLECTORS.join('|'))); break; }
					if (collector === 'input.notes') {
						const prior = tasks.find((t) => t.kind === 'collector' && t.collector === 'input.notes');
						if (prior !== undefined) err(`${label}.collector`, t('crew.oneInput', prior.id));
						if (fm.trigger === 'interval') err(`${label}.collector`, t('crew.inputInterval'));
					}
					tasks.push({ id, kind: 'collector', collector, params: isPlainObject(raw.params) ? raw.params : {} });
					break;
				}
				case 'llm': {
					const agent = typeof raw.agent === 'string' ? raw.agent : '';
					if (!opts.knownAgents.includes(agent)) err(`${label}.agent`, t('crew.unknownAgent', agent, opts.knownAgents.join(', ') || '—'));
					const instruction = typeof raw.instruction === 'string' && raw.instruction.trim() !== '' ? raw.instruction.trim() : null;
					if (instruction === null) err(`${label}.instruction`, t('crew.emptyField'));
					const hasBlock = raw.output !== undefined;
					const hasLegacy = raw.output_schema !== undefined;
					let output: OutputSpec | null = null;
					if (hasBlock && hasLegacy) {
						err(`${label}.output`, t('crew.outputBoth'));
					} else if (hasBlock) {
						output = parseOutputBlock(raw.output, `${label}.output`, err, opts.denylist, writeScope);
					} else if (hasLegacy) {
						output = resolveSchemaAlias(typeof raw.output_schema === 'string' ? raw.output_schema : '');
						if (output === null) err(`${label}.output_schema`, t('crew.expectedSchema', show(raw.output_schema)));
					} else {
						err(`${label}.output`, t('crew.outputMissing'));
					}
					const onError = raw.on_error === 'skip' ? 'skip' : 'abort';
					if (raw.on_error !== undefined && raw.on_error !== 'skip' && raw.on_error !== 'abort') err(`${label}.on_error`, t('crew.onError', show(raw.on_error)));
					if (raw.per_note !== undefined && typeof raw.per_note !== 'boolean') err(`${label}.per_note`, t('crew.bool', show(raw.per_note)));
					const perNote = raw.per_note === true;
					if (output?.family === 'notes.create' && output.linkSource !== null && !perNote) {
						err(`${label}.output.link_source`, t('crew.linkSourcePerNote'));
					}
					const def: LlmTaskDef = { id, kind: 'llm', agent, inputs, instruction: instruction ?? '', output: output ?? { family: 'frontmatter.set', allowedKeys: '*', values: {}, addTo: [] }, onError, perNote };
					tasks.push(def);
					break;
				}
				case 'actions': {
					const allowedActions: ActionType[] = [];
					if (!Array.isArray(raw.allowed_actions) || raw.allowed_actions.length === 0) {
						err(`${label}.allowed_actions`, t('crew.emptyField'));
					} else {
						for (const a of raw.allowed_actions) {
							if (ACTIONS.includes(a as ActionType)) allowedActions.push(a as ActionType);
							else err(`${label}.allowed_actions`, t('crew.action', show(a), ACTIONS.join('|')));
						}
					}
					const allowedKeys = Array.isArray(raw.allowed_keys) ? raw.allowed_keys.filter((k): k is string => typeof k === 'string') : null;
					const target = typeof raw.target === 'string' && raw.target.trim() !== '' ? raw.target.trim() : null;
					if (raw.create_if_missing !== undefined && typeof raw.create_if_missing !== 'boolean') {
						err(`${label}.create_if_missing`, t('crew.bool', show(raw.create_if_missing)));
					}
					const createIfMissing = raw.create_if_missing === true;
					for (const m of inputs.map((i) => tasks.find((t) => t.id === i))) {
						if (m?.kind === 'llm' && m.output.family === 'notes.create' && !allowedActions.includes('note.create')) {
							err(`${label}.allowed_actions`, t('crew.needsCreate', m.id));
						}
						if (m?.kind === 'llm' && m.output.family === 'note.file' && !allowedActions.includes('note.move')) {
							err(`${label}.allowed_actions`, t('crew.needsMove', m.id));
						}
					}
					if (target !== null && target.includes('{{input}}')) {
						const models = inputs.map((i) => tasks.find((t) => t.id === i)).filter((t): t is LlmTaskDef => t?.kind === 'llm');
						if (models.length === 0 || models.some((m) => !m.perNote)) {
							err(`${label}.target`, t('crew.inputTarget'));
						}
					}
					if (target !== null && allowedActions.includes('section.replace')) {
						const other = tasks.find((t) => t.kind === 'actions' && t.target !== null && targetKey(t.target) === targetKey(target) && t.allowedActions.includes('section.replace'));
						if (other !== undefined) {
							err(`${label}.target`, t('crew.targetTwice', target, other.id));
						}
					}
					tasks.push({ id, kind: 'actions', inputs, allowedActions, allowedKeys, target, createIfMissing });
					break;
				}
				default:
					err(`${label}.kind`, t('crew.kind', show(raw.kind)));
			}
			seenIds.add(id);
		}
	}

	// `review`: Vorschau vor dem Schreiben. Fehlt das Feld, gilt sie für jede Crew, die Notizen anlegen, anhängen oder verschieben darf.
	if (fm.review !== undefined && typeof fm.review !== 'boolean') err('review', t('crew.reviewValue', show(fm.review)));
	const review = typeof fm.review === 'boolean'
		? fm.review
		: tasks.some((t) => t.kind === 'actions' && t.allowedActions.some((a) => REVIEW_ACTIONS.includes(a)));

	if (errors.length > 0) return { ok: false, errors };
	return {
		ok: true,
		value: {
			id: noteName(path), name: name ?? '', version: 1, description,
			trigger, ...(intervalMinutes !== null ? { intervalMinutes } : {}), maxWrites, writeScope, tasks, review, sourcePath: path,
		},
	};
}

function parseInputs(
	raw: Record<string, unknown>,
	feld: string,
	earlierIds: Set<string>,
	err: (feld: string, problem: string) => void,
): string[] {
	if (raw.inputs === undefined) return [];
	if (!Array.isArray(raw.inputs)) { err(feld, t('crew.notAList')); return []; }
	const out: string[] = [];
	for (const ref of raw.inputs) {
		if (typeof ref !== 'string') { err(feld, t('crew.badRef', show(ref))); continue; }
		if (!earlierIds.has(ref)) { err(feld, t('crew.laterRef', ref)); continue; }
		out.push(ref);
	}
	return out;
}

/** Sichere Darstellung eines unknown-Werts in Fehlermeldungen (no-base-to-string). */
function show(v: unknown): string {
	return typeof v === 'string' ? v : JSON.stringify(v) ?? 'undefined';
}

