/** Messrahmen, Einstieg „attrappe“: startet den Attrappen-Endpunkt im Vordergrund (Strg-C beendet). Aufruf über `scripts/messrahmen/lauf.sh attrappe [--port N]`. */
import { parseArgs } from 'node:util';
import { starteAttrappe } from './attrappe';

const { values } = parseArgs({ options: { port: { type: 'string', default: '0' }, fixtures: { type: 'string', default: 'scripts/messrahmen/fixtures' } } });
const a = await starteAttrappe(values.fixtures, Number(values.port));
process.stdout.write(`Attrappe läuft: ${a.url} (Modelle attrappe/richtig, falsch, ungueltig, injiziert, abgeschnitten)\n`);
