// Schlange und Startweg mit Tickets (Plugin-API v1): ein Lauf zur Zeit, FIFO, Obergrenze, keine doppelten wartenden Einträge,
// Abbruch wartend und laufend, Entladen, Verweigerung mit Ursache für alle. Pure, ohne Plugin: der Lauf ist ein von Hand gesteuertes Double.
import { describe, expect, it, vi } from 'vitest';
import { RunQueue, FINISHED_KEPT, type JobOutcome, type RunJob } from '../../src/core/run-queue';
import { CREWS_QUEUE_LIMIT, type CrewRunProgress, type CrewRunSummary, type CrewRunTicket } from '../../src/vendor/kit/vault-crews-source';

interface Started { job: RunJob; signal: AbortSignal; progress: (i: number, t: number) => void; done: (o?: Partial<JobOutcome>) => Promise<void>; fail: (e: Error) => Promise<void> }

const OK: JobOutcome = { runId: 'r', status: 'ok', writes: 1, planned: 0, errorKind: null, durationS: 2 };

async function settle(): Promise<void> { for (let i = 0; i < 10; i++) await Promise.resolve(); }

function harness() {
	const started: Started[] = [];
	const closed: [number, string][] = [];
	let changes = 0;
	const queue = new RunQueue({
		execute: (job, signal, progress) => new Promise<JobOutcome>((resolve, reject) => {
			started.push({
				job, signal, progress,
				done: async (o = {}) => { resolve({ ...OK, ...o }); await settle(); },
				fail: async (e) => { reject(e); await settle(); },
			});
		}),
		queueClosed: (n, kind) => { closed.push([n, kind]); },
		changed: () => { changes++; },
		now: () => 1_000,
	});
	return { queue, started, closed, changes: () => changes };
}

const req = (crewId: string, notes: string[] = [], caller = 'test') => ({ crewId, caller, notes });
const ticketOf = (r: unknown): CrewRunTicket => {
	const t = r as CrewRunTicket;
	expect(typeof t.ticket, JSON.stringify(r)).toBe('string');
	return t;
};

describe('RunQueue — Start und Reihenfolge', () => {
	it('startet sofort, wenn nichts läuft (position 0), und reiht danach ein (FIFO)', async () => {
		const h = harness();
		const a = ticketOf(h.queue.submit(req('a')));
		const b = ticketOf(h.queue.submit(req('b')));
		const c = ticketOf(h.queue.submit(req('c')));
		expect([a.position, b.position, c.position]).toEqual([0, 1, 2]);
		expect(new Set([a.ticket, b.ticket, c.ticket]).size).toBe(3);
		expect(h.started.map((s) => s.job.crewId)).toEqual(['a']);
		expect(h.queue.status()).toEqual({ running: { ticket: a.ticket, crewId: 'a' }, queued: 2 });
		await h.started[0]!.done();
		expect(h.started.map((s) => s.job.crewId)).toEqual(['a', 'b']);
		await h.started[1]!.done();
		await h.started[2]!.done();
		expect(h.started.map((s) => s.job.crewId)).toEqual(['a', 'b', 'c']);
		expect(h.queue.status()).toEqual({ running: null, queued: 0 });
		expect(h.queue.isBusy()).toBe(false);
	});

	it('startNow startet nur, wenn frei; sonst null und nichts wird eingereiht', async () => {
		const h = harness();
		expect(h.queue.startNow(req('a'))?.position).toBe(0);
		expect(h.queue.startNow(req('b'))).toBeNull();
		expect(h.queue.status().queued).toBe(0);
		await h.started[0]!.done();
		expect(h.started).toHaveLength(1);
	});

	it('wait liefert die Zusammenfassung mit Ticket, Crew, Aufrufer und Ergebnis; auch nach dem Ende', async () => {
		const h = harness();
		const a = ticketOf(h.queue.submit(req('a', ['n.md'], 'img')));
		const early = h.queue.wait(a.ticket);
		await h.started[0]!.done({ runId: 'run-1', status: 'partial', writes: 3, errorKind: 'io', durationS: 7 });
		const want: CrewRunSummary = { ticket: a.ticket, runId: 'run-1', crewId: 'a', caller: 'img', status: 'partial', writes: 3, planned: 0, errorKind: 'io', durationS: 7 };
		expect(await early).toEqual(want);
		expect(await h.queue.wait(a.ticket)).toEqual(want);
	});

	it('wirft execute, endet der Lauf als failed/io und der nächste Eintrag startet', async () => {
		const h = harness();
		const a = ticketOf(h.queue.submit(req('a')));
		ticketOf(h.queue.submit(req('b')));
		await h.started[0]!.fail(new Error('kaputt'));
		expect(await h.queue.wait(a.ticket)).toMatchObject({ status: 'failed', errorKind: 'io', runId: null });
		expect(h.started.map((s) => s.job.crewId)).toEqual(['a', 'b']);
	});

	it(`lehnt die ${CREWS_QUEUE_LIMIT + 1}. wartende Übergabe mit queue-full ab; der laufende zählt nicht`, () => {
		const h = harness();
		ticketOf(h.queue.submit(req('laeuft')));
		for (let i = 1; i <= CREWS_QUEUE_LIMIT; i++) expect(ticketOf(h.queue.submit(req(`w${i}`))).position).toBe(i);
		expect(h.queue.submit(req('zuviel'))).toMatchObject({ error: 'queue-full' });
		expect(h.queue.status().queued).toBe(CREWS_QUEUE_LIMIT);
		// Ein identischer wartender Eintrag geht auch bei voller Schlange durch: er braucht keinen Platz.
		expect(ticketOf(h.queue.submit(req('w1'))).position).toBe(1);
	});

	it('reiht einen identischen wartenden Eintrag (gleiche Crew, gleiche Pfade) nicht doppelt ein; der laufende zählt nicht als Doppel', () => {
		const h = harness();
		const a = ticketOf(h.queue.submit(req('a', ['x.md'])));
		const w = ticketOf(h.queue.submit(req('a', ['x.md', 'y.md'])));
		const w2 = ticketOf(h.queue.submit(req('a', ['y.md', 'x.md'], 'anderer')));
		expect(w2).toEqual({ ticket: w.ticket, position: 1 });
		const other = ticketOf(h.queue.submit(req('a', ['y.md'])));
		const again = ticketOf(h.queue.submit(req('a', ['x.md'])));
		expect(other.ticket).not.toBe(w.ticket);
		expect(again.ticket).not.toBe(a.ticket);
		expect(h.queue.submit(req('b', ['y.md']))).toMatchObject({ position: 4 });
	});
});

describe('RunQueue — Abbruch', () => {
	it('entfernt einen wartenden Eintrag: aborted, runId null; die übrigen rücken nach', async () => {
		const h = harness();
		ticketOf(h.queue.submit(req('a')));
		const b = ticketOf(h.queue.submit(req('b')));
		ticketOf(h.queue.submit(req('c')));
		const finished: CrewRunSummary[] = [];
		h.queue.onFinished((s) => finished.push(s));
		const waiting = h.queue.wait(b.ticket);
		expect(h.queue.abort(b.ticket)).toEqual({ aborted: true });
		expect(await waiting).toEqual({ ticket: b.ticket, runId: null, crewId: 'b', caller: 'test', status: 'aborted', writes: 0, planned: 0, errorKind: 'aborted', durationS: 0 });
		expect(finished.map((s) => s.crewId)).toEqual(['b']);
		await h.started[0]!.done();
		expect(h.started.map((s) => s.job.crewId)).toEqual(['a', 'c']);
	});

	it('bricht den laufenden Lauf über sein Signal ab; die Zusammenfassung kommt vom Lauf', async () => {
		const h = harness();
		const a = ticketOf(h.queue.submit(req('a')));
		expect(h.queue.abort(a.ticket)).toEqual({ aborted: true });
		expect(h.started[0]!.signal.aborted).toBe(true);
		await h.started[0]!.done({ status: 'aborted', errorKind: 'aborted' });
		expect(await h.queue.wait(a.ticket)).toMatchObject({ status: 'aborted', runId: 'r' });
		expect(h.queue.abort(a.ticket)).toEqual({ aborted: false });
	});

	it('abortRunning trifft nur den laufenden; ohne Lauf false', () => {
		const h = harness();
		expect(h.queue.abortRunning()).toBe(false);
		ticketOf(h.queue.submit(req('a')));
		ticketOf(h.queue.submit(req('b')));
		expect(h.queue.abortRunning()).toBe(true);
		expect(h.started[0]!.signal.aborted).toBe(true);
		expect(h.queue.status().queued).toBe(1);
	});

	it('unbekanntes Ticket ist ein Wert', async () => {
		const h = harness();
		expect(h.queue.abort('nie')).toMatchObject({ error: 'unknown-ticket' });
		expect(await h.queue.wait('nie')).toMatchObject({ error: 'unknown-ticket' });
	});

	it(`merkt höchstens ${FINISHED_KEPT} beendete Tickets`, async () => {
		const h = harness();
		const first = ticketOf(h.queue.submit(req('a')));
		await h.started[0]!.done();
		let last = first;
		for (let i = 1; i <= FINISHED_KEPT; i++) {
			last = ticketOf(h.queue.submit(req('a')));
			await h.started[i]!.done();
		}
		expect(await h.queue.wait(first.ticket)).toMatchObject({ error: 'unknown-ticket' });
		expect(await h.queue.wait(last.ticket)).toMatchObject({ status: 'ok' });
	});
});

describe('RunQueue — Ereignisse', () => {
	it('meldet finished und progress; ein werfender Abonnent stört weder den Lauf noch andere; Abmelden wirkt', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const h = harness();
		const finished: string[] = [];
		const progress: CrewRunProgress[] = [];
		h.queue.onFinished(() => { throw new Error('Abonnent kaputt'); });
		h.queue.onProgress(() => { throw new Error('Abonnent kaputt'); });
		const off = h.queue.onFinished((s) => finished.push(s.crewId));
		h.queue.onProgress((p) => progress.push(p));
		const a = ticketOf(h.queue.submit(req('a')));
		const b = ticketOf(h.queue.submit(req('b')));
		h.started[0]!.progress(1, 3);
		await h.started[0]!.done();
		expect(progress).toEqual([{ ticket: a.ticket, crewId: 'a', taskIndex: 1, taskTotal: 3 }]);
		expect(finished).toEqual(['a']);
		expect(await h.queue.wait(a.ticket)).toMatchObject({ status: 'ok' });
		off();
		await h.started[1]!.done();
		expect(finished).toEqual(['a']);
		expect(await h.queue.wait(b.ticket)).toMatchObject({ status: 'ok' });
		expect(logged).toHaveBeenCalled();
		logged.mockRestore();
	});

	it('ein Abonnent bekommt eine Kopie: er kann die Zusammenfassung anderer nicht verändern', async () => {
		const h = harness();
		const seen: number[] = [];
		h.queue.onFinished((s) => { s.writes = 999; });
		h.queue.onFinished((s) => seen.push(s.writes));
		const a = ticketOf(h.queue.submit(req('a')));
		await h.started[0]!.done();
		expect(seen).toEqual([1]);
		expect(await h.queue.wait(a.ticket)).toMatchObject({ writes: 1 });
	});

	it('wer im finished-Abonnenten neu startet, steht hinter den schon Wartenden', async () => {
		const h = harness();
		let once = true;
		h.queue.onFinished(() => { if (once) { once = false; h.queue.submit(req('neu')); } });
		ticketOf(h.queue.submit(req('a')));
		ticketOf(h.queue.submit(req('b')));
		await h.started[0]!.done();
		expect(h.started.map((s) => s.job.crewId)).toEqual(['a', 'b']);
		await h.started[1]!.done();
		expect(h.started.map((s) => s.job.crewId)).toEqual(['a', 'b', 'neu']);
	});

	it('eine Fortschrittsmeldung nach dem Ende wird nicht mehr zugestellt', async () => {
		const h = harness();
		const progress: CrewRunProgress[] = [];
		h.queue.onProgress((p) => progress.push(p));
		ticketOf(h.queue.submit(req('a')));
		await h.started[0]!.done();
		h.started[0]!.progress(2, 2);
		expect(progress).toEqual([]);
	});

	it('meldet Änderungen für die Anzeige', async () => {
		const h = harness();
		ticketOf(h.queue.submit(req('a')));
		const nachStart = h.changes();
		expect(nachStart).toBeGreaterThan(0);
		ticketOf(h.queue.submit(req('b')));
		expect(h.changes()).toBeGreaterThan(nachStart);
	});
});

describe('RunQueue — Verweigerung mit Ursache für alle', () => {
	it.each(['endpoint_unreachable', 'io'])('%s: schließt alle wartenden Einträge mit refused und derselben Klasse, eine Meldung mit der Zahl', async (kind) => {
		const h = harness();
		const finished: CrewRunSummary[] = [];
		h.queue.onFinished((s) => finished.push(s));
		const a = ticketOf(h.queue.submit(req('a')));
		const b = ticketOf(h.queue.submit(req('b')));
		const c = ticketOf(h.queue.submit(req('c')));
		await h.started[0]!.done({ status: 'refused', errorKind: kind, writes: 0 });
		expect(h.started).toHaveLength(1);
		expect(await h.queue.wait(b.ticket)).toEqual({ ticket: b.ticket, runId: null, crewId: 'b', caller: 'test', status: 'refused', writes: 0, planned: 0, errorKind: kind, durationS: 0 });
		expect(await h.queue.wait(c.ticket)).toMatchObject({ status: 'refused', errorKind: kind });
		expect(finished.map((s) => s.ticket)).toEqual([a.ticket, b.ticket, c.ticket]);
		expect(h.closed).toEqual([[2, kind]]);
		expect(h.queue.status()).toEqual({ running: null, queued: 0 });
	});

	it('ohne wartende Einträge keine Meldung', async () => {
		const h = harness();
		ticketOf(h.queue.submit(req('a')));
		await h.started[0]!.done({ status: 'refused', errorKind: 'endpoint_unreachable' });
		expect(h.closed).toEqual([]);
	});

	it.each([
		['refused', 'crew_invalid'], ['refused', 'model_missing'], ['refused', 'links_not_followed'], ['failed', 'io'], ['failed', 'endpoint_unreachable'],
	] as const)('%s/%s trifft nur diese Crew: die Schlange läuft weiter', async (status, kind) => {
		const h = harness();
		ticketOf(h.queue.submit(req('a')));
		ticketOf(h.queue.submit(req('b')));
		await h.started[0]!.done({ status, errorKind: kind });
		expect(h.started.map((s) => s.job.crewId)).toEqual(['a', 'b']);
		expect(h.closed).toEqual([]);
	});
});

describe('RunQueue — Entladen', () => {
	it('löst jedes offene wait mit unloaded auf, bricht den laufenden Lauf ab und startet nichts mehr', async () => {
		const h = harness();
		const finished: CrewRunSummary[] = [];
		h.queue.onFinished((s) => finished.push(s));
		const a = ticketOf(h.queue.submit(req('a')));
		const b = ticketOf(h.queue.submit(req('b')));
		const wa = h.queue.wait(a.ticket);
		const wb = h.queue.wait(b.ticket);
		h.queue.unload();
		expect(await wa).toMatchObject({ error: 'unloaded' });
		expect(await wb).toMatchObject({ error: 'unloaded' });
		expect(h.started[0]!.signal.aborted).toBe(true);
		await h.started[0]!.done({ status: 'aborted' });
		expect(h.started).toHaveLength(1);
		expect(finished).toEqual([]);
		expect(h.queue.unloaded).toBe(true);
		expect(h.queue.submit(req('c'))).toMatchObject({ error: 'unloaded' });
		expect(h.queue.startNow(req('c'))).toBeNull();
		expect(h.queue.abort(a.ticket)).toMatchObject({ error: 'unloaded' });
		expect(await h.queue.wait(a.ticket)).toMatchObject({ error: 'unloaded' });
		expect(h.queue.status()).toEqual({ running: null, queued: 0 });
		expect(h.queue.onFinished(() => {})).toBeTypeOf('function');
	});
});

describe('RunQueue — Belegung ohne Lauf (hold)', () => {
	it('solange belegt, startet nichts: startNow lehnt ab, submit reiht ein; die Freigabe startet den nächsten', async () => {
		const h = harness();
		const release = h.queue.hold();
		expect(release).not.toBeNull();
		expect(h.queue.isBusy()).toBe(true);
		expect(h.queue.hold()).toBeNull();
		expect(h.queue.startNow(req('a'))).toBeNull();
		expect(ticketOf(h.queue.submit(req('b'))).position).toBe(1);
		await settle();
		expect(h.started).toHaveLength(0);
		release!();
		expect(h.started.map((s) => s.job.crewId)).toEqual(['b']);
	});

	it('während eines Laufs gibt es keine Belegung; eine alte Freigabe löst keine neue Belegung', async () => {
		const h = harness();
		ticketOf(h.queue.submit(req('a')));
		expect(h.queue.hold()).toBeNull();
		await h.started[0]!.done();
		const first = h.queue.hold()!;
		first();
		expect(h.queue.isBusy()).toBe(false);
		const second = h.queue.hold()!;
		first();
		expect(h.queue.isBusy()).toBe(true);
		second();
		expect(h.queue.isBusy()).toBe(false);
	});

	it('Entladen während der Belegung: wartende antworten unloaded, die Freigabe startet nichts', async () => {
		const h = harness();
		const release = h.queue.hold()!;
		const waiting = h.queue.wait(ticketOf(h.queue.submit(req('a'))).ticket);
		h.queue.unload();
		release();
		expect(await waiting).toMatchObject({ error: 'unloaded' });
		expect(h.started).toHaveLength(0);
		expect(h.queue.hold()).toBeNull();
	});
});

describe('RunQueue — Sammel-Schließen', () => {
	it('beim ersten finished sind alle geschlossenen Tickets schon beendet', async () => {
		const h = harness();
		const a = ticketOf(h.queue.submit(req('a')));
		ticketOf(h.queue.submit(req('b')));
		const c = ticketOf(h.queue.submit(req('c')));
		const seen: Promise<unknown>[] = [];
		const order: string[] = [];
		h.queue.onFinished((s) => { order.push(s.crewId); if (s.ticket === a.ticket) seen.push(h.queue.wait(c.ticket)); });
		await h.started[0]!.done({ status: 'refused', errorKind: 'io', writes: 0 });
		expect(await seen[0]).toMatchObject({ ticket: c.ticket, status: 'refused', errorKind: 'io' });
		expect(order).toEqual(['a', 'b', 'c']);
	});
});
