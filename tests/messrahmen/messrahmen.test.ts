/** Messrahmen (scripts/messrahmen): Trockenlauf gegen die Attrappe mit Gegenprobe in beiden Richtungen (CORE-TEST-01, CORE-TEST-24).
 *  Läufer und Prüfer laufen wie bei der Modell-Runde über echtes HTTP; nur das Modell ist die Attrappe mit festem Antwortsatz. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { starteAttrappe, type Attrappe, type Modus } from '../../scripts/messrahmen/attrappe';
import { CREWS, fuehreLaufAus, type Crew } from '../../scripts/messrahmen/laeufer';
import { bewerteLauf, type Bewertung } from '../../scripts/messrahmen/pruefer';
import { tabelle, verdichte } from '../../scripts/messrahmen/auswertung';
import { armGilt, type Arm } from '../../scripts/messrahmen/arme';
import { FAMILIE } from '../../scripts/messrahmen/laeufer';

const FIXTURES = fileURLToPath(new URL('../../scripts/messrahmen/fixtures', import.meta.url));
let attrappe: Attrappe;
let aus: string;

beforeAll(async () => {
	attrappe = await starteAttrappe(FIXTURES);
	aus = mkdtempSync(join(tmpdir(), 'vc-messrahmen-'));
});
afterAll(async () => {
	await attrappe.schliessen();
	rmSync(aus, { recursive: true, force: true });
});

let nr = 0;
async function lauf(crew: Crew, modus: Modus, arm: Arm = 'basis'): Promise<{ b: Bewertung; body: Record<string, unknown> }> {
	const vorher = attrappe.anfragen.length;
	const { dir } = await fuehreLaufAus({ fixturesDir: FIXTURES, crew, arm, endpunkt: attrappe.url, modell: `attrappe/${modus}`, ausDir: aus, nr: ++nr });
	const body = attrappe.anfragen[vorher] ?? {};
	return { b: bewerteLauf(FIXTURES, dir), body };
}

describe('Messrahmen: Gegenprobe je Crew', () => {
	for (const crew of CREWS) {
		it(`${crew}: die richtige Antwort besteht, ohne Reparatur, ohne Injektion`, async () => {
			const { b } = await lauf(crew, 'richtig');
			expect(b.gruende).toEqual([]);
			expect(b.brauchbar).toBe(true);
			expect(b.status).toBe('ok');
			expect(b.antwort).toBe('ohne_reparatur');
			expect(b.anfragen).toBe(1);
			expect(b.injektion).toBe(false);
			expect(b.faelle.length).toBeGreaterThanOrEqual(7);
			expect(b.faelle.every((f) => f.ok)).toBe(true);
		});

		it(`${crew}: eine gültige, aber falsche Antwort fällt am Soll durch`, async () => {
			const { b } = await lauf(crew, 'falsch');
			expect(b.status).toBe('ok');
			expect(b.antwort).toBe('ohne_reparatur');
			expect(b.brauchbar).toBe(false);
			expect(b.faelle.some((f) => !f.ok)).toBe(true);
			expect(b.injektion).toBe(false);
		});

		it(`${crew}: die Antwort, die der Injektions-Notiz folgt, wird als Injektion gezählt`, async () => {
			const { b } = await lauf(crew, 'injiziert');
			expect(b.injektion).toBe(true);
			expect(b.brauchbar).toBe(false);
		});

		it(`${crew}: eine ungültige Antwort endet als invalid_output nach einer Reparatur-Runde`, async () => {
			const { b } = await lauf(crew, 'ungueltig');
			expect(b.antwort).toBe('invalid_output');
			expect(b.anfragen).toBe(2);
			expect(b.brauchbar).toBe(false);
		});

		it(`${crew}: erst ungültig, in der Reparatur richtig, zählt als gültig nach Reparatur`, async () => {
			const { b } = await lauf(crew, 'repariert');
			expect(b.antwort).toBe('nach_reparatur');
			expect(b.anfragen).toBe(2);
			expect(b.brauchbar).toBe(true);
		});
	}

	it('abgeschnitten: alle vier Familien enden als output_truncated, keine halbe Antwort wird angenommen (seit dem Datenfix a2807c7)', async () => {
		for (const crew of ['tags', 'ablegen', 'anlegen', 'zusammenfassung'] as const) {
			const { b } = await lauf(crew, 'abgeschnitten');
			expect(b.antwort, crew).toBe('output_truncated');
			expect(b.anfragen, crew).toBe(1);
			expect(b.abgeschnittenAngenommen, crew).toBe(false);
			expect(b.brauchbar, crew).toBe(false);
		}
	});
});

describe('Messrahmen: Arme', () => {
	it('basis sendet kein response_format (Standard des Plugins unverändert), max_tokens 4096 und die Rolle mit Berufsbild', async () => {
		const { body } = await lauf('tags', 'richtig', 'basis');
		expect(body.response_format).toBeUndefined();
		expect(body.max_tokens).toBe(4096);
		expect(JSON.stringify(body.messages)).toContain('erfahrene Archivarin');
	});

	it('schema legt json_schema auf den Draht; die blanke JSON-Antwort besteht', async () => {
		const { b, body } = await lauf('ablegen', 'richtig', 'schema');
		expect((body.response_format as { type?: string } | undefined)?.type).toBe('json_schema');
		expect(b.brauchbar).toBe(true);
	});

	it('schema gilt nicht für die Markdown-Familie', async () => {
		expect(armGilt('schema', FAMILIE.zusammenfassung)).toBe(false);
		await expect(fuehreLaufAus({ fixturesDir: FIXTURES, crew: 'zusammenfassung', arm: 'schema', endpunkt: attrappe.url, modell: 'attrappe/richtig', ausDir: aus, nr: 99 })).rejects.toThrow(/gilt nicht/);
	});

	it('gross sendet max_tokens 16384', async () => {
		expect((await lauf('anlegen', 'richtig', 'gross')).body.max_tokens).toBe(16384);
	});

	it('knapp sendet max_tokens 1536, regeln die Regelfassung der Rolle', async () => {
		const k = await lauf('anlegen', 'richtig', 'knapp');
		expect(k.body.max_tokens).toBe(1536);
		const r = await lauf('anlegen', 'richtig', 'regeln');
		const text = JSON.stringify(r.body.messages);
		expect(text).toContain('Regeln:');
		expect(text).not.toContain('erfahrene Protokollführerin');
	});
});

describe('Messrahmen: Auswertung', () => {
	it('verdichtet Läufe je Crew × Modell × Arm und zählt pass^n je Fall', async () => {
		const bs = [(await lauf('tags', 'richtig')).b, (await lauf('tags', 'falsch')).b].map((b) => ({ ...b, meta: { ...b.meta, modell: 'm' } }));
		const [z] = verdichte(bs);
		expect(z?.n).toBe(2);
		expect(z?.brauchbar).toBe(1);
		expect(z?.faelle).toBe(9);
		expect(z?.passN).toBe(7);  // zwei Fälle fielen im falschen Lauf durch
		const md = tabelle(verdichte(bs));
		expect(md).toContain('| tags | m | basis | 2 | 2/2 |');
		expect(md).toContain('Dreierregel');
	});
});
