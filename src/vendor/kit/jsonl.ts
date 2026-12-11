// vendored from code-kit@0.123.0, src/ts/pure/jsonl.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Append-only JSONL: one JSON value per line, appended, read back with a named tolerance.
 *
 *  New in code-kit (Welle 38, divergence run 2026-11-25), shaped by five plugins that each wrote and read their own JSONL:
 *  llm-lab `src/core/dataset.ts:57` (best specimen: `parseJsonl` returns the rows AND the number of broken lines instead of
 *  skipping them silently), llm-lab `src/core/trace_store.ts:110`, koda-agent `src/core/memory/session.ts:15` (skipped broken
 *  lines silently), filename-sanitizer `src/core/log-entry.ts:46` and `src/obsidian/log-store.ts` (a broken line became
 *  `null`), neurovim-obsidian `TraceStore` (vendored from neurovim, an append sink that swallows failures), vault-crews
 *  `src/core/orchestrator.ts:904` with `src/core/call-log.ts:174` (`calls.jsonl`, packed to `.gz` at the end of a run).
 *
 *  Writing ({@link serializeJsonlLine}, {@link appendJsonl}): `JSON.stringify` already escapes `\n` and `\r` inside
 *  strings, so a value can never tear its own line for a reader that splits on `\n`. This module also escapes U+0085,
 *  U+2028 and U+2029, which `JSON.stringify` leaves raw: a reader that splits on Unicode line breaks (Python's
 *  `str.splitlines`, many editors) would otherwise see two lines. The escape is valid JSON and parses back to the same
 *  string. A value `JSON.stringify` cannot write as a line (`undefined`, a function, a symbol; a cycle or a BigInt throws on
 *  its own) throws a `TypeError` and nothing is appended; `appendJsonl` serializes the whole batch before its single
 *  `append`, so one bad value writes none of the batch.
 *
 *  Reading ({@link parseJsonl}) is tolerant, and every tolerance is named:
 *  - a byte order mark at the start is dropped;
 *  - CRLF: one `\r` before the `\n` is dropped (a file that went through a Windows editor or a sync tool);
 *  - a blank line (only space, tab, CR) is skipped and counted in `blank`, it is not a defect;
 *  - a line that is not JSON is skipped and REPORTED as an issue (CORE-DATA-01: never drop silently), with its 1-based
 *    line number and its raw text, so a caller can show the count or keep the line when it rewrites the file;
 *  - the last line without a trailing newline that is not JSON is the trace of a crash during `append`; it is reported as
 *    `truncated-tail`, not as `invalid-json`, so a caller can tell an interrupted write from a corrupted file. The last
 *    line without a newline that IS valid JSON is accepted (a file written by hand or by a writer that omits the final
 *    newline);
 *  - an optional `accept` check per line turns the parsed value into the row type or rejects it (`undefined`); a rejected
 *    line is reported as `rejected` (a foreign schema version, a line of another shape). It may also repair the value it
 *    returns (koda drops a broken optional field and keeps the message).
 *  Whitespace is JSON whitespace (space, tab, CR, LF), not `String.prototype.trim`: a line of NBSPs is not blank but a defect.
 *
 *  Not here: the shape and version of a row (domain logic of each plugin, passed in as `accept`), reading the file (every
 *  carrier already has the text; Obsidian's adapter throws on a missing file, koda's sink returns `null`), rewriting a file
 *  without some rows (llm-lab `removeRecord` filters raw lines and keeps unparsable ones verbatim; the `raw` of an issue
 *  serves the same purpose), packing to gzip (`web/gzip-text`), and what a failed append means (neurovim and koda swallow
 *  it, vault-crews records it, filename-sanitizer reports it): `appendJsonl` throws and the caller decides.
 *  Pure: no I/O of its own, the caller injects the sink (Obsidian's `vault.adapter` fits as it is). */

/** The one capability {@link appendJsonl} needs; the shape of Obsidian's `DataAdapter.append` (creates the file on the first write). */
export interface JsonlAppendSink {
  append(path: string, data: string): Promise<void>;
}

/** Why a line did not become a row. */
export type JsonlIssueKind = "invalid-json" | "truncated-tail" | "rejected";

export interface JsonlIssue {
  kind: JsonlIssueKind;
  /** 1-based line number in the text (counting the BOM line as line 1). */
  line: number;
  /** The line as it stood, without its line break (and without the BOM on line 1). */
  raw: string;
}

export interface JsonlParseResult<T> {
  rows: T[];
  /** Every line that did not become a row, in file order. `issues.length` is llm-lab's `kaputt`. */
  issues: JsonlIssue[];
  /** Blank lines skipped (not a defect, reported for completeness). */
  blank: number;
}

export interface JsonlParseOptions<T> {
  /** Turns a parsed value into a row or rejects it with `undefined`. Without it, every parsed value is a row (typed as `T` unchecked). */
  accept?: (value: unknown, line: number) => T | undefined;
}

const RAW_LINE_BREAKS = /[\u0085\u2028\u2029]/g;
const JSON_BLANK = /^[ \t\r]*$/;

function escapeLineBreak(ch: string): string {
  return `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`;
}

/** One JSONL line for `value`, with its trailing `\n`. Throws a `TypeError` when `JSON.stringify` produces no text. */
export function serializeJsonlLine(value: unknown): string {
  const json = JSON.stringify(value) as string | undefined;
  if (json === undefined) throw new TypeError(`jsonl: value of type ${typeof value} has no JSON form`);
  return `${json.replace(RAW_LINE_BREAKS, escapeLineBreak)}\n`;
}

/** Appends `values` as JSONL lines to `path` in ONE `append` call. Serializes all values first: a value without a JSON form
 *  throws before anything is written. An empty list writes nothing. Errors of the sink propagate. */
export async function appendJsonl(sink: JsonlAppendSink, path: string, values: readonly unknown[]): Promise<void> {
  if (values.length === 0) return;
  const data = values.map(serializeJsonlLine).join("");
  await sink.append(path, data);
}

/** Parses JSONL text with the tolerances named in the module header. Never throws for the content of `text` (a throwing `accept` propagates). */
export function parseJsonl<T = unknown>(text: string, options: JsonlParseOptions<T> = {}): JsonlParseResult<T> {
  const rows: T[] = [];
  const issues: JsonlIssue[] = [];
  let blank = 0;
  const body = text.startsWith("\ufeff") ? text.slice(1) : text;
  if (body === "") return { rows, issues, blank };
  const lines = body.split("\n");
  // A text ending in "\n" splits into a last empty element that is not a line.
  const endsWithNewline = body.endsWith("\n");
  const count = endsWithNewline ? lines.length - 1 : lines.length;
  for (let i = 0; i < count; i++) {
    const source = lines[i] ?? "";
    const raw = source.endsWith("\r") ? source.slice(0, -1) : source;
    const line = i + 1;
    if (JSON_BLANK.test(raw)) {
      blank++;
      continue;
    }
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      const isTail = i === count - 1 && !endsWithNewline;
      issues.push({ kind: isTail ? "truncated-tail" : "invalid-json", line, raw });
      continue;
    }
    if (options.accept === undefined) {
      rows.push(value as T);
      continue;
    }
    const row = options.accept(value, line);
    if (row === undefined) issues.push({ kind: "rejected", line, raw });
    else rows.push(row);
  }
  return { rows, issues, blank };
}

/** The text without the rows `match` selects, and how many that were. Only a line that parses as JSON can match: a line that is no JSON (a damaged one, the torn
 *  tail of a crashed append), a blank line and every line `match` does not select stay **verbatim**, with their own line break (`\n` or `\r\n`), so no row is lost
 *  because it was unreadable (CORE-DATA-01). A byte order mark at the start stays. `match` gets the parsed value and its 1-based line number (the BOM line counts as
 *  line 1, as in {@link parseJsonl}). Nothing selected returns `text` itself. Pure; a throwing `match` propagates and nothing is returned.
 *  Origin (Welle 45, k1): `removeRecord` of obsidian-kit `apps/llm-lab/core/trace-store.ts:186`, which filtered the raw lines by the line numbers of a `parseJsonl` run
 *  and also dropped every blank line; this keeps them (a rewrite removes what was asked, not what it found tidy). */
export function removeJsonlRows(text: string, match: (value: unknown, line: number) => boolean): { text: string; removed: number } {
  const bom = text.startsWith("\ufeff") ? "\ufeff" : "";
  const body = bom === "" ? text : text.slice(1);
  let out = bom;
  let removed = 0;
  let line = 0;
  for (let at = 0; at < body.length; ) {
    const end = body.indexOf("\n", at);
    const stop = end < 0 ? body.length : end + 1;
    const chunk = body.slice(at, stop);
    at = stop;
    line++;
    const raw = chunk.replace(/\r?\n$/, "");
    let value: unknown;
    let parsed = true;
    try { value = JSON.parse(raw); } catch { parsed = false; } // a blank line is no JSON either
    if (parsed && match(value, line)) removed++;
    else out += chunk;
  }
  return removed === 0 ? { text, removed } : { text: out, removed };
}
