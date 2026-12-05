// vendored from obsidian-kit@0.130.0, src/pure/machine-read.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Herkunft: obsidian-kit selbst (Welle 42, Opus-Review koda-agent B4). Gegenstück zum Schreibweg „In der Notiz prüfen“ (`obsidian/in-note-review`, code-kit `critic-proposal`).
//
// ## Wofür
//
// Ein nicht angenommener Vorschlag darf nichts steuern. Steht er als CriticMarkup in der Notiz, sieht der Mensch ihn als offene Änderung, ein Programm sähe ihn als Text. Wer eine Notiz
// maschinell liest (Werkzeug eines Agenten, Kontext, Suche, Skill, Gedächtnis, Auftrag einer Crew), liest sie deshalb in abgelehnter Form: Einfügungen fehlen, Löschungen stehen noch da,
// Ersetzungen zeigen den alten Text. Kommentare und Hervorhebungen bleiben stehen.
//
// **Nicht für Wege, die schreiben oder vergleichen** (Stand für die Prüfung, Anhängen, Überarbeiten mit `markRevision`): die brauchen den rohen Text. Wer das Ergebnis von hier zurückschreibt,
// nimmt die offenen Vorschläge aus der Notiz.
//
// ## Regeln
//
// - Gelesen wird wie geschrieben: das Frontmatter nach `frontmatterEnd` bleibt unangetastet, der Rest ohne eigene Frontmatter-Regel (wie `markProposal`). Code bleibt Code.
// - Ohne offene Änderung kommt der Text unverändert zurück (dieselbe Zeichenfolge).
// - Ausschnitte (`machineReadRange`, `machineReadLines`) werden aus der ganzen Notiz gelesen: ein Ausschnitt kann eine Marke durchschneiden, auf dem Ausschnitt allein wäre sie nicht zu erkennen.
//
// Pure: kein I/O.
import { parseCritic, type CriticMark } from "./critic-markup";
import { frontmatterEnd } from "./critic-review";

interface Change { start: number; end: number; oldStart: number; oldEnd: number }

/** Die offenen Änderungen als Stellen in der ganzen Notiz, aufsteigend und ohne Überlappung; `oldStart`/`oldEnd` ist der Text, der beim Ablehnen bleibt (leer bei einer Einfügung). */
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

/** Der Ausschnitt `[from, to)` der Notiz (Zeichen-Offsets im rohen Text, geklemmt) in abgelehnter Form. */
export function machineReadRange(note: string, from: number, to: number): string {
  const a = Math.max(0, Math.min(from, note.length));
  const b = Math.max(a, Math.min(to, note.length));
  return slice(note, openChanges(note), a, b);
}

/** Die ganze Notiz in abgelehnter Form. */
export function machineReadText(note: string): string {
  const changes = openChanges(note);
  return changes.length === 0 ? note : slice(note, changes, 0, note.length);
}

/** Die Zeilen `first` bis `last` (0-basiert, einschließlich, geklemmt) in abgelehnter Form, ohne Zeilenende. Die Zeilennummern bleiben die der rohen Notiz: eine Zeile, die ganz im Vorschlag
 *  liegt, ist leer. */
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
