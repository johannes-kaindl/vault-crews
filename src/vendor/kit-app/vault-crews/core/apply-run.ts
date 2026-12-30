// vendored from obsidian-kit@0.172.0, src/apps/vault-crews/core/apply-run.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Einen wartenden Lauf anwenden oder verwerfen. Geschrieben wird mit derselben Sperre, derselben Schwärzung, denselben
 *  Sicherungs-Haken und demselben Executor wie im direkten Lauf; Endpunkt und Modell werden nicht angesprochen. Pure: nur über Ports. */
import { t } from '../../../kit/i18n';
import { errorMessage } from '../../../kit/error-message';
import { AGENT_LIBRARY_DEFAULT_FOLDER, isAgentLibraryProtected } from '../../../kit/agent-library';
import { isKodaProtected } from '../../../kit/koda-protected';
import { executeActions, type ExecutorContext } from './action-executor';
import { readTeam } from './crew-run';
import { buildDenylist } from './paths';
import { persistRun, RedactionFailed, releaseRunLock, takeRunLock } from './run-files';
import { actionsErrorKind, finalStatusOf, protocolFailure, runResultOf } from './run-result';
import { parseWaitingRun, type WaitingRun } from './waiting-run';
import { WriteSession } from './write-session';
import type { ClockPort } from '../../../kit/clock';
import type { MetadataPort, RunEvent, RunReporter, SnapshotStore, VaultPort } from './ports';
import type { Action, ActionOutcome, ResolvedAction, RunLimits, RunResult, RunState, TaskRecord, TeamDef } from './types';

export interface ApplyDeps {
	vault: VaultPort; meta: MetadataPort; snapshot: SnapshotStore; clock: ClockPort; reporter: RunReporter; abort: AbortSignal;
	settings: { crewRoot: string; configDir: string; limits: RunLimits; undoHistoryDepth: number; redactKeys: readonly (string | undefined)[] };
	safeName?: (segment: string) => string;
	/** Wie `RunDeps.kodaFolder`. */
	kodaFolder?: () => Promise<string | null>;
	/** Wie `RunDeps.libraryFolder`. */
	libraryFolder?: () => Promise<string | null>;
}
/** Der Lauf bleibt wartend (oder ist es nicht mehr: `not_pending`). Nichts wurde geschrieben. */
export interface ApplyRefusal { refused: 'not_pending' | 'changed' | 'locked' | 'crew_missing' | 'crew_invalid' | 'links_not_followed' | 'io'; message: string }

type StoreDeps = Pick<ApplyDeps, 'vault' | 'settings'>;

const refusal = (refused: ApplyRefusal['refused'], message: string): ApplyRefusal => ({ refused, message });
const persist = (state: RunState, deps: StoreDeps): Promise<void> =>
	persistRun(state, { vault: deps.vault, crewRoot: deps.settings.crewRoot, redactKeys: deps.settings.redactKeys });

/** `state.json` frisch von der Platte: nur ein lesbarer, noch wartender Lauf kommt zurück. */
async function readPending(runId: string, deps: StoreDeps): Promise<WaitingRun | ApplyRefusal> {
	let raw: unknown;
	try {
		raw = JSON.parse(await deps.vault.read(`${deps.settings.crewRoot}/runs/${runId}/state.json`));
	} catch (e) {
		return refusal('io', t('apply.unreadable', errorMessage(e)));
	}
	return parseWaitingRun(raw, runId) ?? refusal('not_pending', t('apply.notPending'));
}

/** Was die Karte zu einer Aktion zeigt, als ein Text zum Vergleichen. */
export const shownAs = (o: ActionOutcome): string => JSON.stringify([o.action, o.resolved ?? null]);

/** Was noch geplant ist, wird nicht geschrieben. */
function declinePlanned(state: RunState, reason: string): void {
	for (const rec of state.tasks) {
		rec.outcomes = rec.outcomes.map((o) => (o.result === 'planned' ? { action: o.action, result: 'declined', reason } : o));
	}
}

export async function discardRun(runId: string, deps: Pick<ApplyDeps, 'vault' | 'clock' | 'settings'>): Promise<ApplyRefusal | null> {
	const run = await readPending(runId, deps);
	if ('refused' in run) return run;
	const { state } = run;
	declinePlanned(state, t('why.discarded'));
	state.decidedAt = state.endedAt = deps.clock.now();
	state.status = 'aborted';
	try { await persist(state, deps); } catch (e) { return refusal('io', errorMessage(e)); }
	return null;
}

/** Was vor dem ersten Schreiben feststehen muss. */
interface Ready { run: WaitingRun; team: TeamDef; kodaFolder: string | null; libraryFolder: string }

async function prepare(runId: string, accepted: ReadonlySet<string>, deps: ApplyDeps, shown?: ReadonlyMap<string, string>): Promise<Ready | ApplyRefusal> {
	const run = await readPending(runId, deps);
	if ('refused' in run) return run;
	const { crewRoot, configDir, limits } = deps.settings;
	// Ein Sync kann `state.json` zwischen Anzeige und Klick ersetzen: geschrieben wird nur, was die Karte gezeigt hat.
	if (shown !== undefined && run.actions.some((a) => accepted.has(a.id) && shown.get(a.id) !== shownAs(a.outcome))) {
		return refusal('changed', t('apply.changed'));
	}
	// Die Crew-Datei wird frisch gelesen, nie über den Pfad aus `state.json`.
	const found = await readTeam(run.teamId, { meta: deps.meta, crewRoot, denylist: buildDenylist(configDir, crewRoot), maxima: limits });
	if (found.kind === 'unknown') return refusal('crew_missing', t('apply.crewMissing', run.teamId));
	if (found.kind === 'invalid') return refusal('crew_invalid', t('apply.crewInvalid', found.message));
	const moves = run.actions.some((a) => accepted.has(a.id) && a.outcome.result === 'planned' && a.outcome.action.type === 'note.move');
	if (moves) {
		let follows = false;
		try { follows = deps.vault.linksFollowMoves(); } catch { follows = false; }
		if (!follows) return refusal('links_not_followed', t('run.linksNotFollowed'));
	}
	const kodaFolder = (await deps.kodaFolder?.()) ?? null;
	const libraryFolder = (await deps.libraryFolder?.()) ?? AGENT_LIBRARY_DEFAULT_FOLDER;
	return { run, team: found.team, kodaFolder, libraryFolder };
}

/** `shown`: je gewählter Aktion der Stand, den der Aufrufer angezeigt hat ({@link shownAs}). */
export async function applyRun(runId: string, accepted: ReadonlySet<string>, deps: ApplyDeps, shown?: ReadonlyMap<string, string>): Promise<RunResult | ApplyRefusal> {
	const { crewRoot, limits } = deps.settings;
	const clickedAt = deps.clock.now();
	try {
		const lock = await takeRunLock(
			{ vault: deps.vault, crewRoot, now: () => deps.clock.now(), wallClockMs: limits.wallClockMs },
			{ runId: () => Promise.resolve(runId), startedAt: clickedAt },
		);
		if (lock === null) return refusal('locked', t('run.locked'));
	} catch (e) {
		return refusal('io', errorMessage(e));
	}
	const release = async (): Promise<void> => {
		try { await releaseRunLock(deps.vault, crewRoot, runId); } catch { /* best effort */ }
	};

	let ready: Ready;
	try {
		const prepared = await prepare(runId, accepted, deps, shown);
		if ('refused' in prepared) { await release(); return prepared; }
		ready = prepared;
		const { state } = prepared.run;
		for (const a of prepared.run.actions) {
			if (a.outcome.result === 'planned' && !accepted.has(a.id)) Object.assign(a.outcome, { result: 'declined', reason: t('why.notChosen') });
		}
		state.decidedAt = clickedAt;
		state.status = 'applying';
		// Erst mit diesem Stand auf der Platte darf geschrieben werden.
		await persist(state, deps);
	} catch (e) {
		await release();
		return refusal('io', errorMessage(e));
	}
	return write(ready, deps, release);
}

async function write({ run, team, kodaFolder, libraryFolder }: Ready, deps: ApplyDeps, release: () => Promise<void>): Promise<RunResult> {
	const { state } = run;
	const decidedAt = state.decidedAt ?? deps.clock.now();
	const { crewRoot, configDir, limits, undoHistoryDepth } = deps.settings;
	const session = new WriteSession(
		{ runId: () => state.runId, teamId: state.teamId, createdAt: () => decidedAt },
		{ vault: deps.vault, snapshot: deps.snapshot, now: () => deps.clock.now() },
	);
	const emit = (e: RunEvent): void => {
		try { deps.reporter.emit(e); } catch (error) { console.error('vault-crews: Reporter warf beim Anwenden', error); }
	};
	const end = { aborted: false, stopped: false };
	const seal = (): Promise<void> => session.seal(state.writeRegister, undoHistoryDepth);
	const finish = (): RunResult => {
		const result = runResultOf(state, team.writeScope, session.changes(state.writeRegister));
		emit({ type: 'runFinished', result });
		return result;
	};

	try {
		emit({ type: 'runStarted', runId: state.runId, teamId: state.teamId });
		const steps = state.plan ?? [];
		for (const [index, step] of steps.entries()) {
			const rec = state.tasks.find((r): r is TaskRecord => r.taskId === step.taskId && r.kind === 'actions');
			const chosen = rec?.outcomes.flatMap((o, at) => (o.result === 'planned' ? [{ at, o }] : [])) ?? [];
			if (rec === undefined || chosen.length === 0) continue;
			// Abbruch und Wanduhr (ab dem Klick) wie im direkten Lauf.
			if (deps.abort.aborted || deps.clock.now() - decidedAt > limits.wallClockMs) {
				end.aborted = true;
				state.errorTask = step.taskId;
				state.errorKind = 'aborted';
				break;
			}
			emit({ type: 'taskStarted', taskId: step.taskId, index: index + 1, total: steps.length });
			const task = team.tasks.find((x) => x.id === step.taskId);
			if (task?.kind !== 'actions') {
				for (const { o } of chosen) Object.assign(o, { result: 'rejected', reason: t('why.stepGone', step.taskId) });
			} else {
				const actions: Action[] = chosen.map(({ o }) => o.action);
				const expected = new Map<Action, ResolvedAction>(chosen.flatMap(({ o }) => (o.resolved === undefined ? [] : [[o.action, o.resolved]])));
				const ctx: ExecutorContext = {
					protectedPath: (path) => isKodaProtected(path, kodaFolder) || isAgentLibraryProtected(path, libraryFolder),
					team, task, limits,
					writtenPaths: new Set(state.writeRegister),
					...(deps.safeName !== undefined ? { safeName: deps.safeName } : {}),
					sources: step.sources,
					slugTables: step.slugTables,
					denylist: buildDenylist(configDir, crewRoot),
					expected,
					...session.hooks,
				};
				const res = await executeActions(actions, ctx, deps.vault);
				res.outcomes.forEach((outcome, i) => { const at = chosen[i]?.at; if (at !== undefined) rec.outcomes[at] = outcome; });
				session.register(state.writeRegister, res.writes, res.moves);
				if (res.taskFailed) {
					const kind = actionsErrorKind(res.outcomes);
					rec.status = 'failed';
					rec.error = { kind, message: t('run.actionsFailed', kind) };
					state.errorTask = step.taskId;
					state.errorKind = kind;
					end.stopped = true;
				}
			}
			for (const { at } of chosen) { const outcome = rec.outcomes[at]; if (outcome !== undefined) emit({ type: 'actionApplied', outcome }); }
			await persist(state, deps);
			emit({ type: 'taskFinished', taskId: step.taskId, status: rec.status });
			if (end.stopped) break;
		}
		if (end.stopped || end.aborted) declinePlanned(state, t('why.stepFailed', state.errorTask ?? ''));
		await release();
		state.status = finalStatusOf(state, end);
		state.endedAt = deps.clock.now();
		state.unchanged = session.unchanged(state.writeRegister);
		await persist(state, deps);
		try {
			await seal();
		} catch (e) {
			state.errorKind ??= 'io';
			state.tasks.push(protocolFailure(deps.clock.now(), 'io', t('run.snapshotFailed', errorMessage(e))));
			await persist(state, deps);
		}
		return finish();
	} catch (e) {
		await release();
		declinePlanned(state, t('why.stepFailed', state.errorTask ?? ''));
		state.status = 'failed';
		state.errorKind = 'io';
		state.endedAt = deps.clock.now();
		try { await seal(); } catch { /* best effort */ }
		if (!(e instanceof RedactionFailed)) {
			state.tasks.push(protocolFailure(state.endedAt, 'io', t('run.crashed', errorMessage(e))));
			try { await persist(state, deps); } catch { /* best effort */ }
		} else {
			console.error(`vault-crews: ${e.message}`);
		}
		return finish();
	}
}
