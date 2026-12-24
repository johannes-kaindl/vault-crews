// vendored from code-kit@0.143.0, src/ts/pure/run-queue.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Origin: obsidian-kit `apps/vault-crews/core/run-queue.ts` (Welle 48, E36). The one entry point for all runs of a plugin (panel,
// command, timer, neighbour API): one run at a time, before it a queue in memory (FIFO, bounded, no duplicate waiting entry). Every
// run gets a ticket; `wait` and the `finished` and progress subscribers speak about all of them. The queue is not persisted.
// What a request, an outcome and a summary look like is the caller's: see `RunQueueOptions`. For "one run, no queue" use `run-slot`.
import { createSignal } from "./typed-emitter";

/** A queued request with the ticket the queue gave it. */
export type QueuedJob<R> = R & { ticket: string };

/** `position` 0: the run has started; n: n-th of the waiting entries. */
export interface RunTicket { ticket: string; position: number }

/** `callback-failed`: a mapping of the caller (`summarize`, `unstarted`, `failed`) threw, so the run or entry has ended
 *  without a summary. */
export type RunQueueErrorCode = "unloaded" | "unknown-ticket" | "queue-full" | "callback-failed";

/** Errors are values; no method of the queue throws one. */
export interface RunQueueError { error: RunQueueErrorCode; message: string }

/** `R` the request, `O` what a run returns, `S` the summary that `wait` and `finished` hand out, `P` one progress report.
 *  `summarize`, `unstarted`, `failed` and `closesQueue` are plain mappings and should not throw. If one does, the error goes
 *  to `onError` and the queue goes on: a throwing `closesQueue` closes nothing; after a throwing `summarize`, `unstarted`
 *  or `failed` that entry ends without a summary (`wait` resolves with `callback-failed`, `onFinished` stays silent). */
export interface RunQueueOptions<R extends object, O, S extends object, P extends object> {
  /** Runs one job. Called synchronously at the start; a throw or rejection ends the job with `failed(error)`. A run that
   *  does not heed the abort signal and never settles occupies the queue for good. */
  execute(job: QueuedJob<R>, signal: AbortSignal, progress: (report: P) => void): Promise<O>;
  summarize(job: QueuedJob<R>, outcome: O): S;
  /** The summary of an entry that never left the queue: aborted while waiting, or refused because `closesQueue` closed the queue. */
  unstarted(job: QueuedJob<R>, status: "aborted" | "refused", errorKind: string): S;
  failed(error: unknown): O;
  /** A non-null error kind closes every waiting entry as refused with it: a refusal whose cause would hit every further run. */
  closesQueue?(outcome: O): string | null;
  /** Two requests with the same key are one waiting entry; the running one does not count. */
  key(request: R): string;
  /** A copy the caller cannot reach into, of the request at `submit` and of the job handed out. Default: a shallow copy. */
  copy?<T extends R>(request: T): T | R;
  /** `closesQueue` closed `count` waiting entries. */
  queueClosed?(count: number, errorKind: string): void;
  /** Running state or queue changed (for a display). */
  changed?(): void;
  /** Start time in the ticket prefix: after a reload an old ticket cannot meet a new one. */
  now(): number;
  /** Most waiting entries; the running one does not count. */
  limit: number;
  /** Finished tickets that `wait` still knows; older ones are `unknown-ticket`. Default `FINISHED_KEPT`. */
  keptFinished?: number;
  /** Default `"run"`. */
  ticketPrefix?: string;
  messages?: Partial<Record<RunQueueErrorCode, string>>;
  /** A subscriber or a callback of these options threw. Default `console.error`. */
  onError?(error: unknown): void;
}

export const FINISHED_KEPT = 200;

/** `failed` threw: there is no outcome. */
const NO_OUTCOME: unique symbol = Symbol("no-outcome");

interface Entry<R, S> { job: QueuedJob<R>; waiters: ((result: S | RunQueueError) => void)[] }
interface Running<R, S> { entry: Entry<R, S>; controller: AbortController }
/** A `null` summary: a mapping threw. */
type Ended<R, S> = [Entry<R, S>, S | null];

export class RunQueue<R extends object, O, S extends object, P extends object = Record<never, never>> {
  private running: Running<R, S> | null = null;
  /** Taken without a run (`hold`); the object tells one hold from a later one. */
  private holder: object | null = null;
  private readonly waiting: Entry<R, S>[] = [];
  private readonly done = new Map<string, S | RunQueueError>();
  private readonly finishedSubs;
  private readonly progressSubs;
  private seq = 0;
  private dead = false;
  private readonly prefix: string;

  constructor(private readonly options: RunQueueOptions<R, O, S, P>) {
    this.prefix = `${options.ticketPrefix ?? "run"}-${options.now().toString(36)}`;
    const onListenerError = (error: unknown): void => this.report(error);
    this.finishedSubs = createSignal<S>({ onListenerError });
    this.progressSubs = createSignal<P & { ticket: string }>({ onListenerError });
  }

  get unloaded(): boolean { return this.dead; }

  isBusy(): boolean { return this.running !== null || this.holder !== null; }

  status(): { running: QueuedJob<R> | null; queued: number } {
    const job = this.running?.entry.job;
    return { running: job === undefined ? null : this.copyJob(job, job.ticket), queued: this.waiting.length };
  }

  /** Starts now or not at all (`null` while a run or a hold is active, or after `unload`). */
  startNow(request: R): RunTicket | null {
    if (this.dead || this.isBusy() || this.waiting.length > 0) return null;
    const running = this.claim(this.entry(request));
    this.drive(running);
    return { ticket: running.entry.job.ticket, position: 0 };
  }

  /** Starts now or queues. A request equal to a waiting one (`key`) gets that ticket, also when the queue is full. */
  submit(request: R): RunTicket | RunQueueError {
    if (this.dead) return this.error("unloaded");
    const now = this.startNow(request);
    if (now !== null) return now;
    const key = this.options.key(request);
    const same = this.waiting.findIndex((e) => this.options.key(e.job) === key);
    const found = this.waiting[same];
    if (found !== undefined) return { ticket: found.job.ticket, position: same + 1 };
    if (this.waiting.length >= this.options.limit) return this.error("queue-full");
    const entry = this.entry(request);
    this.waiting.push(entry);
    this.changed();
    return { ticket: entry.job.ticket, position: this.waiting.length };
  }

  /** Takes the queue for work that is no run (an undo): until the release nothing starts, `submit` queues. `null` while a run or a
   *  hold is active. The release starts the next waiting entry; a second call does nothing. */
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

  wait(ticket: string): Promise<S | RunQueueError> {
    if (this.dead) return Promise.resolve(this.error("unloaded"));
    const finished = this.done.get(ticket);
    if (finished !== undefined) return Promise.resolve({ ...finished });
    const entry = this.running?.entry.job.ticket === ticket ? this.running.entry : this.waiting.find((e) => e.job.ticket === ticket);
    if (entry === undefined) return Promise.resolve(this.error("unknown-ticket"));
    return new Promise((resolve) => { entry.waiters.push(resolve); });
  }

  /** Removes a waiting entry or aborts the running job's signal; `aborted: false` for a ticket that has already ended. */
  abort(ticket: string): { aborted: boolean } | RunQueueError {
    if (this.dead) return this.error("unloaded");
    if (this.running?.entry.job.ticket === ticket) {
      this.running.controller.abort();
      return { aborted: true };
    }
    const at = this.waiting.findIndex((e) => e.job.ticket === ticket);
    if (at !== -1) {
      const [entry] = this.waiting.splice(at, 1);
      if (entry !== undefined) this.settle([[entry, this.mapped(() => this.options.unstarted(entry.job, "aborted", "aborted"))]]);
      this.changed();
      return { aborted: true };
    }
    return this.done.has(ticket) ? { aborted: false } : this.error("unknown-ticket");
  }

  /** Aborts the running job (a command, a button); `false` when none runs. */
  abortRunning(): boolean {
    if (this.running === null) return false;
    this.running.controller.abort();
    return true;
  }

  /** Every subscriber gets its own copy of the summary; a throwing one disturbs neither the run nor the others. */
  onFinished(cb: (summary: S) => void): () => void {
    if (this.dead) return () => {};
    return this.finishedSubs.on((summary) => cb({ ...summary }));
  }

  onProgress(cb: (progress: P & { ticket: string }) => void): () => void {
    if (this.dead) return () => {};
    return this.progressSubs.on((progress) => cb({ ...progress }));
  }

  /** Teardown: waiting entries lapse, the running job is aborted, every open `wait` resolves with `unloaded`, subscribers are dropped. */
  unload(): void {
    if (this.dead) return;
    this.dead = true;
    const open = [...(this.running === null ? [] : [this.running.entry]), ...this.waiting.splice(0)];
    this.running?.controller.abort();
    this.running = null;
    this.finishedSubs.clear();
    this.progressSubs.clear();
    for (const entry of open) for (const resolve of entry.waiters.splice(0)) resolve(this.error("unloaded"));
  }

  private error(code: RunQueueErrorCode): RunQueueError {
    const own: Record<RunQueueErrorCode, string> = {
      unloaded: "The run queue was unloaded.",
      "unknown-ticket": "Unknown ticket.",
      "queue-full": `The queue is full (${this.options.limit} runs waiting).`,
      "callback-failed": "The run ended, but its summary could not be built.",
    };
    return { error: code, message: this.options.messages?.[code] ?? own[code] };
  }

  private copyJob(request: R, ticket: string): QueuedJob<R> {
    const copied: R = this.options.copy?.(request) ?? { ...request };
    return { ...copied, ticket };
  }

  private entry(request: R): Entry<R, S> {
    this.seq += 1;
    return { job: this.copyJob(request, `${this.prefix}-${this.seq}`), waiters: [] };
  }

  private claim(entry: Entry<R, S>): Running<R, S> {
    const running = { entry, controller: new AbortController() };
    this.running = running;
    return running;
  }

  private drive(running: Running<R, S>): void {
    const { job } = running.entry;
    // `new Promise` calls `execute` synchronously and turns a synchronous throw into a rejection.
    const result = new Promise<O>((resolve) => {
      resolve(this.options.execute(this.copyJob(job, job.ticket), running.controller.signal, (report) => {
        if (this.running !== running) return;
        this.progressSubs.emit({ ...report, ticket: job.ticket });
      }));
    });
    this.changed();
    void result
      .catch((error: unknown): O | typeof NO_OUTCOME => {
        try {
          return this.options.failed(error);
        } catch (thrown) {
          this.report(thrown);
          return NO_OUTCOME;
        }
      })
      .then((outcome) => { this.finish(running, outcome); });
  }

  private finish(running: Running<R, S>, outcome: O | typeof NO_OUTCOME): void {
    if (this.dead || this.running !== running) return;
    this.running = null;
    const refusal = outcome === NO_OUTCOME ? null : this.mapped(() => this.options.closesQueue?.(outcome) ?? null);
    const closing = refusal === null ? [] : this.waiting.splice(0);
    // The next entry is taken BEFORE subscribers are called: who starts anew there queues at the end.
    const nextEntry = this.waiting.shift();
    const next = nextEntry === undefined ? null : this.claim(nextEntry);
    const ran: Ended<R, S> = [running.entry, outcome === NO_OUTCOME ? null : this.mapped(() => this.options.summarize(running.entry.job, outcome))];
    this.settle([ran, ...closing.map((entry): Ended<R, S> => [entry, this.mapped(() => this.options.unstarted(entry.job, "refused", refusal ?? ""))])]);
    if (refusal !== null && closing.length > 0) this.quietly(() => { this.options.queueClosed?.(closing.length, refusal); });
    if (next !== null && !this.dead) this.drive(next);
    else this.changed();
  }

  /** First mark all as finished, then deliver: a subscriber of the first one may ask about any other. */
  private settle(ended: readonly Ended<R, S>[]): void {
    const kept = this.options.keptFinished ?? FINISHED_KEPT;
    for (const [entry, summary] of ended) {
      this.done.set(entry.job.ticket, summary ?? this.error("callback-failed"));
      if (this.done.size > kept) {
        const oldest = this.done.keys().next().value;
        if (oldest !== undefined) this.done.delete(oldest);
      }
    }
    for (const [entry, summary] of ended) {
      for (const resolve of entry.waiters.splice(0)) resolve(summary === null ? this.error("callback-failed") : { ...summary });
      if (summary !== null) this.finishedSubs.emit(summary);
    }
  }

  private changed(): void {
    this.quietly(() => { this.options.changed?.(); });
  }

  /** A mapping of the caller; `null` (reported) when it throws. */
  private mapped<T>(run: () => T): T | null {
    try {
      return run();
    } catch (error) {
      this.report(error);
      return null;
    }
  }

  private report(error: unknown): void {
    try {
      if (this.options.onError !== undefined) this.options.onError(error);
      else console.error("run-queue: a callback failed", error);
    } catch (thrown) {
      // A throwing `onError` must not stop the queue.
      console.error("run-queue: onError failed", thrown);
    }
  }

  private quietly(run: () => void): void {
    try {
      run();
    } catch (error) {
      this.report(error);
    }
  }
}
