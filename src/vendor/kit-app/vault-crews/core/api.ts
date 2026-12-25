// vendored from obsidian-kit@0.169.0, src/apps/vault-crews/core/api.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Plugin-API v1: ein Objekt mit zwei Kit-Verträgen, `vault-crews-source` (Nachbar-Plugins: auflisten, starten, warten, abbrechen) und
 *  `tool-provider` (Koda: `list_crews`, `run_crew`). Dünner Adapter über der Lauf-Schlange: weder Plugin-Objekt noch Orchestrator gehen nach
 *  außen. Ein Aufrufer bestimmt, WANN eine Crew läuft und welche Notizen sie liest; was sie schreiben darf, kommt allein aus der Crew-Datei und
 *  den Einstellungen. Fehler sind Werte, keine Methode wirft. Pure. */
import { visibleLine } from '../../../kit/visible-line';
import { normalizeVaultPath } from './paths';
import { queueStatus, type RunQueue, type RunRequest } from './run-queue';
import { isRecord } from '../../../kit/is-record';
import { isInFolder } from '../../../kit/folder-scope';
import type { ProviderCallOptions, ProviderConfirmPreview, ProviderResult, ProviderToolDef, ToolLang, ToolProviderApi } from '../../../kit/tool-provider';
import {
	CREWS_MAX_NOTES, type CrewInfo, type CrewRunProgress, type CrewRunSummary, type CrewRunTicket, type CrewsApiError, type CrewsApiErrorCode,
	type VaultCrewsApi, type CrewFileKind, type CrewValidation,
} from '../../../kit/vault-crews-source';

export type { CrewInfo, CrewRunProgress, CrewRunStatus, CrewRunSummary, CrewRunTicket, CrewsApiError, CrewsApiErrorCode, VaultCrewsApi } from '../../../kit/vault-crews-source';

export type VaultCrewsPluginApi = VaultCrewsApi & ToolProviderApi;

/** Befund zur frisch gelesenen Crew-Datei. `movesNotes`: die Crew darf Notizen verschieben (`note.move`). */
export type CrewInspection =
	| { kind: 'unknown' }
	| { kind: 'invalid'; message: string }
	| { kind: 'ok'; name: string; acceptsNotes: boolean; writeScope: string[]; movesNotes: boolean };

/** Was an einer Crew bestimmt, welche Pfade ein Lauf berühren kann. */
export type CrewTouch = Pick<Extract<CrewInspection, { kind: 'ok' }>, 'writeScope' | 'movesNotes'>;
export interface CrewFolders { crewRoot: string; configDir: string }

/** Alle Pfade, die ein Lauf der Crew berühren kann (Obergrenze in Glob-Form): ihr Schreibbereich, der Lauf-Ordner und der eigene
 *  Plugin-Ordner (Undo-Abbilder, letzter Lauf). Verschiebt sie Notizen, zieht Obsidian Links in beliebigen Notizen und Canvas-Dateien nach.
 *  Dieselbe Liste steht in der Vorschau von `run_crew` und wird beim Start des Laufs verglichen. */
export function touchedPaths(crew: CrewTouch, folders: CrewFolders): string[] {
	const { crewRoot, configDir } = folders;
	return [...crew.writeScope, `${crewRoot}/runs/**`, `${configDir}/plugins/vault-crews/**`, ...(crew.movesNotes ? ['**/*.md', '**/*.canvas'] : [])];
}

export interface CrewsApiDeps {
	queue: RunQueue;
	/** Der Zwischenstand der Crew-Liste (leer, bis das Layout geladen ist). */
	listCrews(): CrewInfo[];
	/** Erfüllt, sobald die Crew-Liste zum ersten Mal aufgebaut ist (oder das Plugin entladen wird). */
	ready(): Promise<void>;
	/** Liest die eine Crew-Datei frisch. */
	inspectCrew(crewId: string): Promise<CrewInspection>;
	folders(): CrewFolders;
	/** Prüft den Text einer Crew-Datei wie der Lauf; die Fehlertexte, leer = gültig. */
	checkCrewFile(kind: CrewFileKind, path: string, content: string): Promise<string[]>;
	/** Vorlagentext für eine neue Crew-Datei. */
	crewTemplate(kind: CrewFileKind, lang: ToolLang): string;
	/** Die Fehlerklasse eines Laufs in Worten. */
	errorText(errorKind: string, lang: ToolLang): string;
}

/** Längster Aufrufername, der in Protokoll und Zusammenfassung steht (in Zeichen). */
export const CALLER_MAX = 80;
/** Herkunft eines Laufs, den ein Werkzeug-Wirt gestartet hat (`executeTool` nennt seinen Aufrufer nicht). */
export const TOOL_CALLER = 'tool-provider';

/** Der Aufrufername für Protokoll und Anzeige: Steuer-, Format- und Zeilentrennzeichen werden Leerraum, Leerraum wird zusammengefasst, gekürzt
 *  auf `CALLER_MAX` Zeichen. `null`, wenn kein Name übrig bleibt. */
export function sanitizeCaller(raw: unknown): string | null {
	if (typeof raw !== 'string') return null;
	const cut = visibleLine(raw, CALLER_MAX, { format: 'space', emojiJoiner: false });
	return cut === '' ? null : cut;
}

const MESSAGES: Record<CrewsApiErrorCode, string> = {
	'invalid-input': 'Invalid input: run(crewId, { caller, notes? }) needs a crew id, a caller name and at most 20 paths inside the vault.',
	'unknown-crew': 'There is no crew with this id.',
	'crew-invalid': 'The crew file has an error; open it in Vault Crews.',
	'notes-not-accepted': 'This crew does not accept notes (it has no input.notes collector).',
	'notes-required': 'This crew needs notes; none were handed over.',
	'queue-full': 'The queue is full.',
	'unknown-ticket': 'Unknown ticket.',
	'unloaded': 'Vault Crews was unloaded.',
	'callback-failed': 'The run ended, but its summary could not be built.',
};
const err = (error: CrewsApiErrorCode, detail?: string): CrewsApiError => ({ error, message: detail === undefined ? MESSAGES[error] : `${MESSAGES[error]} ${detail}` });

/** Die Pfade eines Aufrufs: normalisiert, ohne Doppel, in der Reihenfolge der Übergabe; `null`, wenn die Angabe unbrauchbar ist. */
function readNotePaths(raw: unknown): string[] | null {
	if (raw === undefined) return [];
	if (!Array.isArray(raw) || raw.length > CREWS_MAX_NOTES) return null;
	const out = new Set<string>();
	for (const item of raw as unknown[]) {
		if (typeof item !== 'string') return null;
		let path: string;
		try { path = normalizeVaultPath(item); } catch { return null; }
		if (path === '') return null;
		out.add(path);
	}
	return [...out];
}

export function createVaultCrewsApi(deps: CrewsApiDeps): VaultCrewsPluginApi {
	const { queue } = deps;
	let chain: Promise<unknown> = Promise.resolve();

	/** Annahmen laufen nacheinander: die Reihenfolge der Aufrufe ist die Reihenfolge der Schlange, auch wenn eine Datei langsamer liest. */
	function inOrder<T>(step: () => Promise<T>): Promise<T> {
		const next = chain.then(step, step);
		chain = next.catch(() => undefined);
		return next;
	}

	/** Prüft Crew und Übergabe an der frisch gelesenen Datei; `null`-Fehler heißt: darf starten. */
	async function check(crewId: string, notes: readonly string[]): Promise<{ crew: Extract<CrewInspection, { kind: 'ok' }> } | CrewsApiError> {
		await deps.ready();
		if (queue.unloaded) return err('unloaded');
		let found: CrewInspection;
		try { found = await deps.inspectCrew(crewId); } catch { return err('crew-invalid'); }
		if (queue.unloaded) return err('unloaded');
		if (found.kind === 'unknown') return err('unknown-crew');
		if (found.kind === 'invalid') return err('crew-invalid', found.message);
		if (notes.length > 0 && !found.acceptsNotes) return err('notes-not-accepted');
		if (notes.length === 0 && found.acceptsNotes) return err('notes-required');
		return { crew: found };
	}

	async function run(crewId: string, opts: { caller: string; notes?: string[] }): Promise<CrewRunTicket | CrewsApiError> {
		try {
			if (queue.unloaded) return err('unloaded');
			const given: unknown = opts;
			if (typeof crewId !== 'string' || crewId === '' || !isRecord(given)) return err('invalid-input');
			// Genau drei Angaben werden gelesen; alles Weitere im Objekt bleibt unbeachtet.
			const caller = sanitizeCaller(given.caller);
			const notes = readNotePaths(given.notes);
			if (caller === null || notes === null) return err('invalid-input');
			return await accept({ crewId, caller, notes });
		} catch (e) {
			console.error('vault-crews: Plugin-API run', e);
			return err('invalid-input');
		}
	}

	/** Prüft die Crew frisch und reiht ein. */
	function accept(request: RunRequest): Promise<CrewRunTicket | CrewsApiError> {
		return inOrder(async () => {
			const checked = await check(request.crewId, request.notes);
			return 'error' in checked ? checked : queue.submit(request);
		});
	}

	function wait(ticket: string): Promise<CrewRunSummary | CrewsApiError> {
		if (queue.unloaded) return Promise.resolve(err('unloaded'));
		return typeof ticket === 'string' ? queue.wait(ticket) : Promise.resolve(err('unknown-ticket'));
	}

	function abort(ticket: string): Promise<{ aborted: boolean } | CrewsApiError> {
		if (queue.unloaded) return Promise.resolve(err('unloaded'));
		return Promise.resolve(typeof ticket === 'string' ? queue.abort(ticket) : err('unknown-ticket'));
	}

	function on(event: 'finished', cb: (summary: CrewRunSummary) => void): () => void;
	function on(event: 'progress', cb: (progress: CrewRunProgress) => void): () => void;
	function on(event: 'finished' | 'progress', cb: ((summary: CrewRunSummary) => void) | ((progress: CrewRunProgress) => void)): () => void {
		if (typeof cb !== 'function') return () => {};
		if (event === 'finished') return queue.onFinished(cb as (summary: CrewRunSummary) => void);
		if (event === 'progress') return queue.onProgress(cb as (progress: CrewRunProgress) => void);
		return () => {};
	}

	function list(): CrewInfo[] {
		try {
			return queue.unloaded ? [] : deps.listCrews().map((c) => ({ ...c, writeScope: [...c.writeScope] }));
		} catch { return []; }
	}

	const isKind = (kind: unknown): kind is CrewFileKind => kind === 'team' || kind === 'agent';

	async function validate(file: { kind: CrewFileKind; path: string; content: string }): Promise<CrewValidation | CrewsApiError> {
		try {
			if (queue.unloaded) return err('unloaded');
			const given: unknown = file;
			if (!isRecord(given) || !isKind(given.kind) || typeof given.path !== 'string' || given.path === '' || typeof given.content !== 'string') return err('invalid-input');
			await deps.ready();
			if (queue.unloaded) return err('unloaded');
			const errors = await deps.checkCrewFile(given.kind, given.path, given.content);
			return { valid: errors.length === 0, errors };
		} catch (e) {
			console.error('vault-crews: Plugin-API validate', e);
			return err('invalid-input');
		}
	}

	function template(kind: CrewFileKind, lang?: ToolLang): string {
		try { return queue.unloaded || !isKind(kind) ? '' : deps.crewTemplate(kind, lang ?? 'en'); } catch { return ''; }
	}

	/** Dieselbe Lesart wie die Dateiliste, aus der Crew-Liste und Persona-Ids kommen (`listMarkdownFiles`): Markdown in `teams/` oder `agents/`, auch in Unterordnern. */
	function crewFileKind(path: string): CrewFileKind | null {
		try {
			if (queue.unloaded || typeof path !== 'string' || !path.endsWith('.md')) return null;
			const root = deps.folders().crewRoot.trim();
			if (root === '') return null;
			if (isInFolder(path, `${root}/teams`)) return 'team';
			return isInFolder(path, `${root}/agents`) ? 'agent' : null;
		} catch { return null; }
	}

	// --- Werkzeugvertrag der Bibliothek (Kit `tool-provider`) -------------------------------------------------------------------------------------

	const say = (lang: ToolLang | undefined, en: string, de: string): string => (lang === 'de' ? de : en);

	function tools(opts?: { lang?: ToolLang }): ProviderToolDef[] {
		if (!list().some((c) => c.valid)) return [];
		const lang = opts?.lang;
		return [
			{
				name: 'list_crews',
				description: say(lang, 'List the crews of Vault Crews: id, name, description, whether they accept notes and where they may write.',
					'Die Crews von Vault Crews auflisten: Id, Name, Beschreibung, ob sie Notizen annehmen und wohin sie schreiben dürfen.'),
				parameters: { type: 'object', properties: {}, additionalProperties: false },
				writes: false,
			},
			{
				name: 'run_crew',
				description: say(lang,
					'Run one crew (a fixed local pipeline that may write notes inside its own write scope) and wait for the result. Get the id from list_crews. Cancelling this conversation does not stop the crew.',
					'Eine Crew ausführen (feste lokale Pipeline, die in ihrem eigenen Schreibbereich Notizen schreiben darf) und auf das Ergebnis warten. Die Id liefert list_crews. Ein Abbruch des Gesprächs stoppt die Crew nicht.'),
				parameters: {
					type: 'object',
					properties: {
						crew: { type: 'string', description: say(lang, 'Crew id', 'Id der Crew') },
						notes: { type: 'array', items: { type: 'string' }, maxItems: CREWS_MAX_NOTES, description: say(lang, 'Vault paths of the notes to hand over; only for crews that accept notes', 'Vault-Pfade der zu übergebenden Notizen; nur für Crews, die Notizen annehmen') },
					},
					required: ['crew'],
					additionalProperties: false,
				},
				writes: true,
			},
		];
	}

	async function listTool(lang: ToolLang | undefined): Promise<ProviderResult> {
		await deps.ready();
		if (queue.unloaded) return unavailable(err('unloaded'));
		const crews = deps.listCrews().map((c) => ({ ...c, writeScope: [...c.writeScope] }));
		const line = (c: CrewInfo): string => {
			const traits = !c.valid ? [say(lang, 'invalid: the crew file has an error', 'ungültig: die Crew-Datei hat einen Fehler')] : [
				...(c.acceptsNotes ? [say(lang, 'accepts notes', 'nimmt Notizen an')] : []),
				...(c.review ? [say(lang, 'asks for approval before writing', 'fragt vor dem Schreiben um Freigabe')] : []),
				`${say(lang, 'writes to', 'schreibt nach')} ${c.writeScope.join(', ')}`,
			];
			return `- ${c.id}: ${c.name}${c.description !== '' ? ` — ${c.description}` : ''} (${traits.join('; ')})`;
		};
		const content = crews.length === 0 ? say(lang, 'There are no crews.', 'Es gibt keine Crews.') : crews.map(line).join('\n');
		return { ok: true, content, data: crews };
	}

	const badArgs = (field: string, message: string): ProviderResult => ({ ok: false, reason: 'bad-args', field, message });
	const unavailable = (e: CrewsApiError): ProviderResult => ({ ok: false, reason: 'unavailable', detail: e.error, message: e.message });

	/** Fehlerwert der API auf die Gründe des Werkzeugvertrags. */
	function toResult(e: CrewsApiError): ProviderResult {
		switch (e.error) {
			case 'unknown-crew': return badArgs('crew', e.message);
			case 'notes-not-accepted':
			case 'notes-required':
			case 'invalid-input': return badArgs('notes', e.message);
			case 'queue-full':
			case 'unloaded': return unavailable(e);
			default: return { ok: false, reason: 'failed', message: e.message };
		}
	}

	function answer(summary: CrewRunSummary, name: string, lang: ToolLang | undefined): ProviderResult {
		const lines = [say(lang, `Crew "${name}": run ${summary.status}. Files written: ${summary.writes}.`, `Crew „${name}“: Lauf ${summary.status}. Geschriebene Dateien: ${summary.writes}.`)];
		if (summary.errorKind !== null) lines.push(`${say(lang, 'Error class', 'Fehlerklasse')}: ${summary.errorKind} — ${deps.errorText(summary.errorKind, lang ?? 'en')}`);
		if (summary.status === 'pending') {
			lines.push(say(lang,
				`The crew has put its ${summary.planned} planned action(s) up for approval in the Vault Crews sidebar. Nothing has been written yet.`,
				`Die Crew hat ihre ${summary.planned} geplanten Aktion(en) in der Seitenleiste von Vault Crews zur Freigabe vorgelegt. Es ist noch nichts geschrieben.`));
		}
		lines.push(say(lang,
			'Note: cancelling this conversation does not stop a crew; a running crew is cancelled with the Vault Crews command "Abort current run".',
			'Hinweis: ein Abbruch des Gesprächs stoppt keine Crew; einen laufenden Lauf beendet der Befehl „Aktuellen Lauf abbrechen“ in Vault Crews.'));
		return { ok: true, content: lines.join('\n'), data: summary };
	}

	async function runTool(args: Record<string, unknown>, opts: ProviderCallOptions | undefined): Promise<ProviderResult> {
		const lang = opts?.lang;
		const crewId = args.crew;
		if (typeof crewId !== 'string' || crewId === '') return badArgs('crew', say(lang, '`crew` (a crew id) is required.', '`crew` (die Id einer Crew) ist erforderlich.'));
		const notes = readNotePaths(args.notes);
		if (notes === null) return badArgs('notes', say(lang, `\`notes\` must be a list of at most ${CREWS_MAX_NOTES} paths inside the vault.`, `\`notes\` muss eine Liste von höchstens ${CREWS_MAX_NOTES} Pfaden im Vault sein.`));
		const checked = await check(crewId, notes);
		if ('error' in checked) return toResult(checked);
		const needsConfirm = (message: string): ProviderResult => ({ ok: false, reason: 'needs-confirm', message });
		const confirm = opts?.confirm;
		if (typeof confirm !== 'function') return needsConfirm(say(lang, 'Nothing was started: this tool needs the host to confirm first.', 'Nichts gestartet: dieses Werkzeug braucht zuerst die Bestätigung des Wirts.'));
		const name = checked.crew.name;
		const paths = touchedPaths(checked.crew, deps.folders());
		const preview: ProviderConfirmPreview = {
			summary: say(lang,
				`Run the crew "${name}"${notes.length > 0 ? ` on ${notes.join(', ')}` : ''}. It writes only inside its write scope. Cancelling the conversation afterwards does not stop it.`,
				`Die Crew „${name}“ ausführen${notes.length > 0 ? ` mit ${notes.join(', ')}` : ''}. Sie schreibt nur in ihrem Schreibbereich. Ein späterer Abbruch des Gesprächs stoppt sie nicht.`),
			paths: [...paths],
		};
		let granted = false;
		try { granted = (await confirm(preview)) === true; } catch { granted = false; }
		if (!granted) return needsConfirm(say(lang, 'Nothing was started: the host did not confirm.', 'Nichts gestartet: der Wirt hat nicht bestätigt.'));
		// Derselbe Weg wie `run`, dazu die bestätigten Pfade: der Lauf vergleicht sie mit der Crew, die er beim Start liest.
		const accepted = await accept({ crewId, caller: TOOL_CALLER, notes, confirmed: paths });
		if ('error' in accepted) return toResult(accepted);
		const summary = await queue.wait(accepted.ticket);
		return 'error' in summary ? toResult(summary) : answer(summary, name, lang);
	}

	async function executeTool(name: string, args: Record<string, unknown>, opts?: ProviderCallOptions): Promise<ProviderResult> {
		try {
			const lang = opts?.lang;
			if (name !== 'list_crews' && name !== 'run_crew') return { ok: false, reason: 'unknown-tool', message: say(lang, `Unknown tool: ${name}`, `Unbekanntes Werkzeug: ${name}`) };
			if (queue.unloaded) return unavailable(err('unloaded'));
			if (!isRecord(args)) return badArgs('args', say(lang, 'The arguments must be an object.', 'Die Argumente müssen ein Objekt sein.'));
			return name === 'list_crews' ? await listTool(lang) : await runTool(args, opts);
		} catch (e) {
			console.error('vault-crews: Plugin-API executeTool', e);
			return { ok: false, reason: 'failed', message: say(opts?.lang, 'The tool failed.', 'Das Werkzeug ist fehlgeschlagen.') };
		}
	}

	return {
		apiVersion: 1,
		version: 1,
		list,
		status: () => (queue.unloaded ? { running: null, queued: 0 } : queueStatus(queue)),
		run, wait, abort, on, validate, template, crewFileKind, tools, executeTool,
	};
}
