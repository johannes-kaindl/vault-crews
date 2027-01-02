// vendored from obsidian-kit@0.178.1, src/apps/vault-crews/core/run-result.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Was sich aus einem Lauf-Zustand ableitet: Ergebnis, Status, Fehlerklasse eines Aktions-Schritts. Geteilt von Lauf und Anwenden. Pure. */
import { globMatch } from '../../../kit/glob-match';
import { normalizeVaultPath } from './paths';
import type { ActionOutcome, ErrorKind, FileChange, RunResult, RunState, RunStatus, TaskRecord } from './types';

/** Rechenzeit ohne Wartezeit: Start bis Planung fertig, plus Klick bis Ende. */
export function activeMs(state: RunState): number {
	const { startedAt, endedAt, pendingSince, decidedAt } = state;
	if (pendingSince === undefined) return endedAt === null ? 0 : endedAt - startedAt;
	const after = endedAt === null || decidedAt === undefined ? 0 : endedAt - decidedAt;
	return pendingSince - startedAt + after;
}

/** Die einzige übergebene Notiz, wenn sie außerhalb des `write_scope` liegt und ein Schreibversuch auf sie abgelehnt wurde; sonst null.
 *  Gelesen aus dem Zustand (nach dem Schreiben geschwärzt), damit nichts Ungeschwärztes in Notice oder data.json gerät. */
function inputOutsideScope(state: RunState, scope: readonly string[] | undefined): string | null {
	const notes = state.input?.notes ?? [];
	const only = notes.length === 1 ? notes[0] : undefined;
	if (only === undefined || scope === undefined || scope.some((g) => globMatch(g, only))) return null;
	const same = (p: string): boolean => {
		try { return normalizeVaultPath(p) === only; } catch { return false; }
	};
	return state.tasks.some((r) => r.outcomes.some((o) => o.result === 'rejected' && same(o.action.path))) ? only : null;
}

/** Wie viele Dateien der Lauf geschrieben hat, die jetzt anders sind: dieselbe Zahl für Karte, Meldung, CLI und run.md. */
export function writtenCount(state: Pick<RunState, 'writeRegister' | 'unchanged'>): number {
	const same = new Set(state.unchanged ?? []);
	return new Set(state.writeRegister.filter((p) => !same.has(p))).size;
}

export function runResultOf(state: RunState, writeScope?: readonly string[], changes?: FileChange[]): RunResult {
	const status = state.status === 'running' || state.status === 'applying' ? 'failed' : state.status;
	const outside = inputOutsideScope(state, writeScope);
	const writes = writtenCount(state);
	return {
		...(outside !== null ? { inputOutsideScope: outside } : {}),
		runId: state.runId,
		status,
		undoable: state.writeRegister.length > 0,
		writes,
		...(changes !== undefined && changes.length > 0 ? { changes } : {}),
		durationS: Math.round(activeMs(state) / 1000),
		...(status === 'pending' ? { planned: state.tasks.flatMap((r) => r.outcomes).filter((o) => o.result === 'planned').length } : {}),
		errorTask: state.errorTask,
		errorKind: state.errorKind,
		alwaysOnThinker: state.alwaysOnThinker,
		emptyCollector: state.tasks.find((r) => r.collected?.count === 0)?.collected?.source ?? null,
		models: state.tasks.flatMap((r) => (r.kind === 'llm' && r.model !== null && r.model !== '' ? [{ taskId: r.taskId, model: r.model }] : [])),
	};
}

export function finalStatusOf(state: RunState, end: { aborted: boolean; stopped: boolean }): RunStatus {
	if (end.aborted) return 'aborted';
	if (end.stopped) return 'failed';
	const degraded = state.tasks.some(
		(r) => r.status === 'skipped' || r.outcomes.some((o) => o.result !== 'applied' && o.result !== 'declined') || (r.notes?.some((n) => n.status !== 'ok') ?? false),
	);
	return degraded ? 'partial' : 'ok';
}

export function actionsErrorKind(outcomes: readonly ActionOutcome[]): ErrorKind {
	const reasons = outcomes.map((o) => o.reason ?? '');
	if (reasons.some((r) => r.includes('write_limit'))) return 'write_limit';
	if (reasons.some((r) => r.includes('consistency'))) return 'consistency';
	// Sind ALLE Aktionen abgelehnt oder veraltet, trägt keine den Vermerk der Schwelle (es bleibt keine, die sie umschreiben könnte). Ein
	// gescheiterter Aufgabenschritt ohne `failed` und ohne Schreiblimit ist dann immer die Konsistenz-Schwelle, kein Dateifehler.
	if (!outcomes.some((o) => o.result === 'failed') && outcomes.some((o) => o.result === 'rejected' || o.result === 'stale')) return 'consistency';
	return 'io';
}

/** Synthetischer Protokoll-Eintrag für Preflight-Verweigerungen / Commit-Fehler:
 *  surft den Grund in run.md, ohne einen echten Task zu erfinden (taskId 'preflight'). */
export function protocolFailure(atMs: number, kind: ErrorKind, message: string): TaskRecord {
	return {
		taskId: 'preflight', kind: 'collector', status: 'failed', startedAt: atMs, endedAt: atMs,
		model: null, promptHash: null, thinkTokens: 0, artifactJson: null, outcomes: [],
		error: { kind, message },
	};
}
