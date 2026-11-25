/** Messrahmen, Einstieg „messen“: fährt Crews × Arme × Wiederholungen an EINEM Modell. Aufruf über `scripts/messrahmen/lauf.sh messen …` (aus dem Repo).
 *  Bereits vorhandene Läufe (`lauf.json` im Lauf-Ordner) werden übersprungen, ein abgebrochener Durchgang setzt also fort; `--neu` misst sie neu. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { ARME, armGilt, type Arm } from './arme';
import { CREWS, FAMILIE, fuehreLaufAus, laufDir, type Crew } from './laeufer';
import type { BackendId } from '../../src/vendor/kit/sampling-profiles';

const { values } = parseArgs({
	options: {
		endpunkt: { type: 'string' }, modell: { type: 'string' },
		crew: { type: 'string', default: 'alle' }, arm: { type: 'string', default: 'basis' },
		n: { type: 'string', default: '10' }, aus: { type: 'string' },
		fixtures: { type: 'string', default: 'scripts/messrahmen/fixtures' },
		backend: { type: 'string' }, 'api-key-env': { type: 'string' }, neu: { type: 'boolean', default: false },
	},
});
const fail = (m: string): never => { process.stderr.write(`messen: ${m}\n`); process.exit(2); };
const endpunkt = values.endpunkt ?? fail('--endpunkt fehlt (etwa http://localhost:1234/v1)');
const modell = values.modell ?? fail('--modell fehlt');
const aus = values.aus ?? fail('--aus fehlt (Ergebnisordner)');
const liste = <T extends string>(raw: string, alle: readonly T[], was: string): T[] => {
	const xs = raw === 'alle' ? [...alle] : raw.split(',').map((s) => s.trim());
	for (const x of xs) if (!(alle as readonly string[]).includes(x)) fail(`${was} '${x}' unbekannt (${alle.join(', ')}, alle)`);
	return xs as T[];
};
const crews = liste<Crew>(values.crew, CREWS, 'Crew');
const arme = liste<Arm>(values.arm, ARME, 'Arm');
const n = Number(values.n);
if (!Number.isInteger(n) || n < 1) fail('--n muss eine ganze Zahl ab 1 sein');
const apiKey = values['api-key-env'] !== undefined ? process.env[values['api-key-env']] : undefined;

let fertig = 0;
for (const arm of arme) {
	for (const crew of crews) {
		if (!armGilt(arm, FAMILIE[crew])) { process.stdout.write(`– ${crew}/${arm}: Arm gilt nicht für ${FAMILIE[crew]}, übersprungen\n`); continue; }
		for (let nr = 1; nr <= n; nr++) {
			if (!values.neu && existsSync(join(laufDir(aus, crew, modell, arm, nr), 'lauf.json'))) continue;
			const { meta } = await fuehreLaufAus({
				fixturesDir: values.fixtures, crew, arm, endpunkt, modell, ausDir: aus, nr,
				...(apiKey !== undefined ? { apiKey } : {}), ...(values.backend !== undefined ? { backend: values.backend as BackendId } : {}),
			});
			fertig++;
			process.stdout.write(`${crew}/${arm} #${nr}: ${meta.status} in ${(meta.dauer_ms / 1000).toFixed(1)} s\n`);
		}
	}
}
process.stdout.write(`${fertig} Läufe gemessen, Ergebnisse unter ${aus}\n`);
