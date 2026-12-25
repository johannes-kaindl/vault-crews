// vendored from code-kit@0.145.0, src/ts/pure/path-guard.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** A deny list of glob patterns that guards files (a write boundary for an agent, a sync, an export): is this path denied?
 *
 *  A path counts as denied if the path as given OR its file system reading (`folder-scope` `filesystemPath`) matches, and the
 *  patterns are read by the same rules — otherwise two spellings are compared: `_crews /x.md`, `_crews./x.md`,
 *  `_crews:s/x.md` and `_CREWS/x.md` are all `_crews/x.md` on disk (Windows cuts blanks, dots and a `:` suffix, APFS folds case)
 *  and walked past `_crews/**`. **A path that cannot be read (a `..` segment, a NUL) is denied** as long as the list is not
 *  empty; a caller resolves `..` first (`rel-path`).
 *
 *  For a DENY list only. An allow list must not use the wider reading: `Projects /x.md` does not lie in `Projects/**` just
 *  because Windows would put it there.
 *
 *  **What it does not do:** it judges a string, not the file behind it (symlinks, hard links, Windows 8.3 short names), and
 *  `_crews/**` names what lies below `_crews`, not the folder itself — to guard a folder, ask for a path inside it.
 *
 *  Origin: vault-crews `core/paths.ts` `isDenied` (Welle 25, lifted in Welle 48). One difference: the app judged an unreadable
 *  path by its raw form only and relied on an earlier `normalizeVaultPath` to refuse it. Which patterns belong on the list
 *  stays with the caller. Pure, no I/O. */
import { filesystemPath } from "./folder-scope";
import { globMatch } from "./glob-match";

/** The file system reading of a pattern, per pattern text: a caller asks about thousands of paths with the same few patterns. Emptied
 *  when a caller keeps inventing patterns. */
const readings = new Map<string, string | null>();
const MAX_READINGS = 1000;

function readingOf(pattern: string): string | null {
  let read = readings.get(pattern);
  if (read === undefined) {
    if (readings.size >= MAX_READINGS) readings.clear();
    read = filesystemPath(pattern);
    readings.set(pattern, read);
  }
  return read;
}

export function isDenied(path: string, denylist: readonly string[]): boolean {
  if (denylist.length === 0) return false;
  const fs = filesystemPath(path);
  if (fs === null) return true;
  return denylist.some((pattern) => {
    if (globMatch(pattern, path)) return true;
    const read = readingOf(pattern);
    if (read === null) return false;
    // Mostly the reading is the pattern and the path themselves: then there is nothing new to ask.
    return (read !== pattern && globMatch(read, path)) || ((read !== pattern || fs !== path) && globMatch(read, fs));
  });
}
