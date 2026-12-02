// Plugin-API v1 (Kit-Verträge `vault-crews-source` und `tool-provider` an einem Objekt): Fläche, jeder Fehlerwert, Bereitschaft, frisch gelesene
// Crew-Datei, Werkzeuge mit Bestätigung. Die Schlange ist echt, der Lauf ein von Hand gesteuertes Double.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createVaultCrewsApi, sanitizeCaller, CALLER_MAX, type CrewInspection } from '../../src/core/api';
import { RunQueue, type JobOutcome, type RunJob } from '../../src/core/run-queue';
import { isToolProviderApi, type ProviderConfirmPreview, type ProviderResult } from '../../src/vendor/kit/tool-provider';
import { CREWS_MAX_NOTES, CREWS_QUEUE_LIMIT, isVaultCrewsApi, type CrewInfo, type CrewRunSummary, type CrewRunTicket } from '../../src/vendor/kit/vault-crews-source';

// Die absichtlich ausgelösten Würfe landen in `console.error`; hier still.
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); });

interface Started { job: RunJob; done: (o?: Partial<JobOutcome>) => void; signal: AbortSignal; progress: (i: number, t: number) => void }

async function settle(): Promise<void> { await new Promise((r) => setTimeout(r, 0)); }

const info = (id: string, over: Partial<CrewInfo> = {}): CrewInfo => ({
	id, name: `Name ${id}`, description: `Beschreibung ${id}`, acceptsNotes: false, writeScope: ['T/**/*.md'], review: false, valid: true, ...over,
});
const ok = (over: Partial<Extract<CrewInspection, { kind: 'ok' }>> = {}): CrewInspection => ({ kind: 'ok', name: 'Name', acceptsNotes: false, writeScope: ['T/**/*.md'], movesNotes: false, ...over });

function harness(opts: { crews?: Record<string, CrewInspection>; list?: CrewInfo[]; ready?: Promise<void>; auto?: Partial<JobOutcome> } = {}) {
	const started: Started[] = [];
	const queue = new RunQueue({
		execute: (job, signal, progress) => new Promise<JobOutcome>((resolve) => {
			const done = (o: Partial<JobOutcome> = {}): void => { resolve({ runId: 'run-1', status: 'ok', writes: 2, planned: 0, errorKind: null, durationS: 3, ...o }); };
			started.push({ job, done, signal, progress });
			if (opts.auto !== undefined) done(opts.auto);
		}),
		queueClosed: () => {}, changed: () => {}, now: () => 5,
	});
	const crews: Record<string, CrewInspection> = opts.crews ?? { plain: ok(), notes: ok({ acceptsNotes: true }), kaputt: { kind: 'invalid', message: 'tasks fehlt' } };
	const inspected: string[] = [];
	let list = opts.list ?? [info('plain'), info('notes', { acceptsNotes: true })];
	const api = createVaultCrewsApi({
		queue,
		listCrews: () => list,
		ready: () => opts.ready ?? Promise.resolve(),
		inspectCrew: (id) => { inspected.push(id); return Promise.resolve(crews[id] ?? { kind: 'unknown' }); },
		folders: () => ({ crewRoot: '_crews', configDir: '.obsidian' }),
		errorText: (kind, lang) => `${lang}:${kind}`,
	});
	return { api, queue, started, inspected, crews, setList: (l: CrewInfo[]) => { list = l; } };
}

const ticket = (r: unknown): CrewRunTicket => {
	expect(typeof (r as CrewRunTicket).ticket, JSON.stringify(r)).toBe('string');
	return r as CrewRunTicket;
};

describe('Fläche', () => {
	it('trägt genau beide Verträge, nichts vom Plugin', () => {
		const { api } = harness();
		expect(Object.keys(api).sort()).toEqual(['abort', 'apiVersion', 'executeTool', 'list', 'on', 'run', 'status', 'tools', 'version', 'wait']);
		expect(isVaultCrewsApi(api)).toBe(true);
		expect(isToolProviderApi(api)).toBe(true);
		expect(api.apiVersion).toBe(1);
		expect(api.version).toBe(1);
	});

	it('ist auch ohne jede Crew ein Werkzeug-Anbieter (leere Liste)', () => {
		const { api } = harness({ list: [] });
		expect(isToolProviderApi(api)).toBe(true);
		expect(api.tools()).toEqual([]);
	});

	it('list gibt Kopien: ein Aufrufer verändert die Liste des Plugins nicht', () => {
		const h = harness();
		h.api.list()[0]!.writeScope.push('**');
		h.api.list()[0]!.name = 'x';
		expect(h.api.list()[0]).toEqual(info('plain'));
	});
});

describe('run — Annahme und Fehlerwerte', () => {
	it('nimmt an, kehrt sofort mit Ticket und position zurück, und gibt nur Crew, Aufrufer und Pfade weiter', async () => {
		const h = harness();
		const hostile = { caller: 'img', notes: ['/T/a.md', 'T/a.md', 'T/b.md'], writeScope: ['**'], maxWrites: 999, endpoints: [] };
		const first = ticket(await h.api.run('notes', hostile));
		expect(first.position).toBe(0);
		expect(h.started[0]!.job).toEqual({ ticket: first.ticket, crewId: 'notes', caller: 'img', notes: ['T/a.md', 'T/b.md'] });
		expect(ticket(await h.api.run('plain', { caller: 'img' })).position).toBe(1);
		expect(h.api.status()).toEqual({ running: { ticket: first.ticket, crewId: 'notes' }, queued: 1 });
	});

	it.each<[string, unknown, unknown]>([
		['ohne Optionen', 'plain', undefined],
		['Optionen null', 'plain', null],
		['ohne caller', 'plain', {}],
		['leerer caller', 'plain', { caller: '   ' }],
		['caller nur Steuerzeichen', 'plain', { caller: '\n\u0000 ' }],
		['caller kein Text', 'plain', { caller: 7 }],
		['crewId leer', '', { caller: 'a' }],
		['crewId kein Text', 5, { caller: 'a' }],
		['notes kein Feld', 'notes', { caller: 'a', notes: 'T/a.md' }],
		['notes mit Zahl', 'notes', { caller: 'a', notes: ['T/a.md', 3] }],
		['leerer Pfad', 'notes', { caller: 'a', notes: [''] }],
		['Pfad verlässt den Vault', 'notes', { caller: 'a', notes: ['../x.md'] }],
		['Pfad verlässt den Vault in der Mitte', 'notes', { caller: 'a', notes: ['T/../../x.md'] }],
		['NUL im Pfad', 'notes', { caller: 'a', notes: ['T/a\u0000.md'] }],
		[`mehr als ${CREWS_MAX_NOTES} Pfade`, 'notes', { caller: 'a', notes: Array.from({ length: CREWS_MAX_NOTES + 1 }, () => 'T/a.md') }],
		['werfender Getter', 'plain', Object.defineProperty({}, 'caller', { get() { throw new Error('boom'); }, enumerable: true })],
	])('invalid-input: %s', async (_name, crewId, opts) => {
		const h = harness();
		expect(await h.api.run(crewId as string, opts as { caller: string })).toMatchObject({ error: 'invalid-input', message: expect.any(String) });
		expect(h.started).toHaveLength(0);
	});

	it(`nimmt genau ${CREWS_MAX_NOTES} Pfade an`, async () => {
		const h = harness();
		ticket(await h.api.run('notes', { caller: 'a', notes: Array.from({ length: CREWS_MAX_NOTES }, (_, i) => `T/${i}.md`) }));
		expect(h.started[0]!.job.notes).toHaveLength(CREWS_MAX_NOTES);
	});

	it.each([
		['unknown-crew', 'gibtsnicht', undefined],
		['crew-invalid', 'kaputt', undefined],
		['notes-not-accepted', 'plain', ['T/a.md']],
		['notes-required', 'notes', undefined],
		['notes-required', 'notes', [] as string[]],
	])('%s (%s)', async (error, crewId, notes) => {
		const h = harness();
		expect(await h.api.run(crewId, { caller: 'a', ...(notes !== undefined ? { notes } : {}) })).toMatchObject({ error, message: expect.any(String) });
		expect(h.started).toHaveLength(0);
	});

	it('eine leere notes-Liste an eine Crew ohne input.notes ist keine Übergabe', async () => {
		const h = harness();
		ticket(await h.api.run('plain', { caller: 'a', notes: [] }));
	});

	it('crew-invalid, wenn die Datei sich nicht lesen lässt', async () => {
		const h = harness();
		const api = createVaultCrewsApi({ queue: h.queue, listCrews: () => [], ready: () => Promise.resolve(), inspectCrew: () => Promise.reject(new Error('io')), folders: () => ({ crewRoot: '_crews', configDir: '.obsidian' }), errorText: () => '' });
		expect(await api.run('plain', { caller: 'a' })).toMatchObject({ error: 'crew-invalid' });
	});

	it(`queue-full bei der ${CREWS_QUEUE_LIMIT + 1}. wartenden Übergabe`, async () => {
		const crews: Record<string, CrewInspection> = { notes: ok({ acceptsNotes: true }) };
		const h = harness({ crews });
		for (let i = 0; i <= CREWS_QUEUE_LIMIT; i++) ticket(await h.api.run('notes', { caller: 'a', notes: [`T/${i}.md`] }));
		expect(await h.api.run('notes', { caller: 'a', notes: ['T/zuviel.md'] })).toMatchObject({ error: 'queue-full' });
	});

	it('prüft bei jeder Annahme die frisch gelesene Crew-Datei, nicht die Liste', async () => {
		const h = harness({ list: [] });
		ticket(await h.api.run('plain', { caller: 'a' }));
		h.crews['plain'] = { kind: 'unknown' };
		expect(await h.api.run('plain', { caller: 'a' })).toMatchObject({ error: 'unknown-crew' });
		expect(h.inspected).toEqual(['plain', 'plain']);
	});

	it('wartet auf den ersten Aufbau der Crew-Liste, statt zu früh zu antworten', async () => {
		let open: () => void = () => {};
		const h = harness({ ready: new Promise<void>((r) => { open = r; }) });
		let answered = false;
		const run = h.api.run('plain', { caller: 'a' }).then((r) => { answered = true; return r; });
		await settle();
		expect(answered).toBe(false);
		expect(h.inspected).toEqual([]);
		open();
		ticket(await run);
	});

	it('nimmt in der Reihenfolge der Aufrufe an, auch wenn eine Prüfung länger dauert', async () => {
		const h = harness();
		let slow: () => void = () => {};
		const api = createVaultCrewsApi({
			queue: h.queue, listCrews: () => [], ready: () => Promise.resolve(),
			inspectCrew: (id) => (id === 'a' ? new Promise((r) => { slow = () => r(ok()); }) : Promise.resolve(ok())),
			folders: () => ({ crewRoot: '_crews', configDir: '.obsidian' }), errorText: () => '',
		});
		const a = api.run('a', { caller: 'x' });
		const b = api.run('b', { caller: 'x' });
		await settle();
		slow();
		expect(ticket(await a).position).toBe(0);
		expect(ticket(await b).position).toBe(1);
		expect(h.started[0]!.job.crewId).toBe('a');
	});
});

describe('wait, abort, on', () => {
	it('wait und finished liefern die Zusammenfassung, progress den Fortschritt; ein werfender Abonnent stört nicht', async () => {
		const h = harness();
		const seen: CrewRunSummary[] = [];
		const progress: unknown[] = [];
		h.api.on('finished', () => { throw new Error('kaputt'); });
		h.api.on('finished', (s) => seen.push(s));
		h.api.on('progress', (p) => progress.push(p));
		const t = ticket(await h.api.run('plain', { caller: 'img' }));
		const waited = h.api.wait(t.ticket);
		h.started[0]!.progress(1, 2);
		h.started[0]!.done();
		const want = { ticket: t.ticket, runId: 'run-1', crewId: 'plain', caller: 'img', status: 'ok', writes: 2, planned: 0, errorKind: null, durationS: 3 };
		expect(await waited).toEqual(want);
		expect(seen).toEqual([want]);
		expect(progress).toEqual([{ ticket: t.ticket, crewId: 'plain', taskIndex: 1, taskTotal: 2 }]);
	});

	it('abort trifft wartende und laufende Einträge; beendet ist aborted:false; unbekannt ist unknown-ticket', async () => {
		const h = harness();
		const a = ticket(await h.api.run('plain', { caller: 'x' }));
		const b = ticket(await h.api.run('notes', { caller: 'x', notes: ['T/a.md'] }));
		expect(await h.api.abort(b.ticket)).toEqual({ aborted: true });
		expect(await h.api.wait(b.ticket)).toMatchObject({ status: 'aborted', runId: null });
		expect(await h.api.abort(a.ticket)).toEqual({ aborted: true });
		expect(h.started[0]!.signal.aborted).toBe(true);
		h.started[0]!.done({ status: 'aborted' });
		await settle();
		expect(await h.api.abort(a.ticket)).toEqual({ aborted: false });
		for (const bad of ['nie', 7, undefined]) {
			expect(await h.api.abort(bad as string)).toMatchObject({ error: 'unknown-ticket' });
			expect(await h.api.wait(bad as string)).toMatchObject({ error: 'unknown-ticket' });
		}
	});

	it('on mit unbekanntem Ereignis oder ohne Funktion meldet nur ein leeres Abmelden', () => {
		const h = harness();
		expect(() => h.api.on('nope' as 'finished', () => {})()).not.toThrow();
		expect(() => h.api.on('finished', null as unknown as () => void)()).not.toThrow();
	});
});

describe('nach dem Entladen', () => {
	it('jede Methode antwortet unloaded, list/status/tools leer', async () => {
		const h = harness();
		const t = ticket(await h.api.run('plain', { caller: 'x' }));
		const waited = h.api.wait(t.ticket);
		h.queue.unload();
		expect(await waited).toMatchObject({ error: 'unloaded' });
		expect(await h.api.run('plain', { caller: 'x' })).toMatchObject({ error: 'unloaded' });
		expect(await h.api.run('', null as unknown as { caller: string })).toMatchObject({ error: 'unloaded' });
		expect(await h.api.wait(t.ticket)).toMatchObject({ error: 'unloaded' });
		expect(await h.api.abort(t.ticket)).toMatchObject({ error: 'unloaded' });
		expect(h.api.list()).toEqual([]);
		expect(h.api.status()).toEqual({ running: null, queued: 0 });
		expect(h.api.tools()).toEqual([]);
		expect(await h.api.executeTool('list_crews', {})).toMatchObject({ ok: false, reason: 'unavailable', detail: 'unloaded' });
		expect(() => h.api.on('finished', () => {})()).not.toThrow();
	});

	it('wird während der Annahme entladen, gibt es kein Ticket', async () => {
		let open: () => void = () => {};
		const h = harness({ ready: new Promise<void>((r) => { open = r; }) });
		const run = h.api.run('plain', { caller: 'x' });
		await settle();
		h.queue.unload();
		open();
		expect(await run).toMatchObject({ error: 'unloaded' });
		expect(h.started).toHaveLength(0);
	});
});

describe('sanitizeCaller', () => {
	it('entfernt Steuer- und Formatzeichen, fasst Leerraum zusammen und kürzt auf die Obergrenze', () => {
		expect(sanitizeCaller('  image-to-markdown ')).toBe('image-to-markdown');
		expect(sanitizeCaller('a\nb\u0000c d‮e')).toBe('a b c d e');
		expect(sanitizeCaller('x'.repeat(CALLER_MAX + 20))).toBe('x'.repeat(CALLER_MAX));
		expect([...sanitizeCaller('😀'.repeat(CALLER_MAX + 1))!]).toHaveLength(CALLER_MAX);
	});

	it('liefert null ohne brauchbaren Namen', () => {
		for (const raw of [undefined, null, 3, {}, '', ' \t ', '​']) expect(sanitizeCaller(raw)).toBeNull();
	});
});

describe('Werkzeuge (tool-provider)', () => {
	const call = (h: ReturnType<typeof harness>, name: string, args: unknown, confirm?: (p: ProviderConfirmPreview) => Promise<boolean>, lang?: 'de' | 'en'): Promise<ProviderResult> =>
		h.api.executeTool(name, args as Record<string, unknown>, { ...(confirm ? { confirm } : {}), ...(lang ? { lang } : {}) });

	it('bietet list_crews und run_crew in der Sprache des Wirts, sobald es eine gültige Crew gibt', () => {
		const h = harness();
		expect(h.api.tools().map((t) => [t.name, t.writes])).toEqual([['list_crews', false], ['run_crew', true]]);
		const de = h.api.tools({ lang: 'de' });
		const en = h.api.tools({ lang: 'en' });
		expect(de[1]!.description).not.toBe(en[1]!.description);
		expect(de[1]!.parameters).toMatchObject({ type: 'object', required: ['crew'], properties: { crew: { type: 'string' }, notes: { type: 'array', items: { type: 'string' } } } });
		h.setList([info('kaputt', { valid: false })]);
		expect(h.api.tools()).toEqual([]);
	});

	it('unbekanntes Werkzeug und unbrauchbare Argumente sind Werte', async () => {
		const h = harness();
		expect(await call(h, 'delete_all', {})).toMatchObject({ ok: false, reason: 'unknown-tool' });
		for (const args of [null, [], 'x']) expect(await call(h, 'run_crew', args)).toMatchObject({ ok: false, reason: 'bad-args', field: 'args' });
		expect(await call(h, 'run_crew', {})).toMatchObject({ reason: 'bad-args', field: 'crew' });
		expect(await call(h, 'run_crew', { crew: 'notes', notes: 'T/a.md' })).toMatchObject({ reason: 'bad-args', field: 'notes' });
	});

	it('list_crews wartet auf die Liste und nennt jede Crew mit Eigenschaften', async () => {
		let open: () => void = () => {};
		const h = harness({ ready: new Promise<void>((r) => { open = r; }), list: [] });
		const pending = call(h, 'list_crews', {});
		await settle();
		h.setList([info('notes', { acceptsNotes: true }), info('kaputt', { valid: false, writeScope: [] })]);
		open();
		const r = await pending;
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		expect(r.content).toContain('notes');
		expect(r.content).toContain('Name notes');
		expect(r.content).toContain('accepts notes');
		expect(r.content).toContain('invalid');
		expect(r.data).toEqual(h.api.list());
	});

	it.each([
		['ohne confirm', undefined],
		['confirm false', () => Promise.resolve(false)],
		['confirm wirft', () => Promise.reject(new Error('x'))],
		['confirm liefert nur etwas Wahres', () => Promise.resolve('ja' as unknown as boolean)],
	])('run_crew %s endet mit needs-confirm, nichts startet', async (_n, confirm) => {
		const h = harness({ auto: {} });
		expect(await call(h, 'run_crew', { crew: 'plain' }, confirm)).toMatchObject({ ok: false, reason: 'needs-confirm' });
		expect(h.started).toHaveLength(0);
		expect(h.api.status().queued).toBe(0);
	});

	it('run_crew bestätigt genau einmal vor dem Start; die Vorschau nennt Crew, write_scope und die eigenen Ordner', async () => {
		const h = harness({ auto: {} });
		const seen: ProviderConfirmPreview[] = [];
		const startedAtConfirm: number[] = [];
		const r = await call(h, 'run_crew', { crew: 'plain' }, (p) => { seen.push(p); startedAtConfirm.push(h.started.length); return Promise.resolve(true); });
		expect(seen).toHaveLength(1);
		expect(startedAtConfirm).toEqual([0]);
		expect(seen[0]!.summary).toContain('Name');
		expect(seen[0]!.paths).toEqual(['T/**/*.md', '_crews/runs/**', '.obsidian/plugins/vault-crews/**']);
		expect(h.started[0]!.job).toMatchObject({ crewId: 'plain', caller: 'tool-provider', notes: [] });
		expect(r).toMatchObject({ ok: true, data: { status: 'ok', writes: 2, crewId: 'plain' } });
		if (r.ok) {
			expect(r.content).toContain('ok');
			expect(r.content).toContain('2');
			expect(r.content).toContain('does not stop');
		}
	});

	it('eine Crew mit note.move nennt auch alle Notizen und Canvas-Dateien (Obsidian zieht Links nach)', async () => {
		const h = harness({ auto: {}, crews: { mover: ok({ movesNotes: true }) } });
		let paths: string[] = [];
		await call(h, 'run_crew', { crew: 'mover' }, (p) => { paths = p.paths; return Promise.resolve(true); });
		expect(paths).toEqual(['T/**/*.md', '_crews/runs/**', '.obsidian/plugins/vault-crews/**', '**/*.md', '**/*.canvas']);
	});

	it.each([
		['gibtsnicht', undefined, { reason: 'bad-args', field: 'crew' }],
		['plain', ['T/a.md'], { reason: 'bad-args', field: 'notes' }],
		['notes', undefined, { reason: 'bad-args', field: 'notes' }],
		['notes', ['../a.md'], { reason: 'bad-args', field: 'notes' }],
		['kaputt', undefined, { reason: 'failed' }],
	])('run_crew %s %j: abgewiesen, ohne zu fragen', async (crew, notes, want) => {
		const h = harness();
		const confirm = vi.fn(() => Promise.resolve(true));
		expect(await call(h, 'run_crew', { crew, ...(notes ? { notes } : {}) }, confirm)).toMatchObject({ ok: false, ...want });
		expect(confirm).not.toHaveBeenCalled();
		expect(h.started).toHaveLength(0);
	});

	it('übergibt die Notizen an den Lauf', async () => {
		const h = harness({ auto: {} });
		await call(h, 'run_crew', { crew: 'notes', notes: ['T/a.md'] }, () => Promise.resolve(true));
		expect(h.started[0]!.job.notes).toEqual(['T/a.md']);
	});

	it('nennt die Fehlerklasse in Worten und in der Sprache des Wirts', async () => {
		const h = harness({ auto: { status: 'failed', errorKind: 'consistency', writes: 0 } });
		const r = await call(h, 'run_crew', { crew: 'plain' }, () => Promise.resolve(true), 'de');
		expect(r).toMatchObject({ ok: true, data: { status: 'failed', errorKind: 'consistency' } });
		if (r.ok) {
			expect(r.content).toContain('consistency');
			expect(r.content).toContain('de:consistency');
			expect(r.content).toContain('stoppt');
		}
	});

	it('pending: die Aktionen liegen in der Seitenleiste zur Freigabe, nichts ist geschrieben', async () => {
		const h = harness({ auto: { status: 'pending', writes: 0, planned: 4 } });
		const r = await call(h, 'run_crew', { crew: 'plain' }, () => Promise.resolve(true));
		if (!r.ok) throw new Error(r.message);
		expect(r.content).toContain('approval');
		expect(r.content).toContain('Vault Crews sidebar');
		expect(r.content).toContain('Nothing has been written yet');
		expect(r.content).toContain('4');
	});

	it('queue-full und unloaded sind unavailable mit dem Code als detail', async () => {
		const h = harness({ crews: { notes: ok({ acceptsNotes: true }) } });
		for (let i = 0; i <= CREWS_QUEUE_LIMIT; i++) await h.api.run('notes', { caller: 'a', notes: [`T/${i}.md`] });
		expect(await call(h, 'run_crew', { crew: 'notes', notes: ['T/x.md'] }, () => Promise.resolve(true))).toMatchObject({ ok: false, reason: 'unavailable', detail: 'queue-full' });
		const g = harness();
		const running = call(g, 'run_crew', { crew: 'plain' }, () => Promise.resolve(true));
		await settle();
		g.queue.unload();
		expect(await running).toMatchObject({ ok: false, reason: 'unavailable', detail: 'unloaded' });
	});

	it('wirft nie, auch wenn die Abhängigkeiten werfen', async () => {
		const h = harness();
		const api = createVaultCrewsApi({
			queue: h.queue, listCrews: () => { throw new Error('x'); }, ready: () => Promise.reject(new Error('x')),
			inspectCrew: () => Promise.reject(new Error('x')), folders: () => { throw new Error('x'); }, errorText: () => { throw new Error('x'); },
		});
		expect(api.list()).toEqual([]);
		expect(api.tools()).toEqual([]);
		expect(await api.run('plain', { caller: 'a' })).toMatchObject({ error: expect.any(String) });
		expect(await api.executeTool('list_crews', {})).toMatchObject({ ok: false, reason: 'failed' });
		expect(await api.executeTool('run_crew', { crew: 'plain' })).toMatchObject({ ok: false });
	});
});
