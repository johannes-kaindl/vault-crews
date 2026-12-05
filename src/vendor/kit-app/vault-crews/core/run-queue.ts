// vendored from obsidian-kit@0.130.0, src/apps/vault-crews/core/run-queue.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Der eine Startweg aller Läufe (Seitenleiste, Befehl, Intervall, Plugin-API): ein Lauf zur Zeit, davor eine Schlange im Speicher (FIFO, höchstens
 *  `CREWS_QUEUE_LIMIT` wartende, kein doppelter wartender Eintrag). Jeder Lauf bekommt ein Ticket; `wait`, `finished` und `progress` sprechen
 *  über alle. `startNow` startet nur, wenn frei (Klick, Befehl, Takt), `submit` reiht ein (API). Die Schlange wird nicht gespeichert. Pure. */
import { CREWS_QUEUE_LIMIT, type CrewRunProgress, type CrewRunSummary, type CrewRunTicket, type CrewsApiError } from '../../../kit/vault-crews-source';

/** Was ein Lauf braucht: die Crew, wer ihn startet, die übergebenen Notizpfade (leer ohne Übergabe). */
export interface RunRequest {
	crewId: string; caller: string; notes: string[];
	/** Nur `run_crew`: die bestätigten Pfade der Vorschau; der Lauf startet nicht, wenn die dann gelesene Crew mehr berühren kann. */
	confirmed?: string[];
}
export interface RunJob extends RunRequest { ticket: string }
/** Das Ergebnis eines gelaufenen Eintrags, ohne die Angaben, die die Schlange selbst führt. */
export type JobOutcome = Pick<CrewRunSummary, 'runId' | 'status' | 'writes' | 'planned' | 'errorKind' | 'durationS'>;

export interface RunQueueDeps {
	/** Führt einen Lauf aus. Wird beim Start synchron gerufen; wirft er, endet der Eintrag als `failed`/`io`. */
	execute(job: RunJob, signal: AbortSignal, progress: (taskIndex: number, taskTotal: number) => void): Promise<JobOutcome>;
	/** Eine Verweigerung, die jeden Lauf trifft, hat `count` wartende Einträge geschlossen. */
	queueClosed(count: number, errorKind: string): void;
	/** Läuft-Zustand oder Schlange haben sich geändert (für die Anzeige). */
	changed(): void;
	now(): number;
}

/** So viele beendete Tickets kennt `wait` noch; ältere sind `unknown-ticket`. */
export const FINISHED_KEPT = 200;

/** Fehlerklassen einer Verweigerung, deren Ursache jeden weiteren Lauf ebenso trifft: kein Endpunkt, und `io` aus dem Preflight (die Lauf-Sperre). */
const REFUSES_ALL: ReadonlySet<string> = new Set(['endpoint_unreachable', 'io']);

const UNLOADED: CrewsApiError = { error: 'unloaded', message: 'Vault Crews was unloaded.' };
const UNKNOWN_TICKET: CrewsApiError = { error: 'unknown-ticket', message: 'Unknown ticket.' };

interface Entry { job: RunJob; waiters: ((r: CrewRunSummary | CrewsApiError) => void)[] }
interface Running { entry: Entry; controller: AbortController }
type Ended = [Entry, CrewRunSummary];
type Subscriber<T> = { cb: (value: T) => void };

export class RunQueue {
	private running: Running | null = null;
	/** Belegung ohne Lauf (`hold`); das Objekt unterscheidet sie von einer späteren. */
	private holder: object | null = null;
	private readonly waiting: Entry[] = [];
	private readonly done = new Map<string, CrewRunSummary>();
	private finishedSubs: Subscriber<CrewRunSummary>[] = [];
	private progressSubs: Subscriber<CrewRunProgress>[] = [];
	private seq = 0;
	private dead = false;
	private readonly prefix: string;

	constructor(private readonly deps: RunQueueDeps) {
		// Die Startzeit im Ticket: nach einem Neuladen kann ein altes Ticket nicht mit einem neuen zusammenfallen.
		this.prefix = `crews-${deps.now().toString(36)}`;
	}

	get unloaded(): boolean { return this.dead; }

	isBusy(): boolean { return this.running !== null || this.holder !== null; }

	status(): { running: { ticket: string; crewId: string } | null; queued: number } {
		const job = this.running?.entry.job;
		return { running: job === undefined ? null : { ticket: job.ticket, crewId: job.crewId }, queued: this.waiting.length };
	}

	/** Startet sofort oder gar nicht (`null`, wenn ein Lauf aktiv ist oder das Plugin entladen wurde). */
	startNow(request: RunRequest): CrewRunTicket | null {
		if (this.dead || this.isBusy() || this.waiting.length > 0) return null;
		const running = this.claim(this.entry(request));
		this.drive(running);
		return { ticket: running.entry.job.ticket, position: 0 };
	}

	/** Startet sofort oder reiht ein. Ein identischer wartender Eintrag (gleiche Crew, gleiche Pfade) bekommt das vorhandene Ticket. */
	submit(request: RunRequest): CrewRunTicket | CrewsApiError {
		if (this.dead) return { ...UNLOADED };
		const now = this.startNow(request);
		if (now !== null) return now;
		const key = requestKey(request);
		const same = this.waiting.findIndex((e) => requestKey(e.job) === key);
		const found = this.waiting[same];
		if (found !== undefined) return { ticket: found.job.ticket, position: same + 1 };
		if (this.waiting.length >= CREWS_QUEUE_LIMIT) return { error: 'queue-full', message: `The queue is full (${CREWS_QUEUE_LIMIT} runs waiting).` };
		const entry = this.entry(request);
		this.waiting.push(entry);
		this.changed();
		return { ticket: entry.job.ticket, position: this.waiting.length };
	}

	/** Belegt die Schlange für Arbeit, die kein Lauf ist (Rückgängig): bis zur Freigabe startet nichts, `submit` reiht ein. `null`, wenn ein Lauf
	 *  oder eine Belegung aktiv ist. Die zurückgegebene Freigabe startet den nächsten wartenden Eintrag; ein zweiter Aufruf tut nichts. */
	hold(): (() => void) | null {
		if (this.dead || this.isBusy()) return null;
		const holder = {};
		this.holder = holder;
		this.changed();
		return () => {
			if (this.dead || this.holder !== holder) return;
			this.holder = null;
			const next = this.waiting.shift();
			if (next !== undefined) this.drive(this.claim(next));
			else this.changed();
		};
	}

	wait(ticket: string): Promise<CrewRunSummary | CrewsApiError> {
		if (this.dead) return Promise.resolve({ ...UNLOADED });
		const finished = this.done.get(ticket);
		if (finished !== undefined) return Promise.resolve({ ...finished });
		const entry = this.running?.entry.job.ticket === ticket ? this.running.entry : this.waiting.find((e) => e.job.ticket === ticket);
		if (entry === undefined) return Promise.resolve({ ...UNKNOWN_TICKET });
		return new Promise((resolve) => { entry.waiters.push(resolve); });
	}

	/** Entfernt einen wartenden Eintrag oder bricht den laufenden Lauf ab; `aborted: false`, wenn das Ticket schon beendet ist. */
	abort(ticket: string): { aborted: boolean } | CrewsApiError {
		if (this.dead) return { ...UNLOADED };
		if (this.running?.entry.job.ticket === ticket) {
			this.running.controller.abort();
			return { aborted: true };
		}
		const at = this.waiting.findIndex((e) => e.job.ticket === ticket);
		if (at !== -1) {
			const [entry] = this.waiting.splice(at, 1);
			if (entry !== undefined) this.settle([[entry, unstarted(entry.job, 'aborted', 'aborted')]]);
			this.changed();
			return { aborted: true };
		}
		return this.done.has(ticket) ? { aborted: false } : { ...UNKNOWN_TICKET };
	}

	/** Bricht den laufenden Lauf ab (Befehl, Knopf im Panel); `false`, wenn keiner läuft. */
	abortRunning(): boolean {
		if (this.running === null) return false;
		this.running.controller.abort();
		return true;
	}

	onFinished(cb: (summary: CrewRunSummary) => void): () => void {
		const sub = { cb };
		if (!this.dead) this.finishedSubs.push(sub);
		return () => { this.finishedSubs = this.finishedSubs.filter((s) => s !== sub); };
	}

	onProgress(cb: (progress: CrewRunProgress) => void): () => void {
		const sub = { cb };
		if (!this.dead) this.progressSubs.push(sub);
		return () => { this.progressSubs = this.progressSubs.filter((s) => s !== sub); };
	}

	/** Entladen: wartende Einträge verfallen, der laufende wird abgebrochen, jedes offene `wait` löst mit `unloaded` auf, Abonnenten fallen weg. */
	unload(): void {
		if (this.dead) return;
		this.dead = true;
		const open = [...(this.running === null ? [] : [this.running.entry]), ...this.waiting.splice(0)];
		this.running?.controller.abort();
		this.running = null;
		this.finishedSubs = [];
		this.progressSubs = [];
		for (const entry of open) for (const resolve of entry.waiters.splice(0)) resolve({ ...UNLOADED });
	}

	private entry(request: RunRequest): Entry {
		this.seq += 1;
		const confirmed = request.confirmed === undefined ? {} : { confirmed: [...request.confirmed] };
		return { job: { ticket: `${this.prefix}-${this.seq}`, crewId: request.crewId, caller: request.caller, notes: [...request.notes], ...confirmed }, waiters: [] };
	}

	private claim(entry: Entry): Running {
		const running = { entry, controller: new AbortController() };
		this.running = running;
		return running;
	}

	private drive(running: Running): void {
		const { job } = running.entry;
		// `new Promise` ruft `execute` sofort (synchron) und macht aus einem synchronen Wurf eine Ablehnung.
		const result = new Promise<JobOutcome>((resolve) => {
			resolve(this.deps.execute({ ...job, notes: [...job.notes] }, running.controller.signal, (taskIndex, taskTotal) => {
				if (this.running !== running) return;
				deliver(this.progressSubs, { ticket: job.ticket, crewId: job.crewId, taskIndex, taskTotal });
			}));
		});
		this.changed();
		void result
			.catch((): JobOutcome => ({ runId: null, status: 'failed', writes: 0, planned: 0, errorKind: 'io', durationS: 0 }))
			.then((outcome) => { this.finish(running, outcome); });
	}

	private finish(running: Running, outcome: JobOutcome): void {
		if (this.dead || this.running !== running) return;
		this.running = null;
		const { job } = running.entry;
		const refusal = outcome.status === 'refused' && outcome.errorKind !== null && REFUSES_ALL.has(outcome.errorKind) ? outcome.errorKind : null;
		const closing = refusal === null ? [] : this.waiting.splice(0);
		// Der nächste Eintrag ist belegt, BEVOR Abonnenten gerufen werden: wer dort neu startet, reiht sich hinten ein.
		const nextEntry = this.waiting.shift();
		const next = nextEntry === undefined ? null : this.claim(nextEntry);
		const ran: Ended = [running.entry, {
			ticket: job.ticket, runId: outcome.runId, crewId: job.crewId, caller: job.caller, status: outcome.status,
			writes: outcome.writes, planned: outcome.planned, errorKind: outcome.errorKind, durationS: outcome.durationS,
		}];
		this.settle([ran, ...closing.map((entry): Ended => [entry, unstarted(entry.job, 'refused', refusal ?? 'io')])]);
		if (refusal !== null && closing.length > 0) quietly(() => { this.deps.queueClosed(closing.length, refusal); });
		if (next !== null && !this.dead) this.drive(next);
		else this.changed();
	}

	/** Erst alle als beendet eintragen, dann zustellen: ein Abonnent des ersten darf nach jedem anderen fragen. */
	private settle(ended: readonly Ended[]): void {
		for (const [, summary] of ended) {
			this.done.set(summary.ticket, summary);
			if (this.done.size > FINISHED_KEPT) {
				const oldest = this.done.keys().next().value;
				if (oldest !== undefined) this.done.delete(oldest);
			}
		}
		for (const [entry, summary] of ended) {
			for (const resolve of entry.waiters.splice(0)) resolve({ ...summary });
			deliver(this.finishedSubs, summary);
		}
	}

	private changed(): void {
		quietly(() => { this.deps.changed(); });
	}
}

/** Zusammenfassung eines Eintrags, der die Schlange nie verlassen hat. */
function unstarted(job: RunJob, status: 'aborted' | 'refused', errorKind: string): CrewRunSummary {
	return { ticket: job.ticket, runId: null, crewId: job.crewId, caller: job.caller, status, writes: 0, planned: 0, errorKind, durationS: 0 };
}

/** Zwei Einträge sind derselbe, wenn Crew, Pfadmenge und bestätigte Pfade gleich sind; Reihenfolge und Aufrufer zählen nicht. Ein bestätigter
 *  Eintrag verschmilzt nie mit einem unbestätigten: dessen Lauf prüfte die Bestätigung nicht. */
function requestKey(r: RunRequest): string {
	return JSON.stringify([r.crewId, [...new Set(r.notes)].sort(), r.confirmed === undefined ? null : [...r.confirmed].sort()]);
}

/** Jeder Abonnent bekommt eine eigene Kopie und läuft für sich: wirft einer, stört er weder den Lauf noch die anderen. */
function deliver<T extends object>(subs: readonly Subscriber<T>[], value: T): void {
	for (const sub of [...subs]) quietly(() => { sub.cb({ ...value }); });
}

function quietly(run: () => void): void {
	try {
		run();
	} catch (e) {
		console.error('vault-crews: Rückruf der Lauf-Schlange warf', e);
	}
}
