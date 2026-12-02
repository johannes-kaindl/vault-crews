import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { collectorSource, emptyInputSource, fnv1a, runCollector } from '../../src/core/collectors';
import { buildDenylist } from '../../src/core/paths';
import type { CollectorTaskDef } from '../../src/core/types';
import { FixtureMetadataPort, InMemoryVaultPort } from '../helpers/in-memory-vault';

const FIXTURE_DIR = join(__dirname, '../fixtures/pallas-tasknotes');
const DENYLIST = buildDenylist('.obsidian', '_crews');

let vault: InMemoryVaultPort;
let meta: FixtureMetadataPort;
let deps: { vault: InMemoryVaultPort; meta: FixtureMetadataPort; denylist: string[] };

beforeEach(async () => {
	vault = new InMemoryVaultPort();
	meta = new FixtureMetadataPort(vault);
	deps = { vault, meta, denylist: DENYLIST };
	for (const f of readdirSync(FIXTURE_DIR)) {
		await vault.create(`10_Aufgaben/${f}`, readFileSync(join(FIXTURE_DIR, f), 'utf8'));
	}
	await vault.create('_crews/teams/x.md', '---\ncrew-kind: team\n---\n');
});

function def(collector: CollectorTaskDef['collector'], params: Record<string, unknown>): CollectorTaskDef {
	return { id: 'collect', kind: 'collector', collector, params };
}

describe('fnv1a', () => {
	it('ist deterministisch und unterscheidet Inhalte', () => {
		expect(fnv1a('abc')).toBe(fnv1a('abc'));
		expect(fnv1a('abc')).not.toBe(fnv1a('abd'));
		expect(fnv1a('')).toMatch(/^[0-9a-f]+$/);
	});
});

describe('vault.list', () => {
	it('listet Ordner-Dateien mit Hash, respektiert limit und Denylist', async () => {
		const a = await runCollector(def('vault.list', { folder: '10_Aufgaben', limit: 3 }), deps);
		expect(a.files.length).toBe(3);
		expect(a.files[0]?.contentHash).toMatch(/^[0-9a-f]+$/);
		expect(a.files.every((f) => f.content === null)).toBe(true);
		const all = await runCollector(def('vault.list', { folder: '_crews' }), deps);
		expect(all.files.length).toBe(0);
	});
});

describe('vault.read', () => {
	it('liest explizite Pfade mit Inhalt, blockt Denylist-Pfade', async () => {
		const a = await runCollector(def('vault.read', { paths: ['10_Aufgaben/steuer.md', '_crews/teams/x.md'] }), deps);
		expect(a.files.length).toBe(1);
		expect(a.files[0]?.content).toContain('Unterlagen liegen im Ordner.');
	});

	it('kappt übergroße Dateien mit Marker', async () => {
		await vault.create('10_Aufgaben/gross.md', `---\ntitle: x\n---\n${'y'.repeat(40_000)}`);
		const a = await runCollector(def('vault.read', { paths: ['10_Aufgaben/gross.md'] }), deps);
		expect((a.files[0]?.content ?? '').length).toBeLessThan(40_000);
		expect(a.files[0]?.content).toContain('[gekürzt]');
	});
});

describe('tasknotes.query', () => {
	it('filtert per where auf Slug-Werten und normalisiert Frontmatter', async () => {
		const a = await runCollector(def('tasknotes.query', {
			folder: '10_Aufgaben',
			where: { status: ['backlog'] },
			fields: ['title', 'status', 'priority', 'kontext'],
		}), deps);
		expect(a.files.map((f) => f.path).sort()).toEqual(['10_Aufgaben/steuer.md', '10_Aufgaben/zahnarzt.md']);
		const steuer = a.files.find((f) => f.path.endsWith('steuer.md'));
		expect(steuer?.frontmatter?.status).toBe('backlog');       // slug-normalisiert
		expect(steuer?.frontmatter?.priority).toBe('mittel');
		expect(steuer?.frontmatter?.kontext).toEqual([]);          // [null] → []
		expect(steuer?.frontmatter).not.toHaveProperty('projekt'); // fields-Projektion
		expect(a.slugTables.status?.fromSlug.backlog).toBe('1_backlog_📥');
	});

	it('where_missing findet Dateien ohne/mit leerem Key', async () => {
		const a = await runCollector(def('tasknotes.query', {
			folder: '10_Aufgaben',
			where_missing: ['priority'],
		}), deps);
		expect(a.files.map((f) => f.path)).toEqual(['10_Aufgaben/zahnarzt.md']);
	});

	it('sortiert deterministisch und limitiert', async () => {
		const a = await runCollector(def('tasknotes.query', { folder: '10_Aufgaben', sort: 'title', limit: 2 }), deps);
		expect(a.files.map((f) => f.path)).toEqual(['10_Aufgaben/garten.md', '10_Aufgaben/plugin.md']);
	});

	it('setzt taskId und json.files am Artifact', async () => {
		const a = await runCollector(def('tasknotes.query', { folder: '10_Aufgaben' }), deps);
		expect(a.taskId).toBe('collect');
		expect((a.json as { files: unknown[] }).files.length).toBe(4);
	});

	it('include_content liefert Notiz-Text für die gelieferten Notizen', async () => {
		const a = await runCollector(def('tasknotes.query', {
			folder: '10_Aufgaben', include_content: true, sort: 'title', limit: 2,
		}), deps);
		expect(a.files.length).toBe(2);
		expect(a.files.every((f) => typeof f.content === 'string' && (f.content ?? '').length > 0)).toBe(true);
	});

	it('ohne include_content bleibt content null (Default, unverändert)', async () => {
		const a = await runCollector(def('tasknotes.query', { folder: '10_Aufgaben' }), deps);
		expect(a.files.every((f) => f.content === null)).toBe(true);
	});

	it('include_content kappt übergroße Notizen mit Marker', async () => {
		await vault.create('10_Aufgaben/zzz-gross.md', `---\ntitle: zzz\n---\n${'y'.repeat(40_000)}`);
		const a = await runCollector(def('tasknotes.query', {
			folder: '10_Aufgaben', include_content: true, sort: 'title',
		}), deps);
		const gross = a.files.find((f) => f.path.endsWith('zzz-gross.md'));
		expect((gross?.content ?? '').length).toBeLessThan(40_000);
		expect(gross?.content).toContain('[gekürzt]');
	});
});

describe('Artifact.truncated (Kappung sichtbar)', () => {
	it('vault.read meldet die Einzelkappung mit gezeigter und voller Länge, Artifact.json bleibt unverändert', async () => {
		const full = `---\ntitle: x\n---\n${'y'.repeat(40_000)}`;
		await vault.create('10_Aufgaben/gross.md', full);
		await vault.create('10_Aufgaben/klein.md', 'kurz');
		const a = await runCollector(def('vault.read', { paths: ['10_Aufgaben/gross.md', '10_Aufgaben/klein.md'] }), deps);
		expect(a.truncated).toEqual({ '10_Aufgaben/gross.md': { shown: 32_768, total: full.length } });
		expect(a.json).toEqual({ files: a.files });
		expect(Object.keys(a.json as object)).toEqual(['files']);
	});

	it('ohne Kappung bleibt truncated ungesetzt', async () => {
		const a = await runCollector(def('vault.read', { paths: ['10_Aufgaben/steuer.md'] }), deps);
		expect(a.truncated).toBeUndefined();
	});

	it('vault.read: Notizen nach erreichter Gesamtkappung (262144) bleiben als Datei, mit shown 0 und voller Länge', async () => {
		const paths: string[] = [];
		for (let i = 0; i < 12; i++) {
			const p = `10_Aufgaben/big-${i}.md`;
			await vault.create(p, 'z'.repeat(32_768));
			paths.push(p);
		}
		const a = await runCollector(def('vault.read', { paths }), deps);
		expect(a.files).toHaveLength(12);
		// 8 × 32 768 = 262 144: die Notizen 0 bis 7 passen genau, ab der neunten bleibt nichts
		for (let i = 0; i < 8; i++) expect(a.truncated?.[`10_Aufgaben/big-${i}.md`]).toBeUndefined();
		for (let i = 8; i < 12; i++) expect(a.truncated?.[`10_Aufgaben/big-${i}.md`]).toEqual({ shown: 0, total: 32_768 });
		expect(a.files[11]?.content).toBe('\n[gekürzt]');
	});

	it('tasknotes.query mit include_content meldet beide Kappungen', async () => {
		const full = `---\ntitle: zzz\n---\n${'y'.repeat(40_000)}`;
		await vault.create('10_Aufgaben/zzz-gross.md', full);
		const a = await runCollector(def('tasknotes.query', { folder: '10_Aufgaben', include_content: true, sort: 'title' }), deps);
		expect(a.truncated?.['10_Aufgaben/zzz-gross.md']).toEqual({ shown: 32_768, total: full.length });
		const noContent = await runCollector(def('tasknotes.query', { folder: '10_Aufgaben' }), deps);
		expect(noContent.truncated).toBeUndefined();
	});
});

describe('collectorSource', () => {
	it('nennt den Ordner von vault.list und tasknotes.query', () => {
		expect(collectorSource(def('vault.list', { folder: 'Notizen' }))).toBe('Notizen');
		expect(collectorSource(def('tasknotes.query', { folder: '10_Aufgaben' }))).toBe('10_Aufgaben');
	});

	it('faellt ohne folder auf die Vault-Wurzel', () => {
		expect(collectorSource(def('vault.list', {}))).toBe('/');
	});

	it('nennt bei vault.read die Pfade, gekappt auf drei', () => {
		expect(collectorSource(def('vault.read', { paths: ['a.md', 'b.md', 'c.md', 'd.md'] }))).toBe('a.md, b.md, c.md, …');
		expect(collectorSource(def('vault.read', { paths: ['a.md'] }))).toBe('a.md');
	});
});

describe('emptyInputSource', () => {
	const empty = new Map([['c1', 'Notizen'], ['c2', '20_Zettel']]);

	it('liefert die Quelle, wenn ALLE Eingaben leere Collectors sind', () => {
		expect(emptyInputSource(['c1'], empty)).toBe('Notizen');
		expect(emptyInputSource(['c1', 'c2'], empty)).toBe('Notizen, 20_Zettel');
	});

	it('liefert null, sobald eine Eingabe nicht leer ist', () => {
		expect(emptyInputSource(['c1', 'voll'], empty)).toBeNull();
	});

	it('liefert null ohne Eingaben', () => {
		expect(emptyInputSource([], empty)).toBeNull();
	});
});

describe('input.notes (übergebene Notizen)', () => {
	const input = (notes: string[]) => ({ ...deps, input: notes });

	it('liest die übergebenen Notizen mit Inhalt, in der Reihenfolge der Übergabe', async () => {
		await vault.create('T/b.md', '---\ntype: brief\n---\nzwei\n');
		await vault.create('T/a.md', 'eins\n');
		const a = await runCollector(def('input.notes', {}), input(['T/b.md', 'T/a.md']));
		expect(a.files.map((f) => f.path)).toEqual(['T/b.md', 'T/a.md']);
		expect(a.files[0]?.content).toBe('---\ntype: brief\n---\nzwei\n');
		expect(a.files[0]?.contentHash).toBe(fnv1a('---\ntype: brief\n---\nzwei\n'));
		expect(a.json).toEqual({ files: a.files });
	});

	it('bestimmt das Frontmatter einer eben angelegten Notiz aus dem Inhalt, nicht aus dem Metadaten-Cache', async () => {
		await vault.create('T/neu.md', '---\ntype: brief\ntags: [a, b]\n---\nText\n');
		meta.getFrontmatter = () => Promise.resolve(null); // der Cache weiß noch nichts
		const a = await runCollector(def('input.notes', {}), input(['T/neu.md']));
		expect(a.files[0]?.frontmatter).toEqual({ type: 'brief', tags: ['a', 'b'] });
	});

	it('gibt null als Frontmatter, wenn die Notiz keinen Block (oder einen leeren) hat', async () => {
		await vault.create('T/ohne.md', 'Nur Text\n');
		await vault.create('T/leer.md', '---\n---\nText\n');
		meta.getFrontmatter = () => Promise.resolve({ stale: true });
		const a = await runCollector(def('input.notes', {}), input(['T/ohne.md', 'T/leer.md']));
		expect(a.files.map((f) => f.frontmatter)).toEqual([null, null]);
	});

	it('überspringt gesperrte, fehlende und nicht-Markdown-Pfade still und normalisiert wie vault.read', async () => {
		await vault.create('T/a.md', 'a');
		await vault.create('T/bild.png', 'png');
		await vault.create('T/c.canvas', '{}');
		await vault.create('T/gross.MD', 'g');
		const a = await runCollector(def('input.notes', {}), input(['_crews/teams/x.md', 'T/fehlt.md', 'T/bild.png', 'T/c.canvas', './T//a.md', 'T/gross.MD']));
		expect(a.files.map((f) => f.path)).toEqual(['T/a.md', 'T/gross.MD']);
	});

	it('kappt wie vault.read (je Datei und gesamt) und nennt die Kürzung', async () => {
		const wanted: string[] = [];
		for (let i = 0; i < 9; i++) { await vault.create(`T/g${i}.md`, 'y'.repeat(40_000)); wanted.push(`T/g${i}.md`); }
		const viaInput = await runCollector(def('input.notes', {}), input(wanted));
		const viaRead = await runCollector(def('vault.read', { paths: wanted }), deps);
		expect(viaInput.files.map((f) => f.content)).toEqual(viaRead.files.map((f) => f.content));
		expect(viaInput.truncated).toEqual(viaRead.truncated);
		expect(viaInput.truncated?.['T/g8.md']).toEqual({ shown: 0, total: 40_000 });
	});

	it('ohne übergebene Notizen liefert er nichts', async () => {
		const a = await runCollector(def('input.notes', {}), deps);
		expect(a.files).toEqual([]);
	});

	it('nennt als Quelle die übergebenen Pfade, höchstens drei', () => {
		expect(collectorSource(def('input.notes', {}), ['a.md', 'b.md'])).toBe('a.md, b.md');
		expect(collectorSource(def('input.notes', {}), ['a.md', 'b.md', 'c.md', 'd.md'])).toBe('a.md, b.md, c.md, …');
		expect(collectorSource(def('input.notes', {}), [])).toBe('input.notes');
	});
});
