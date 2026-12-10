// vendored from obsidian-kit@0.145.0, src/apps/vault-crews/core/run-log.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { ActionOutcome, ErrorKind, NoteRecord, RunState, TaskRecord } from './types';

export const ERROR_KINDS: readonly ErrorKind[] = [
  'endpoint_unreachable', 'endpoint_error', 'model_missing', 'timeout', 'stalled',
  'invalid_output', 'output_truncated', 'context_overflow', 'crew_invalid',
  'write_limit', 'consistency', 'aborted', 'io', 'links_not_followed', 'scope_changed',
];

const OUTCOME_PREFIX: Record<ActionOutcome['result'], string> = {
  applied: '✓', failed: '✗', rejected: '↷', stale: '⊘',
};

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/** Undo-bar = terminaler Lauf, der etwas geschrieben hat (Snapshot existiert). Während
 *  eines laufenden `running`-Zustands noch nicht anbieten — der Lauf kann noch scheitern. */
function isUndoable(state: RunState): boolean {
  return state.status !== 'running' && state.writeRegister.length > 0;
}

function firstLine(s: string): string {
  return s.split('\n')[0] ?? '';
}

function frontmatterLines(state: RunState): string[] {
  const lines: string[] = ['crew-kind: run', `team: ${state.teamId}`, `started: ${iso(state.startedAt)}`];
  if (state.endedAt !== null) lines.push(`ended: ${iso(state.endedAt)}`);
  lines.push(`status: ${state.status}`);
  if (isUndoable(state)) lines.push('undoable: true');
  lines.push(`writes: ${state.writeRegister.length}`, `llm_calls: ${state.llmCalls}`);
  if (state.endedAt !== null) lines.push(`duration_s: ${Math.round((state.endedAt - state.startedAt) / 1000)}`);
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
  if (n.truncated !== null) parts.push(`gekürzt gelesen (${groupDigits(n.truncated.shown)} von ${groupDigits(n.truncated.total)} Zeichen)`);
  return parts.join(' — ');
}

function taskSection(rec: TaskRecord): string[] {
  const lines: string[] = [`## ${rec.taskId}`, '', `- Status: ${rec.status}`, `- Dauer: ${((rec.endedAt - rec.startedAt) / 1000).toFixed(1)} s`];
  if (rec.model !== null) lines.push(`- Modell: ${rec.model}`);
  if (rec.promptHash !== null) lines.push(`- Prompt-Hash: ${rec.promptHash}`);
  if (rec.seed !== undefined) lines.push(rec.seedSent === false ? `- Seed: ${rec.seed} (nicht gesendet: dieses Backend nimmt keinen Seed an)` : `- Seed: ${rec.seed}`);
  if (rec.thinkTokens > 0) lines.push(`- Think-Tokens: ${rec.thinkTokens}`);
  if (rec.collected !== undefined) {
    lines.push(rec.collected.count === 0
      ? `- ⚠ Collector fand 0 passende Notizen in \`${rec.collected.source}\` — Ordner/Filter prüfen`
      : `- Gefunden: ${rec.collected.count} Notiz(en) in \`${rec.collected.source}\``);
  }
  if (rec.skipReason !== undefined) lines.push(`- Übersprungen: ${rec.skipReason}`);
  for (const n of rec.valueNotes ?? []) lines.push(`- Wertemenge: ${firstLine(n)}`);
  if (rec.error !== null) lines.push(`- Fehler (${rec.error.kind}): ${firstLine(rec.error.message)}`);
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
    parts.push('', `- Aufrufer: ${firstLine(state.input.caller)}`, ...state.input.notes.map((p) => `- Übergeben: ${firstLine(p)}`));
  }
  if (state.callLog !== undefined) {
    parts.push('', 'failed' in state.callLog
      ? `- Mitschnitt: nicht gepackt (${firstLine(state.callLog.failed)}); \`calls.jsonl\` bleibt lesbar im Lauf-Ordner`
      : `- Mitschnitt: ${state.callLog.file} (${state.callLog.calls} Aufrufe)`);
  }
  for (const rec of state.tasks) parts.push('', ...taskSection(rec));
  if (isUndoable(state)) parts.push('', 'Rückgängig: über das Vault-Crews-Panel (Verlauf → Rückgängig).');
  return `${parts.join('\n')}\n`;
}

export function buildStateJson(state: RunState): string {
  return JSON.stringify(state, null, 2);
}
