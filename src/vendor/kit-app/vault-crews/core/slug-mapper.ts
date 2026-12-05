// vendored from obsidian-kit@0.127.0, src/apps/vault-crews/core/slug-mapper.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Slug-Mapping (Spec §2.5.3): Das Modell sieht und produziert NUR ASCII-Slugs;
 *  der Executor mappt byte-genau auf die Original-Werte zurück. Kein Tokenizer-Roulette
 *  mit Emojis, keine hartkodierten Wertemengen — Tabellen entstehen pro Lauf aus Ist-Werten. */
import type { SlugTableData } from './types';

const ENUM_PATTERN = /^[^_\s]+_(.+)_[^\w\s]+$/u;

/** Ein Feld ist nur dann enum-artig (und damit slug-mapping-würdig, Spec §2.5), wenn
 *  ALLE Ist-Werte dem `<nr>_<wort>_<emoji>`-Muster entsprechen. Freitext (title, projekt, …)
 *  fällt sonst nie hier hinein, egal wie zufällig ein Einzelwert aussieht. */
export function isEnumField(values: string[]): boolean {
	return values.length > 0 && values.every((v) => ENUM_PATTERN.test(v));
}

export function buildSlugTable(values: string[]): SlugTableData {
	// Ohne Prototyp: `constructor`, `toString` oder `__proto__` als Wert träfen sonst Object.prototype (`in`, `x[…]`) und gingen verloren.
	const toSlug: Record<string, string> = Object.create(null) as Record<string, string>;
	const fromSlug: Record<string, string> = Object.create(null) as Record<string, string>;
	for (const value of values) {
		if (value === '' || Object.hasOwn(toSlug, value)) continue;
		const base = derive(value);
		if (base === '') continue;
		let slug = base;
		for (let n = 2; Object.hasOwn(fromSlug, slug); n++) slug = `${base}-${n}`;
		toSlug[value] = slug;
		fromSlug[slug] = value;
	}
	return { toSlug, fromSlug };
}

function derive(value: string): string {
	const m = ENUM_PATTERN.exec(value);
	const core = m?.[1] ?? value;
	return core
		.normalize('NFD')
		.replace(/[̀-ͯ]/g, '')          // Diakritika
		.replace(/[^\x20-\x7E]/g, '')             // alles Nicht-ASCII (Emoji etc.)
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');
}
