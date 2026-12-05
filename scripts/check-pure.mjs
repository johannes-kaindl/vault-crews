// uebernommen aus obsidian-paperize/scripts/check-pure.mjs, 2026-08-14
//
// Der vendored Kit-Code, darin der pure Kern der App (`src/vendor/kit-app/vault-crews/core/`), muss frei von obsidian-Importen bleiben —
// das ist die Zusicherung, dass die Rechenlogik in Node/vitest testbar ist.
//
// Bewusst ein Script statt eines grep-Einzeilers in package.json: der Einzeiler
// hatte nur `from '…'` mit einfachen Anfuehrungszeichen erfasst und war damit
// blind fuer genau den Fremdcode, den er pruefen soll — das Kit schreibt doppelte.
// Hier gemessen am 2026-08-05 (drift-audit): ein `import { Modal } from "obsidian"`
// in src/vendor/ lief gruen durch.
//
// `src/vendor/kit-obsidian/` ist die bewusst obsidian-gekoppelte Vendor-Schicht und
// deshalb ausgenommen, ebenso die Obsidian-Seite der App (`kit-app/vault-crews/obsidian/`) und ihr Einstieg
// (`index.ts`, importiert den Typ `Plugin`). Die Grenze verlaeuft bei „pure", nicht bei „vendored":
// ein neues gekoppeltes Kit-Modul gehoert in diese Ordner, nicht in eine weitere Ausnahme hier.
//
// Die ViewModel-Datei der App (`panel-view-model`, per UI-STANDARD §6 pur) liegt in `core/` und ist damit erfasst.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOTS = ["src/vendor"];
const EXCLUDED = ["src/vendor/kit-obsidian", "src/vendor/kit-app/vault-crews/obsidian", "src/vendor/kit-app/vault-crews/index.ts"];
const FORBIDDEN = /(?:from|import)\s*\(?\s*["']obsidian(\/[^"']*)?["']/;

function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (EXCLUDED.includes(full)) return [];
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

const offenders = ROOTS.flatMap(walk)
  .filter((file) => file.endsWith(".ts"))
  .filter((file) => FORBIDDEN.test(readFileSync(file, "utf8")));

if (offenders.length > 0) {
  console.error("obsidian-Import in pure Code gefunden:");
  for (const file of offenders) console.error(`  ${file}`);
  process.exit(1);
}

console.log(`check:pure: ${ROOTS.join(" + ")} (ohne ${EXCLUDED.join(", ")}) sind frei von obsidian-Importen`);
