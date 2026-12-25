// vendored from obsidian-kit@0.169.0, src/apps/vault-crews/core/schemas.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Eingebaute, versionierte Output-Schemata (Spec §3.4): bewusst KEINE user-definierbare
 *  Schema-DSL in V1 und kein Ajv (eval-Compile). Jedes Schema validiert das LLM-JSON UND
 *  erzeugt daraus die deterministische Aktionsliste — ein einziger Übergabepunkt.
 *  Quellbindung macht Pfad-Halluzination strukturell unmöglich; Slug-Rück-Mapping passiert
 *  HIER (der Executor kennt keine SlugTables, Skelett-ExecutorContext). */
import { t } from '../../../kit/i18n';
import { serializeFrontmatter, wikilinkOf } from '../../../kit/frontmatter';
import { expandTarget } from './paths';
import type { Action, CollectedFile, Destination, FmValue, FrontmatterPatchAction, NoteCreateAction, NoteMoveAction, OutputSpec, SchemaId, SlugTableData } from './types';
import { isPlainObject } from '../../../kit/settings_schema';
import { normalizeModelChars } from '../../../kit/llm-answer';
import { baseName } from '../../../kit/rel-path';
import { isInFolder } from '../../../kit/folder-scope';

export interface SchemaDef {
	/** Familien-/Alias-Kennung (extern nicht gelesen; rein zur Selbstbeschreibung). */
	id: string;
	/** 'json': Modell antwortet mit einem ```json-Block, validate() bekommt das geparste Objekt.
	 *  'text': Modell antwortet mit rohem Text (kein JSON-Wrapping) — validate() bekommt den
	 *  bereits extrahierten String. JSON-Wrapping bietet für ein einzelnes Freitext-Feld keinen
	 *  Validierungsgewinn und ist genau der Anlass für den briefing-v1-Bug (Spec-Notiz unten). */
	outputFormat: 'json' | 'text';
	/** "So antwortest du"-Zeile für den System-Prompt — pro Schema, nicht mehr hartkodiert. */
	promptContract: string;
	/** One-Shot-Minimalbeispiel für den Prompt — bei kleinen Modellen wirksamer als Schema-Prosa. */
	outputExample: string;
	/** Die Rahmenzeilen des Prompts bleiben deutsch, unabhängig von der Sprache (Wortlaut von briefing-v1, Golden-Test). */
	germanFrame?: boolean;
	validate(
		json: unknown,
		sources: CollectedFile[],
		slugTables: Record<string, SlugTableData>,
		target: string | null,
	): { ok: true; actions: Action[] } | { ok: false; errors: string[] };
}

const MAX_TRIAGE_ITEMS = 50;

// JSON-Antworten kommen unverändert an (`restoreContent: 'json'`). Neuer Text (Titel, Text, Tags, Werte) wird hier gesäubert: gpt-oss streut
// geschützte Bindestriche (U+2011) und schmale Leerzeichen (U+202F) ein. Was auf Vorhandenes zeigt, bleibt wie geschrieben, wenn es so existiert.
const reference = (raw: string, known: ReadonlySet<string>): string => (known.has(raw) ? raw : normalizeModelChars(raw));
const newText = (value: unknown): unknown => (typeof value === 'string' ? normalizeModelChars(value) : value);

/** `addTo`: Felder, deren Wert zur vorhandenen Liste hinzukommt (Aktion `add`) statt sie zu ersetzen (`set`); ein Einzelwert gilt als
 *  einelementige Liste. Die Wertemenge (`slugTables`) prüft in beiden Fällen jedes Element: ein Tag, den es im Vault nicht gibt, ist ein Fehler. */
export function makeFrontmatterSet(allowedKeys: string[] | '*', addTo: string[] = []): SchemaDef {
	return {
		id: 'frontmatter.set',
		outputFormat: 'json',
		// Getter: `BUILTIN_SCHEMAS` entsteht beim Laden des Moduls, die Sprache steht erst beim Lauf fest.
		get promptContract() { return t('prompt.jsonOnly'); },
		get outputExample() { return t('prompt.triageExample'); },
		validate(json, sources, slugTables, _target) {
			const errors: string[] = [];
			if (!isPlainObject(json) || !Array.isArray(json.items)) {
				return { ok: false, errors: [`items: ${t('val.missingList')}`] };
			}
			const items: unknown[] = json.items;
			if (items.length > MAX_TRIAGE_ITEMS) errors.push(`items: ${t('val.overMax', items.length, MAX_TRIAGE_ITEMS)}`);
			const knownPaths = new Set(sources.map((s) => s.path));
			const actions: FrontmatterPatchAction[] = [];
			for (let i = 0; i < items.length; i++) {
				const item: unknown = items[i];
				if (!isPlainObject(item)) { errors.push(`items[${i}]: ${t('val.notObject')}`); continue; }
				const path = typeof item.path === 'string' ? reference(item.path, knownPaths) : null;
				if (path === null) { errors.push(`items[${i}].path: ${t('val.missing')}`); continue; }
				if (!knownPaths.has(path)) {
					errors.push(`items[${i}].path: ${t('val.notInSources', path)}`);
					continue;
				}
				if (!isPlainObject(item.set)) { errors.push(`items[${i}].set: ${t('val.missingObject')}`); continue; }
				const set: Record<string, FmValue> = {};
				const add: Record<string, (string | number)[]> = {};
				for (const [rawKey, value] of Object.entries(item.set)) {
					const key = allowedKeys === '*' ? normalizeModelChars(rawKey) : reference(rawKey, new Set(allowedKeys));
					const table = Object.hasOwn(slugTables, key) ? slugTables[key] : undefined;
					// Ein Wert aus der Wertemenge zeigt auf Vorhandenes: er bleibt, auch mit U+2011 im Namen.
					const known = table ? new Set(Object.keys(table.fromSlug)) : null;
					const clean = known ? (v: unknown): unknown => (typeof v === 'string' ? reference(v, known) : v) : newText;
					const rawValue: unknown = Array.isArray(value) ? value.map(clean) : clean(value);
					if (allowedKeys !== '*' && !allowedKeys.includes(key)) {
						errors.push(`items[${i}].set.${key}: ${t('val.keyNotAllowed', allowedKeys.join(', '))}`);
						continue;
					}
					const adding = addTo.includes(key);
					if (Array.isArray(rawValue)) {
						const list: (string | number)[] = [];
						let bad = false;
						for (const el of rawValue) {
							if (table) {
								if (typeof el !== 'string' || !Object.hasOwn(table.fromSlug, el)) {
									errors.push(`items[${i}].set.${key}: ${t('val.notAllowedValue', String(el), Object.keys(table.fromSlug).sort().join(', '))}`);
									bad = true;
									break;
								}
								list.push(el);
							} else if (typeof el === 'string' || typeof el === 'number') {
								list.push(el);
							} else {
								errors.push(`items[${i}].set.${key}: ${t('val.badElement', String(el))}`);
								bad = true;
								break;
							}
						}
						if (!bad) { if (adding) add[key] = list; else set[key] = list; }
						continue;
					}
					if (table) {
						if (typeof rawValue !== 'string' || !Object.hasOwn(table.fromSlug, rawValue)) {
							errors.push(`items[${i}].set.${key}: ${t('val.notAllowedValue', String(rawValue), Object.keys(table.fromSlug).sort().join(', '))}`);
							continue;
						}
						if (adding) add[key] = [rawValue]; else set[key] = rawValue;
						continue;
					}
					if (adding) {
						if (typeof rawValue === 'string' || typeof rawValue === 'number') add[key] = [rawValue];
						else errors.push(`items[${i}].set.${key}: ${t('val.badAddType')}`);
						continue;
					}
					if (typeof rawValue === 'string' || typeof rawValue === 'number' || rawValue === null) {
						set[key] = rawValue;
					} else {
						errors.push(`items[${i}].set.${key}: ${t('val.badType')}`);
					}
				}
				actions.push({ type: 'frontmatter.patch', path, set, remove: [], ...(Object.keys(add).length > 0 ? { add } : {}) });
			}
			if (errors.length > 0) return { ok: false, errors };
			return { ok: true, actions };
		},
	};
}

const BRIEFING_CONTRACT = 'Antworte ausschließlich mit dem fertigen Briefing als Markdown-Text — kein JSON, keine Code-Fence, keine Erklärungen davor oder danach.';

/** Der Text, den ein Modell als reinen Markdown-Text liefert (Denkblöcke und Zaun entfernt der Output-Validator vorher): nicht leer,
 *  höchstens `maxChars`. Gibt die Fehler zurück; `text` ist dann nicht zu verwenden. */
function checkMarkdown(text: unknown, maxChars: number, target: string | null, action: string): string[] {
	const errors: string[] = [];
	if (typeof text !== 'string' || text.trim().length === 0) {
		errors.push(`markdown: ${t('val.empty')}`);
	} else if (text.length > maxChars) {
		errors.push(`markdown: ${t('val.tooLong', text.length, maxChars)}`);
	}
	if (target === null) errors.push(`target: ${t('val.noTarget', action)}`);
	return errors;
}

/** `wording: 'briefing'` ist der Wortlaut von `briefing-v1`; der daily-briefing-Golden-Test prüft ihn byte-genau über den promptHash
 *  (promptContract + outputExample). `neutral` gilt für jede Crew, die `section.write` über `output:` wählt. */
export function makeSectionWrite(maxChars: number, wording: 'briefing' | 'neutral'): SchemaDef {
	return {
		id: 'section.write',
		outputFormat: 'text',
		get promptContract() { return wording === 'briefing' ? BRIEFING_CONTRACT : t('prompt.sectionContract'); },
		get outputExample() {
			return wording === 'briefing' ? '## Heute fällig\n- Beispiel-Aufgabe\n\n## Überfällig\n- …\n\n## Eine nächste Handlung\n- …' : t('prompt.markdownExample');
		},
		...(wording === 'briefing' ? { germanFrame: true } : {}),
		validate(json, _sources, _slugTables, target) {
			const text = json;
			const errors = checkMarkdown(text, maxChars, target, 'section.write');
			if (errors.length > 0 || typeof text !== 'string' || target === null) return { ok: false, errors };
			return { ok: true, actions: [{ type: 'section.replace', path: target, content: text.trim() }] };
		},
	};
}

/** Hängt den Text des Modells an die Zielnotiz an (`note.append`), unter `heading`, wenn gesetzt. */
export function makeTextAppend(maxChars: number, heading: string | null): SchemaDef {
	return {
		id: 'text.append',
		outputFormat: 'text',
		get promptContract() { return t('prompt.appendContract'); },
		get outputExample() { return t('prompt.markdownExample'); },
		validate(json, _sources, _slugTables, target) {
			const text = json;
			const errors = checkMarkdown(text, maxChars, target, 'text.append');
			if (errors.length > 0 || typeof text !== 'string' || target === null) return { ok: false, errors };
			return { ok: true, actions: [{ type: 'note.append', path: target, heading, content: text.trim() }] };
		},
	};
}

/** Was ein Schema zur Laufzeit wissen muss und das Crew-Datei nicht festlegt: der Zeitpunkt des Aufrufs (für `{{today}}`), die Notiz, die
 *  ein `per_note`-Aufruf gerade bearbeitet (`null` ohne `per_note`), und die Zielordner, die der Orchestrator für `note.file` aufgelöst hat. */
export interface SchemaRuntime { nowMs: number; notePath: string | null; destinations: Destination[] }

export const TITLE_MAX_CHARS = 120;

/** Warum ein Titel kein Dateiname einer neuen Notiz sein kann, sonst `null`. `title` ist schon getrimmt. Gezählt wird in Codepunkten.
 *  Ein Titel braucht mindestens einen Buchstaben oder eine Ziffer: die Namensrichtlinie macht aus einem Titel ohne beides sonst
 *  `Untitled` (`...`) oder lässt ihn als bloßes Emoji stehen, beides keine Notiz, die jemand finden will. */
function titleProblem(title: string): string | null {
	const length = [...title].length;
	if (length === 0) return t('val.titleEmpty');
	if (length > TITLE_MAX_CHARS) return t('val.tooLong', length, TITLE_MAX_CHARS);
	if (/[/\\]/.test(title)) return t('val.titlePath');
	if ([...title].some((c) => { const cp = c.codePointAt(0) ?? 0; return cp < 0x20 || cp === 0x7f; })) return t('val.titleControl');
	if (!/[\p{L}\p{N}]/u.test(title)) return t('val.titleNoLetter');
	return null;
}

/** Neue Notizen: Ordner und Frontmatter stehen in der Crew-Datei, das Modell liefert nur `title` und `body` je Eintrag. Der Pfad ist
 *  `<Ordner>/<Titel>.md`; die Quell-Notiz des Aufrufs steht als Wikilink im Feld `linkSource` (Pfadlink, eindeutig auch bei gleichnamigen
 *  Notizen). Dass ein Titel schon belegt ist, entscheidet der Executor (`code: 'exists'`), nicht das Schema. */
export function makeNotesCreate(spec: Extract<OutputSpec, { family: 'notes.create' }>, rt: SchemaRuntime): SchemaDef {
	const folder = expandTarget(spec.folder, rt.nowMs);
	const fixed = { ...spec.frontmatter };
	const order = Object.keys(fixed);
	if (spec.linkSource !== null && rt.notePath !== null) {
		// Lässt sich der Pfad nicht als Link schreiben (`#`, `|`, …), steht er als Text: ein sichtbarer Pfad ist besser als ein falscher Link.
		fixed[spec.linkSource] = wikilinkOf(rt.notePath) ?? rt.notePath;
		order.push(spec.linkSource);
	}
	const head = serializeFrontmatter(fixed, order);
	return {
		id: 'notes.create',
		outputFormat: 'json',
		promptContract: `${t('prompt.jsonOnly')} ${t('prompt.notesContract', TITLE_MAX_CHARS, spec.maxItems)}`,
		outputExample: t('prompt.notesExample'),
		validate(json, _sources, _slugTables, _target) {
			if (!isPlainObject(json) || !Array.isArray(json.items)) return { ok: false, errors: [`items: ${t('val.missingList')}`] };
			const items: unknown[] = json.items;
			const errors: string[] = [];
			if (items.length > spec.maxItems) errors.push(`items: ${t('val.overMaxItems', items.length, spec.maxItems)}`);
			const actions: NoteCreateAction[] = [];
			for (let i = 0; i < items.length; i++) {
				const item: unknown = items[i];
				if (!isPlainObject(item)) { errors.push(`items[${i}]: ${t('val.notObject')}`); continue; }
				if (typeof item.title !== 'string') { errors.push(`items[${i}].title: ${t('val.missingText')}`); continue; }
				const title = normalizeModelChars(item.title).trim();
				const problem = titleProblem(title);
				if (problem !== null) { errors.push(`items[${i}].title: ${problem}`); continue; }
				if (typeof item.body !== 'string') { errors.push(`items[${i}].body: ${t('val.missingText')}`); continue; }
				const body = normalizeModelChars(item.body).trim();
				actions.push({ type: 'note.create', path: `${folder}/${title}.md`, content: body === '' ? head : `${head}\n${body}\n` });
			}
			if (errors.length > 0) return { ok: false, errors };
			return { ok: true, actions };
		},
	};
}

/** Das Ziel, das ein Modell für „nicht ablegen“ nennt; als Ordnername ist es reserviert (der Parser lehnt ihn ab, die Laufzeitliste lässt ihn weg). */
export const NO_DESTINATION = 'none';
const MAX_FILE_ITEMS = 50;

/** Ablegen: das Modell wählt je Notiz einen Zielordner aus der fertigen Liste (feste Ziele zuerst, dann Laufzeitziele) oder `none`. Das Schema baut daraus
 *  `note.move` mit unverändertem Dateinamen. `none` und ein Ordner, in dem die Notiz schon liegt (auch weiter unten einsortiert), erzeugen keine Aktion. Ein Ziel, das nicht in der Liste steht, ist eine
 *  ungültige Antwort (Reparatur-Runde); die Notiz muss im Quellmaterial stehen (Quellbindung). Ob das Ziel existiert, frei ist und im `write_scope` liegt,
 *  prüft der Executor. */
export function makeNoteFile(destinations: Destination[]): SchemaDef {
	const known = new Set(destinations.map((d) => d.folder));
	/** Liegt die Notiz schon unter `to`? Ein tieferes Ziel der Liste ist ein eigener Ort: von dort nach `to` ist eine Verschiebung. */
	const filedIn = (path: string, to: string): boolean => isInFolder(path, to) && ![...known].some((d) => d !== to && isInFolder(d, to) && isInFolder(path, d));
	const lines = destinations.map((d) => (d.when === null ? `- ${d.folder}` : `- ${d.folder}: ${d.when}`));
	return {
		id: 'note.file',
		outputFormat: 'json',
		promptContract: `${t('prompt.jsonOnly')} ${t('prompt.fileContract', NO_DESTINATION, lines.join('\n'))}`,
		outputExample: `{"items": [{"path": "${t('prompt.fileNote')}", "to": "${destinations[0]?.folder ?? t('prompt.fileFolder')}"}, {"path": "${t('prompt.fileOpen')}", "to": "${NO_DESTINATION}"}]}`,
		validate(json, sources, _slugTables, _target) {
			if (!isPlainObject(json) || !Array.isArray(json.items)) return { ok: false, errors: [`items: ${t('val.missingList')}`] };
			const items: unknown[] = json.items;
			const errors: string[] = [];
			if (items.length > MAX_FILE_ITEMS) errors.push(`items: ${t('val.overMax', items.length, MAX_FILE_ITEMS)}`);
			const knownPaths = new Set(sources.map((s) => s.path));
			const chosen = new Map<string, string | null>();   // Pfad → Zielpfad (null: bleibt), für Wiederholungen derselben Notiz
			const actions: NoteMoveAction[] = [];
			for (let i = 0; i < items.length; i++) {
				const item: unknown = items[i];
				if (!isPlainObject(item)) { errors.push(`items[${i}]: ${t('val.notObject')}`); continue; }
				if (typeof item.path !== 'string') { errors.push(`items[${i}].path: ${t('val.missingText')}`); continue; }
				const path = reference(item.path, knownPaths);
				if (!knownPaths.has(path)) {
					errors.push(`items[${i}].path: ${t('val.notInSources', path)}`);
					continue;
				}
				if (typeof item.to !== 'string') { errors.push(`items[${i}].to: ${t('val.missingText')}`); continue; }
				const to = reference(item.to, known);
				if (to !== NO_DESTINATION && !known.has(to)) {
					errors.push(`items[${i}].to: ${t('val.unknownFolder', to, [...known, NO_DESTINATION].join(', '))}`);
					continue;
				}
				// `none` und ein Ordner, in dem die Notiz schon liegt, heißen beide „bleibt“: kein Widerspruch, keine Aktion.
				const goal = to === NO_DESTINATION || filedIn(path, to) ? null : `${to}/${baseName(path)}`;
				if (chosen.has(path)) {
					if (chosen.get(path) !== goal) errors.push(`items[${i}].path: ${t('val.twoTargets', path)}`);
					continue;
				}
				chosen.set(path, goal);
				if (goal !== null) actions.push({ type: 'note.move', path: path, to: goal });
			}
			if (errors.length > 0) return { ok: false, errors };
			return { ok: true, actions };
		},
	};
}

export function buildSchema(spec: OutputSpec, rt?: SchemaRuntime): SchemaDef {
	switch (spec.family) {
		case 'frontmatter.set':
			return makeFrontmatterSet(spec.allowedKeys, spec.addTo);
		case 'section.write':
			return makeSectionWrite(spec.maxChars, spec.wording);
		case 'text.append':
			return makeTextAppend(spec.maxChars, spec.heading);
		case 'notes.create':
			if (rt === undefined) throw new Error(t('val.runtimeNotes'));
			return makeNotesCreate(spec, rt);
		case 'note.file':
			if (rt === undefined) throw new Error(t('val.runtimeFile'));
			return makeNoteFile(rt.destinations);
	}
}

export const BUILTIN_SCHEMAS: Record<SchemaId, SchemaDef> = {
	'triage-v1': makeFrontmatterSet('*'),
	'briefing-v1': makeSectionWrite(16_000, 'briefing'),
};

