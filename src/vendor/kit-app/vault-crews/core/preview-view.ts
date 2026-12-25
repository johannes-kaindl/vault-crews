// vendored from obsidian-kit@0.169.0, src/apps/vault-crews/core/preview-view.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Die reine Abbildung wartender Läufe auf die Karten des Kit-Bausteins `review-list`. Was eine Karte sperrt, ist nur Anzeige: maßgeblich
 *  bleibt die erneute Prüfung beim Anwenden. Kein `obsidian`-Import. */
import { t } from '../../../kit/i18n';
import { errorMessage } from '../../../kit/error-message';
import { affixDiffSegments, diffWordSegments } from '../../../kit/word-diff';
import { capText } from '../../../kit/text-clip';
import { clipContext } from '../../../kit/clip-context';
import { CREW_MARKER, renderAction } from './action-executor';
import { formatRelative } from './panel-view-model';
import type { ReviewChange } from '../../../kit-obsidian/review-list';
import type { RedlineSegment } from '../../../kit-obsidian/redline';
import type { WaitingAction, WaitingRun } from './waiting-run';

/** Der jetzige Stand der betroffenen Notizen, von der App vorab gelesen. `text: null`: die Notiz fehlt. */
export type LiveNotes = ReadonlyMap<string, { text: string | null; hash: string | null; frontmatter: Record<string, unknown> | null }>;

/** Zeichen je neuem Text, je Karte insgesamt und Kontext um eine Einfügung. */
const PIECE_CAP = 600;
const CARD_CAP = 2000;
const CONTEXT = 120;

const KIND_KEY = {
	'note.create': 'preview.kind.create', 'note.append': 'preview.kind.append', 'section.replace': 'preview.kind.section',
	'frontmatter.patch': 'preview.kind.frontmatter', 'note.move': 'preview.kind.move',
} as const;

const pathOf = (a: WaitingAction): string => a.outcome.resolved?.path ?? a.outcome.action.path;

export function touchedNotes(run: WaitingRun): string[] {
	const out = new Set<string>();
	for (const a of run.actions) {
		if (a.outcome.result !== 'planned') continue;
		out.add(pathOf(a));
		if (a.outcome.resolved?.to !== undefined) out.add(a.outcome.resolved.to);
	}
	return [...out];
}

interface Excerpt { segments: RedlineSegment[]; comments: string[] }

const show = (v: unknown): string => (v === undefined || v === null ? '' : Array.isArray(v) ? v.join(', ') : typeof v === 'string' ? v : JSON.stringify(v));

/** Kürzt jedes Stück und die Karte insgesamt; was wegfällt, nennt die Kommentarzeile. */
function capped(segments: RedlineSegment[], comments: string[] = []): Excerpt {
	const out: RedlineSegment[] = [];
	let left = CARD_CAP;
	let cut = 0;
	for (const s of segments) {
		const max = Math.min(PIECE_CAP, left);
		const text = capText(s.text, max);
		cut += Math.max(0, s.text.length - max);
		left -= Math.min(s.text.length, max);
		if (max > 0) out.push({ kind: s.kind, text });
	}
	return { segments: out, comments: cut > 0 ? [...comments, t('preview.more', cut)] : comments };
}

/** Kontext davor, Einfügung, Kontext danach. */
function insertion(before: string, after: string): Excerpt {
	const parts = affixDiffSegments(before, after);
	const head = parts[0]?.kind === 'same' ? parts[0].text.length : 0;
	const last = parts.at(-1);
	const tail = parts.length > 1 && last?.kind === 'same' ? last.text.length : 0;
	const around = clipContext(after, head, after.length - tail, CONTEXT);
	const middle = parts.filter((p) => p.kind !== 'same');
	return capped([{ kind: 'same', text: around.lead }, ...middle, { kind: 'same', text: around.lag }]);
}

/** Der Crew-Abschnitt der Notiz; leer, wenn sie noch keinen hat. */
function crewSection(text: string, teamId: string): string {
	const { start, end } = CREW_MARKER(teamId);
	const from = text.indexOf(start);
	const to = from === -1 ? -1 : text.indexOf(end, from + start.length);
	return to === -1 ? '' : text.slice(from + start.length, to).replace(/^\n|\n$/g, '');
}

function frontmatterRows(a: WaitingAction, current: Record<string, unknown>): Excerpt {
	const { action, resolved } = a.outcome;
	if (action.type !== 'frontmatter.patch') return { segments: [], comments: [] };
	const rows: RedlineSegment[] = [];
	const row = (key: string, before: string, after: string): void => {
		rows.push({ kind: 'same', text: `${rows.length === 0 ? '' : '\n'}${key}: ` });
		if (before !== '') rows.push({ kind: 'del', text: before });
		if (before !== '' && after !== '') rows.push({ kind: 'same', text: ' ' });
		if (after !== '') rows.push({ kind: 'ins', text: after });
	};
	for (const [key, value] of Object.entries(resolved?.set ?? action.set)) row(key, show(current[key]), show(value));
	for (const [key, values] of Object.entries(resolved?.add ?? action.add ?? {})) row(key, '', show(values));
	for (const key of action.remove) row(key, show(current[key]), '');
	return capped(rows);
}

/** Wirft wie das Schreiben (Marke, Überschrift weg). */
function excerpt(a: WaitingAction, teamId: string, live: LiveNotes): Excerpt {
	const { action, resolved } = a.outcome;
	const current = live.get(pathOf(a));
	switch (action.type) {
		case 'note.create': return capped([{ kind: 'ins', text: action.content }]);
		case 'note.append': {
			const text = current?.text ?? null;
			return text === null ? capped([{ kind: 'ins', text: action.content }]) : insertion(text, renderAction(action, teamId, text));
		}
		case 'section.replace': {
			const text = current?.text ?? null;
			renderAction(action, teamId, text);
			const diff = diffWordSegments(crewSection(text ?? '', teamId), action.content);
			return capped(diff.segments, diff.exact ? [] : [t('preview.coarse')]);
		}
		case 'frontmatter.patch': return frontmatterRows(a, current?.frontmatter ?? {});
		case 'note.move': return capped(affixDiffSegments(pathOf(a), resolved?.to ?? action.to), [t('preview.links')]);
	}
}

/** Warum die geplante Aktion am jetzigen Stand schon scheitern würde; sonst null. */
function staleReason(run: WaitingRun, a: WaitingAction, live: LiveNotes): string | null {
	const { action, resolved } = a.outcome;
	const path = pathOf(a);
	const note = live.get(path);
	if (note === undefined) return null;
	if (action.type === 'note.create') return note.text === null ? null : t('why.exists', path);
	const planned = run.state.plan?.find((p) => p.taskId === a.taskId)?.sources.find((s) => s.path === path)?.contentHash;
	if (note.text === null) return planned === undefined && action.type === 'section.replace' ? null : t('why.gone', path);
	if (planned !== undefined && note.hash !== planned) return t('why.stale', path);
	const to = resolved?.to;
	return to !== undefined && (live.get(to)?.text ?? null) !== null ? t('why.targetTaken', to) : null;
}

export function previewItems(run: WaitingRun, live: LiveNotes, ticked: (actionId: string) => boolean): ReviewChange[] {
	return run.actions.map((a): ReviewChange => {
		const { action, result, reason } = a.outcome;
		let locked = result === 'planned' ? staleReason(run, a, live) : reason ?? result;
		let shown: Excerpt = { segments: [], comments: [] };
		try {
			if (result === 'planned') shown = excerpt(a, run.teamId, live);
		} catch (e) {
			locked ??= errorMessage(e);
		}
		const comments = result === 'planned' && a.outcome.masked === true ? [t('preview.masked'), ...shown.comments] : shown.comments;
		return {
			kind: 'change', id: a.id, author: a.taskId, when: '',
			changeKind: action.type === 'note.create' || action.type === 'note.append' ? 'insertion' : 'substitution',
			kindLabel: t(KIND_KEY[action.type]), path: pathOf(a), segments: shown.segments,
			...(comments.length > 0 ? { comments } : {}),
			...(locked !== null ? { lockedReason: locked } : { decision: ticked(a.id) ? 'accepted' as const : 'rejected' as const }),
		};
	});
}

export interface WaitingCardVM {
	runId: string; heading: string; hints: string[]; items: ReviewChange[];
	applyLabel: string; applyLocked: string | null; discardLabel: string; phase: 'idle' | 'queued' | 'applying';
}

export interface WaitingEnv {
	teamName(id: string): string;
	/** Warum die Crew-Datei das Anwenden verhindert (fehlt, ungültig); sonst null. */
	crewProblem(id: string): string | null;
	nowMs: number;
	busy: boolean;
	live: LiveNotes;
	ticked(runId: string, actionId: string): boolean;
	phase(runId: string): WaitingCardVM['phase'];
}

export function waitingCards(runs: readonly WaitingRun[], env: WaitingEnv): WaitingCardVM[] {
	return runs.map((run) => {
		const items = previewItems(run, env.live, (id) => env.ticked(run.runId, id));
		const chosen = items.filter((i) => i.decision === 'accepted').length;
		const phase = env.phase(run.runId);
		const locked = env.crewProblem(run.teamId) ?? (chosen === 0 ? t('preview.nothingChosen') : env.busy && phase === 'idle' ? t('preview.busy') : null);
		return {
			runId: run.runId,
			heading: t('preview.heading', env.teamName(run.teamId), formatRelative(env.nowMs, run.pendingSince), items.length),
			hints: run.hints, items,
			applyLabel: t('preview.apply', chosen), applyLocked: locked, discardLabel: t('preview.discard'), phase,
		};
	});
}
