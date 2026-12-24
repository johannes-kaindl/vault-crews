// vendored from code-kit@0.136.0, src/ts/pure/glob-match.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** A small glob on whole paths: `**` crosses folders (`**` followed by `/` may also be nothing), `*` stays inside one segment,
 *  everything else is literal (also `?`, `[`, `{`). Case counts; a caller that does not want that folds both sides.
 *
 *  Not the `.gitignore` syntax of `ignore` (rules on folders, negation, a bare name at any depth): here the pattern names the
 *  whole path. A deny list that guards writes uses `isDenied` (`path-guard`), not this alone.
 *
 *  No regex: a pattern may come from a file, and `*a*a*a*b` as a regex backtracks without end. The match walks the pattern once
 *  and keeps the set of reachable positions in the path (cost: pattern length times path length).
 *
 *  Origin: vault-crews `core/paths.ts` `globMatch`, by way of obsidian-kit `pure/glob-match.ts` (Welle 48). Two differences: the
 *  regex version took exponential time on many stars, and its `**` stopped at a line break, so `_crews/**` did not match a name
 *  with one. Pure, no import. */
export function globMatch(pattern: string, path: string): boolean {
  // What stands before the first star is literal: most paths are out here, without the position sets.
  const star = pattern.indexOf("*");
  if (star === -1) return path === pattern;
  if (!path.startsWith(pattern.slice(0, star))) return false;
  const n = path.length;
  let reach = new Uint8Array(n + 1);
  reach[0] = 1;
  let i = 0;
  while (i < pattern.length) {
    const c = pattern.charAt(i);
    const next = new Uint8Array(n + 1);
    let any = false;
    if (c !== "*") {
      for (let j = 0; j < n; j++) {
        if (reach[j] === 1 && path.charAt(j) === c) { next[j + 1] = 1; any = true; }
      }
      i += 1;
    } else if (pattern.startsWith("**/", i)) {
      // Zero or more folders: a position stays, and every `/` after a non-empty name that began at a reachable one opens one.
      let open = false;
      for (let j = 0; j <= n; j++) {
        let v = reach[j] === 1;
        if (j > 0 && path.charAt(j - 1) === "/") {
          if (open) v = true;
          open = false;
        }
        if (v) {
          next[j] = 1;
          any = true;
          if (j < n && path.charAt(j) !== "/") open = true;
        }
      }
      i += 3;
    } else {
      const crosses = pattern.startsWith("**", i);
      let open = false;
      for (let j = 0; j <= n; j++) {
        if (!crosses && j > 0 && path.charAt(j - 1) === "/") open = false;
        if (reach[j] === 1) open = true;
        if (open) { next[j] = 1; any = true; }
      }
      i += crosses ? 2 : 1;
    }
    if (!any) return false;
    reach = next;
  }
  return reach[n] === 1;
}
