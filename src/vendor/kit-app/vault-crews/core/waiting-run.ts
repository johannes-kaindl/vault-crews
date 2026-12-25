// vendored from obsidian-kit@0.169.0, src/apps/vault-crews/core/waiting-run.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Wartende Läufe aus den Lauf-Ordnern lesen. `state.json` entscheidet; sie liegt im Vault (Sync, Handarbeit), darum wird jedes Feld
 *  geprüft, das Anzeige, Protokoll oder Anwenden benutzen. Pure: nur über Ports. */
import { t } from '../../../kit/i18n';
import { isFiniteNumber, isString } from '../../../kit/read-value';
import { isPlainObject } from '../../../kit/settings_schema';
import type { MetadataPort, VaultPort } from './ports';
import type { Action, ActionOutcome, PlanStep, RunState } from './types';

export interface WaitingAction { id: string; taskId: string; outcome: ActionOutcome }
export interface WaitingRun { runId: string; teamId: string; pendingSince: number; actions: WaitingAction[]; hints: string[]; state: RunState }

const listOf = (v: unknown, ok: (x: unknown) => boolean): boolean => Array.isArray(v) && v.every(ok);
const recordOf = (v: unknown, ok: (x: unknown) => boolean): boolean => isPlainObject(v) && Object.values(v).every(ok);
const optional = (v: unknown, ok: (x: unknown) => boolean): boolean => v === undefined || ok(v);
const isScalar = (v: unknown): boolean => v === null || isString(v) || isFiniteNumber(v);
const isItem = (v: unknown): boolean => isString(v) || isFiniteNumber(v);
const isFmValue = (v: unknown): boolean => isScalar(v) || listOf(v, isItem);
const isList = (v: unknown): boolean => listOf(v, isItem);

function isAction(a: unknown): a is Action {
	if (!isPlainObject(a) || !isString(a.path)) return false;
	switch (a.type) {
		case 'frontmatter.patch': return recordOf(a.set, isFmValue) && listOf(a.remove, isString) && optional(a.add, (x) => recordOf(x, isList));
		case 'note.create':
		case 'section.replace': return isString(a.content);
		case 'note.append': return isString(a.content) && (a.heading === null || isString(a.heading));
		case 'note.move': return isString(a.to);
		default: return false;
	}
}

const RESULTS: ReadonlySet<unknown> = new Set(['applied', 'rejected', 'stale', 'failed', 'planned', 'declined']);

function isOutcome(o: unknown): boolean {
	if (!isPlainObject(o) || !isAction(o.action) || !RESULTS.has(o.result) || !(o.reason === null || isString(o.reason))) return false;
	if (!optional(o.masked, (x) => typeof x === 'boolean')) return false;
	if (o.result !== 'planned') return true;
	const r = o.resolved;
	return isPlainObject(r) && isString(r.path) && optional(r.to, isString) && optional(r.set, (x) => recordOf(x, isFmValue)) && optional(r.add, (x) => recordOf(x, isList));
}

function isTaskRecord(r: unknown): boolean {
	return isPlainObject(r) && isString(r.taskId) && isString(r.kind) && isString(r.status) && isFiniteNumber(r.startedAt) && isFiniteNumber(r.endedAt) && isFiniteNumber(r.thinkTokens)
		&& (r.model === null || isString(r.model)) && (r.promptHash === null || isString(r.promptHash))
		&& (r.error === null || (isPlainObject(r.error) && isString(r.error.kind) && isString(r.error.message)))
		&& listOf(r.outcomes, isOutcome) && optional(r.skipReason, isString) && optional(r.valueNotes, (x) => listOf(x, isString))
		&& optional(r.collected, (c) => isPlainObject(c) && isFiniteNumber(c.count) && isString(c.source))
		&& optional(r.notes, (x) => listOf(x, (n) => isPlainObject(n) && isString(n.path) && isString(n.status) && (n.reason === null || isString(n.reason))
			&& (n.truncated === null || (isPlainObject(n.truncated) && isFiniteNumber(n.truncated.shown) && isFiniteNumber(n.truncated.total)))));
}

function isPlanStep(p: unknown): p is PlanStep {
	return isPlainObject(p) && isString(p.taskId)
		&& listOf(p.sources, (s) => isPlainObject(s) && isString(s.path) && isString(s.contentHash))
		&& recordOf(p.slugTables, (x) => isPlainObject(x) && recordOf(x.toSlug, isString) && recordOf(x.fromSlug, isString));
}

function hintsOf(state: RunState): string[] {
	const out: string[] = [];
	for (const rec of state.tasks) {
		if (rec.status === 'skipped') out.push(t('hint.stepSkipped', rec.taskId));
		for (const n of rec.notes ?? []) {
			if (n.status !== 'ok') out.push(t('hint.noteSkipped', n.path));
			else if (n.truncated !== null) out.push(t('hint.noteTruncated', n.path));
		}
	}
	return out;
}

/** Prüft die Form jedes Felds, das Anzeige oder Anwenden benutzt. null: kein lesbarer wartender Lauf. */
export function parseWaitingRun(raw: unknown, runId: string): WaitingRun | null {
	if (!isPlainObject(raw) || raw.status !== 'pending' || raw.runId !== runId) return null;
	if (!isString(raw.teamId) || raw.teamId === '' || /[/\\]/.test(raw.teamId) || !isString(raw.teamPath) || !isString(raw.model)) return null;
	if (!isFiniteNumber(raw.startedAt) || !isFiniteNumber(raw.pendingSince) || !isFiniteNumber(raw.llmCalls) || !listOf(raw.writeRegister, isString)) return null;
	if (!(raw.errorTask === null || isString(raw.errorTask)) || !(raw.errorKind === null || isString(raw.errorKind))) return null;
	if (!optional(raw.input, (i) => isPlainObject(i) && isString(i.caller) && listOf(i.notes, isString))) return null;
	if (!optional(raw.callLog, (c) => isPlainObject(c) && (isString(c.failed) || (isString(c.file) && isFiniteNumber(c.calls))))) return null;
	if (!listOf(raw.tasks, isTaskRecord) || !listOf(raw.plan, isPlanStep)) return null;
	const state = raw as unknown as RunState;
	const actions: WaitingAction[] = [];
	for (const rec of state.tasks) {
		if (rec.kind !== 'actions') continue;
		rec.outcomes.forEach((outcome, i) => actions.push({ id: `${rec.taskId}#${i}`, taskId: rec.taskId, outcome }));
	}
	const planned = new Set(state.plan?.map((p) => p.taskId));
	if (actions.some((a) => a.outcome.result === 'planned' && !planned.has(a.taskId))) return null;
	return { runId, teamId: state.teamId, pendingSince: raw.pendingSince, actions, hints: hintsOf(state), state };
}

/** Das Protokoll eines Laufs (`<Crew-Ordner>/runs/<Lauf>/run.md`). */
export const RUN_MD = /\/runs\/([^/]+)\/run\.md$/;

export async function listWaitingRuns(
	deps: { vault: VaultPort; meta: MetadataPort; crewRoot: string }, known: ReadonlySet<string>,
): Promise<{ runs: WaitingRun[]; unreadable: string[] }> {
	const runs: WaitingRun[] = [];
	const unreadable: string[] = [];
	for (const path of await deps.meta.listMarkdownFiles(`${deps.crewRoot}/runs`)) {
		const runId = RUN_MD.exec(path)?.[1];
		if (runId === undefined || path !== `${deps.crewRoot}/runs/${runId}/run.md`) continue;
		// Das Frontmatter ist nur der billige Vorfilter; Obsidians Metadaten laufen kurz nach, darum werden bekannte Läufe immer nachgelesen.
		let waits = false;
		try { waits = (await deps.meta.getFrontmatter(path))?.status === 'pending'; } catch { /* nicht lesbar: entscheidet `known` */ }
		if (!waits && !known.has(runId)) continue;
		let raw: unknown;
		try {
			raw = JSON.parse(await deps.vault.read(`${deps.crewRoot}/runs/${runId}/state.json`));
		} catch {
			if (waits) unreadable.push(runId);
			continue;
		}
		const run = parseWaitingRun(raw, runId);
		if (run !== null) runs.push(run);
		// Ein entschiedener Lauf, dessen Metadaten noch nachhinken, ist nicht „unlesbar“.
		else if (waits && (!isPlainObject(raw) || raw.status === 'pending')) unreadable.push(runId);
	}
	runs.sort((a, b) => a.pendingSince - b.pendingSince);
	return { runs, unreadable };
}
