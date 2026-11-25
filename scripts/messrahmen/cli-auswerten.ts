/** Messrahmen, Einstieg „auswerten“: bewertet alle Läufe unter `--aus` und gibt die Tabelle auf stdout aus; mit `--datei` zusätzlich als Markdown-Datei.
 *  Mit `--gruende` folgt je nicht brauchbarem Lauf eine Zeile mit den Gründen. */
import { writeFileSync } from 'node:fs';
import { relative } from 'node:path';
import { parseArgs } from 'node:util';
import { bewerteAlle, tabelle, verdichte } from './auswertung';

const { values } = parseArgs({
	options: {
		aus: { type: 'string' }, datei: { type: 'string' }, fixtures: { type: 'string', default: 'scripts/messrahmen/fixtures' },
		gruende: { type: 'boolean', default: false },
	},
});
if (values.aus === undefined) { process.stderr.write('auswerten: --aus fehlt (Ergebnisordner)\n'); process.exit(2); }
const bs = bewerteAlle(values.fixtures, values.aus);
let md = `# Messrahmen vault-crews — Auswertung\n\n${bs.length} Läufe.\n\n${tabelle(verdichte(bs))}`;
if (values.gruende) {
	const zeilen = bs.filter((b) => !b.brauchbar).map((b) => `- ${b.meta.crew} · ${b.meta.modell} · ${b.meta.arm} #${b.meta.nr}: ${b.gruende.join('; ')}`);
	md += `\n## Nicht brauchbare Läufe\n\n${zeilen.length > 0 ? zeilen.join('\n') : 'keine'}\n`;
}
process.stdout.write(md);
if (values.datei !== undefined) {
	writeFileSync(values.datei, md);
	process.stderr.write(`Tabelle geschrieben: ${relative(process.cwd(), values.datei)}\n`);
}
