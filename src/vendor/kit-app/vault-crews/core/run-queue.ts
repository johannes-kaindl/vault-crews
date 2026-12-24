// vendored from obsidian-kit@0.164.3, src/apps/vault-crews/core/run-queue.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Der eine Startweg aller Läufe (Seitenleiste, Befehl, Intervall, Plugin-API): die Schlange selbst ist der Baustein `run-queue` aus code-kit;
 *  hier steht nur, was vault-crews ihr mitgibt: Anfrage, Ergebnis, Zusammenfassung, Schlüssel eines doppelten Eintrags, Verweigerungen, die
 *  jeden Lauf treffen, und die Texte. Ein Lauf zur Zeit, davor eine Schlange im Speicher (FIFO, höchstens `CREWS_QUEUE_LIMIT` wartende). */
import { RunQueue as KitRunQueue, type QueuedJob } from '../../../kit/run-queue';
import { CREWS_QUEUE_LIMIT, type CrewRunSummary } from '../../../kit/vault-crews-source';

export { FINISHED_KEPT } from '../../../kit/run-queue';

/** Was ein Lauf braucht: die Crew, wer ihn startet, die übergebenen Notizpfade (leer ohne Übergabe). */
export interface RunRequest {
	crewId: string; caller: string; notes: string[];
	/** Nur `run_crew`: die bestätigten Pfade der Vorschau; der Lauf startet nicht, wenn die dann gelesene Crew mehr berühren kann. */
	confirmed?: string[];
}
export type RunJob = QueuedJob<RunRequest>;
/** Das Ergebnis eines gelaufenen Eintrags, ohne die Angaben, die die Schlange selbst führt. */
export type JobOutcome = Pick<CrewRunSummary, 'runId' | 'status' | 'writes' | 'planned' | 'errorKind' | 'durationS'>;
/** Was `progress` meldet, ohne das Ticket, das die Schlange ergänzt. */
export interface RunProgressReport { crewId: string; taskIndex: number; taskTotal: number }

export type RunQueue = KitRunQueue<RunRequest, JobOutcome, CrewRunSummary, RunProgressReport>;

export interface RunQueueDeps {
	/** Führt einen Lauf aus. Wird beim Start synchron gerufen; wirft er, endet der Eintrag als `failed`/`io`. */
	execute(job: RunJob, signal: AbortSignal, progress: (taskIndex: number, taskTotal: number) => void): Promise<JobOutcome>;
	/** Eine Verweigerung, die jeden Lauf trifft, hat `count` wartende Einträge geschlossen. */
	queueClosed(count: number, errorKind: string): void;
	/** Läuft-Zustand oder Schlange haben sich geändert (für die Anzeige). */
	changed(): void;
	now(): number;
}

/** Fehlerklassen einer Verweigerung, deren Ursache jeden weiteren Lauf ebenso trifft: kein Endpunkt, und `io` aus dem Preflight (die Lauf-Sperre). */
const REFUSES_ALL: ReadonlySet<string> = new Set(['endpoint_unreachable', 'io']);

/** Zwei Einträge sind derselbe, wenn Crew, Pfadmenge und bestätigte Pfade gleich sind; Reihenfolge und Aufrufer zählen nicht. Ein bestätigter
 *  Eintrag verschmilzt nie mit einem unbestätigten: dessen Lauf prüfte die Bestätigung nicht. */
function requestKey(r: RunRequest): string {
	return JSON.stringify([r.crewId, [...new Set(r.notes)].sort(), r.confirmed === undefined ? null : [...r.confirmed].sort()]);
}

export function createRunQueue(deps: RunQueueDeps): RunQueue {
	return new KitRunQueue<RunRequest, JobOutcome, CrewRunSummary, RunProgressReport>({
		execute: (job, signal, report) => deps.execute(job, signal, (taskIndex, taskTotal) => { report({ crewId: job.crewId, taskIndex, taskTotal }); }),
		summarize: (job, o) => ({
			ticket: job.ticket, runId: o.runId, crewId: job.crewId, caller: job.caller, status: o.status,
			writes: o.writes, planned: o.planned, errorKind: o.errorKind, durationS: o.durationS,
		}),
		unstarted: (job, status, errorKind) => ({ ticket: job.ticket, runId: null, crewId: job.crewId, caller: job.caller, status, writes: 0, planned: 0, errorKind, durationS: 0 }),
		failed: (): JobOutcome => ({ runId: null, status: 'failed', writes: 0, planned: 0, errorKind: 'io', durationS: 0 }),
		closesQueue: (o) => (o.status === 'refused' && o.errorKind !== null && REFUSES_ALL.has(o.errorKind) ? o.errorKind : null),
		key: requestKey,
		copy: (r) => ({ ...r, notes: [...r.notes], ...(r.confirmed === undefined ? {} : { confirmed: [...r.confirmed] }) }),
		queueClosed: (count, errorKind) => { deps.queueClosed(count, errorKind); },
		changed: () => { deps.changed(); },
		now: () => deps.now(),
		limit: CREWS_QUEUE_LIMIT,
		// Die Startzeit im Ticket: nach einem Neuladen kann ein altes Ticket nicht mit einem neuen zusammenfallen.
		ticketPrefix: 'crews',
		messages: { unloaded: 'Vault Crews was unloaded.' },
		onError: (e) => { console.error('vault-crews: Rückruf der Lauf-Schlange warf', e); },
	});
}

/** Der Stand für die Plugin-API v1 (`{ticket, crewId}`): die Schlange gibt den ganzen Eintrag zurück, die API nur diese zwei Felder. */
export function queueStatus(queue: RunQueue): { running: { ticket: string; crewId: string } | null; queued: number } {
	const { running, queued } = queue.status();
	return { running: running === null ? null : { ticket: running.ticket, crewId: running.crewId }, queued };
}
