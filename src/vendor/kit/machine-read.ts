// vendored from code-kit@0.115.0, src/ts/pure/machine-read.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Read a note the way a machine reader must: with every open CriticMarkup change rejected.
 *
 *  An unaccepted proposal must not steer anything. Standing as CriticMarkup in a note, a human sees it as an open change, a program would read it as text. Whoever reads a
 *  note by machine (an agent's tool, context, search, skill, memory, a crew's task) therefore reads it in rejected form: insertions are gone, deletions are still there,
 *  substitutions show the old text. Comments and highlights stay.
 *
 *  **Not for paths that write or compare** (the state for a review, appending, revising with `markRevision`): they need the raw text. Writing the result of this module
 *  back removes the open proposals from the note.
 *
 *  Rules: read as written (the front matter up to `frontmatterEnd` stays untouched, the rest without a front-matter rule of its own, like `markProposal`); code stays code.
 *  Without an open change the text comes back unchanged (the same string). Ranges (`machineReadRange`, `machineReadLines`) are read from the whole note: a range can cut
 *  through a mark, which on the range alone could not be recognised.
 *
 *  Origin: obsidian-kit `src/pure/machine-read.ts` (wave 42, Opus review of koda-agent B4), lifted here before its first tag because it imports nothing from Obsidian and
 *  assumes no vault. Counterpart of the write path "review in the note" (obsidian-kit `in-note-review`, `critic-proposal`). First consumer: koda-agent. Pure: no I/O. */
import { parseCritic, type CriticMark } from "./critic-markup";
import { frontmatterEnd } from "./critic-review";

interface Change { start: number; end: number; oldStart: number; oldEnd: number }

/** The open changes as spans of the whole note, ascending and without overlap; `oldStart`/`oldEnd` is the text that stays when the change is rejected (empty for an insertion). */
function openChanges(note: string): Change[] {
  if (!note.includes("{")) return [];
  const head = frontmatterEnd(note);
  const isChange = (m: CriticMark): boolean => m.kind === "insertion" || m.kind === "deletion" || m.kind === "substitution";
  return parseCritic(note.slice(head), { skipFrontmatter: false }).marks.filter(isChange).map((m) => {
    const oldStart = head + m.contentStart;
    return { start: head + m.start, end: head + m.end, oldStart, oldEnd: m.kind === "insertion" ? oldStart : oldStart + m.text.length };
  });
}

function slice(note: string, changes: readonly Change[], from: number, to: number): string {
  let out = "";
  let pos = from;
  for (const c of changes) {
    if (c.end <= from) continue;
    if (c.start >= to) break;
    out += note.slice(pos, Math.max(pos, c.start));
    const keepFrom = Math.max(c.oldStart, from);
    out += note.slice(keepFrom, Math.max(keepFrom, Math.min(c.oldEnd, to)));
    pos = Math.min(c.end, to);
  }
  return out + note.slice(pos, Math.max(pos, to));
}

/** The range `[from, to)` of the note (character offsets into the raw text, clamped) in rejected form. */
export function machineReadRange(note: string, from: number, to: number): string {
  const a = Math.max(0, Math.min(from, note.length));
  const b = Math.max(a, Math.min(to, note.length));
  return slice(note, openChanges(note), a, b);
}

/** The whole note in rejected form. */
export function machineReadText(note: string): string {
  const changes = openChanges(note);
  return changes.length === 0 ? note : slice(note, changes, 0, note.length);
}

/** Lines `first` to `last` (0-based, inclusive, clamped) in rejected form, without line endings. Line numbers stay those of the raw note: a line that lies wholly inside a proposal
 *  is empty. */
export function machineReadLines(note: string, first: number, last: number): string[] {
  const changes = openChanges(note);
  const out: string[] = [];
  let start = 0;
  for (let line = 0; line <= last && start <= note.length; line++) {
    const nl = note.indexOf("\n", start);
    const end = nl === -1 ? note.length : nl;
    if (line >= first) out.push(slice(note, changes, start, note.charAt(end - 1) === "\r" && end > start ? end - 1 : end));
    if (nl === -1) break;
    start = nl + 1;
  }
  return out;
}
