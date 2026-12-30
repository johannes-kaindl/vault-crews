// vendored from obsidian-kit@0.172.0, src/apps/vault-crews/core/run-log.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { t } from '../../../kit/i18n';
import { activeMs, writtenCount } from './run-result';
import type { ActionOutcome, ErrorKind, NoteRecord, RunState, TaskRecord } from './types';

export const ERROR_KINDS: readonly ErrorKind[] = [
  'endpoint_unreachable', 'endpoint_error', 'model_missing', 'timeout', 'stalled',
  'invalid_output', 'output_truncated', 'context_overflow', 'crew_invalid',
  'write_limit', 'consistency', 'aborted', 'io', 'links_not_followed', 'scope_changed',
];

const OUTCOME_PREFIX: Record<ActionOutcome['result'], string> = {
  applied: '✓', failed: '✗', rejected: '↷', stale: '⊘', planned: '○', declined: '−',
};

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/** Undo-bar = terminaler Lauf, der etwas geschrieben hat (Snapshot existiert). Während
 *  eines laufenden `running`-Zustands noch nicht anbieten — der Lauf kann noch scheitern. */
function isUndoable(state: RunState): boolean {
  return state.status !== 'running' && state.status !== 'applying' && state.status !== 'pending' && state.writeRegister.length > 0;
}

function firstLine(s: string): string {
  return s.split('\n')[0] ?? '';
}

function frontmatterLines(state: RunState): string[] {
  const lines: string[] = ['crew-kind: run', `team: ${state.teamId}`, `started: ${iso(state.startedAt)}`];
  if (state.endedAt !== null) lines.push(`ended: ${iso(state.endedAt)}`);
  lines.push(`status: ${state.status}`);
  if (state.pendingSince !== undefined) lines.push(`pending_since: ${iso(state.pendingSince)}`);
  if (state.decidedAt !== undefined) lines.push(`decided_at: ${iso(state.decidedAt)}`);
  if (isUndoable(state)) lines.push('undoable: true');
  lines.push(`writes: ${writtenCount(state)}`, `llm_calls: ${state.llmCalls}`);
  if (state.endedAt !== null) lines.push(`duration_s: ${Math.round(activeMs(state) / 1000)}`);
  lines.push(`model: ${state.model}`);
  if (state.alwaysOnThinker) lines.push('always_on_thinker: true');
  if (state.errorTask !== null) lines.push(`error_task: ${state.errorTask}`);
  if (state.errorKind !== null) lines.push(`error_kind: ${state.errorKind}`);
  return lines;
}

function outcomeLine(o: ActionOutcome): string {
  const base = `- ${OUTCOME_PREFIX[o.result]} ${o.action.type} ${o.action.path}`;
  return o.reason === null ? base : `${base} — ${firstLine(o.reason)}`;
}

const NOTE_PREFIX: Record<NoteRecord['status'], string> = { ok: '✓', failed: '✗', skipped: '↷' };

/** Zeichenzahlen mit festem Tausenderpunkt-Leerzeichen („32 768“), unabhängig von der Sprache des Rechners. */
function groupDigits(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

function noteLine(n: NoteRecord): string {
  const parts = [`- ${NOTE_PREFIX[n.status]} ${n.path}`];
  if (n.reason !== null) parts.push(firstLine(n.reason));
  if (n.truncated !== null) parts.push(t('log.truncated', groupDigits(n.truncated.shown), groupDigits(n.truncated.total)));
  return parts.join(' — ');
}

function taskSection(rec: TaskRecord): string[] {
  const lines: string[] = [`## ${rec.taskId}`, '', t('log.status', rec.status), t('log.duration', ((rec.endedAt - rec.startedAt) / 1000).toFixed(1))];
  if (rec.model !== null) lines.push(t('log.model', rec.model));
  if (rec.promptHash !== null) lines.push(t('log.promptHash', rec.promptHash));
  if (rec.seed !== undefined) lines.push(rec.seedSent === false ? t('log.seedNotSent', rec.seed) : t('log.seed', rec.seed));
  if (rec.thinkTokens > 0) lines.push(t('log.thinkTokens', rec.thinkTokens));
  if (rec.collected !== undefined) {
    lines.push(rec.collected.count === 0
      ? t('log.foundNone', rec.collected.source)
      : t('log.found', rec.collected.count, rec.collected.source));
  }
  if (rec.skipReason !== undefined) lines.push(t('log.skipped', rec.skipReason));
  for (const n of rec.valueNotes ?? []) lines.push(t('log.valueSet', firstLine(n)));
  if (rec.error !== null) lines.push(t('log.error', rec.error.kind, firstLine(rec.error.message)));
  if (rec.artifactJson !== null && rec.artifactJson !== undefined) {
    lines.push('', '```json', JSON.stringify(rec.artifactJson, null, 2), '```');
  }
  if (rec.notes !== undefined && rec.notes.length > 0) lines.push('', ...rec.notes.map(noteLine));
  if (rec.outcomes.length > 0) lines.push('', ...rec.outcomes.map(outcomeLine));
  return lines;
}

export function buildRunMd(state: RunState): string {
  const parts: string[] = ['---', ...frontmatterLines(state), '---', '', `# Run ${state.runId}`];
  if (state.input !== undefined) {
    parts.push('', t('log.caller', firstLine(state.input.caller)), ...state.input.notes.map((p) => t('log.input', firstLine(p))));
  }
  if (state.callLog !== undefined) {
    parts.push('', 'failed' in state.callLog
      ? t('log.callLogFailed', firstLine(state.callLog.failed))
      : t('log.callLog', state.callLog.file, state.callLog.calls));
  }
  if (state.status === 'pending') parts.push('', t('log.pending'));
  for (const rec of state.tasks) parts.push('', ...taskSection(rec));
  if (isUndoable(state)) parts.push('', t('log.undoHint'));
  return `${parts.join('\n')}\n`;
}

export function buildStateJson(state: RunState): string {
  return JSON.stringify(state, null, 2);
}
