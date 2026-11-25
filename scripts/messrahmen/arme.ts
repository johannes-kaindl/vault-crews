/** Messrahmen: die Arme einer Messung und die Schema-Hülle für den Arm `schema`.
 *
 *  Ein Arm ändert genau eine Größe gegenüber `basis` (Rolle mit Berufsbild, `max_tokens` großzügig, kein erzwungenes Schema):
 *  - `knapp`: `max_tokens` 1536 statt 4096 (der Wert, an dem die Beispiel-Crew Eingangsordner am 2026-11-16 in 3 von 10 Läufen abgeschnitten wurde);
 *  - `regeln`: die Rolle als reine Regelliste statt mit Berufsbild (zwei Fassungen je Crew im Fixture);
 *  - `schema`: `response_format: json_schema` auf dem Draht (Opt-in, nur JSON-Familien). Das Plugin kennt den Modus nicht (`AGENTS.md`, Gotcha „Kein
 *    json_schema-API-Modus“); der Läufer legt ihn als Hülle um den Transport, der Plugin-Code bleibt unverändert. Das Schema prüft nur die Form
 *    (Felder und Typen), keine Wertemengen: Pfade, Tags und Ordner prüft weiter der Validator des Plugins. */
import type { SseTransport } from '../../src/vendor/kit/chat-client';

export const ARME = ['basis', 'knapp', 'regeln', 'schema'] as const;
export type Arm = (typeof ARME)[number];

export const MAX_TOKENS = { grosszuegig: 4096, knapp: 1536 } as const;

/** Die Ausgabefamilien der vier Mess-Crews. */
export type Familie = 'frontmatter.set' | 'note.file' | 'notes.create' | 'section.write';

export interface ArmEinstellung { rolle: 'berufsbild' | 'regeln'; maxTokens: number; schema: boolean }

export function armEinstellung(arm: Arm): ArmEinstellung {
	return {
		rolle: arm === 'regeln' ? 'regeln' : 'berufsbild',
		maxTokens: arm === 'knapp' ? MAX_TOKENS.knapp : MAX_TOKENS.grosszuegig,
		schema: arm === 'schema',
	};
}

/** Gilt der Arm für die Familie? `schema` nur für JSON-Familien: `section.write` antwortet mit Markdown, ein JSON-Schema hätte dort keinen Gegenstand. */
export function armGilt(arm: Arm, familie: Familie): boolean {
	return arm !== 'schema' || familie !== 'section.write';
}

const str = { type: 'string' } as const;
function itemsOf(props: Record<string, unknown>, required: string[]): Record<string, unknown> {
	return {
		type: 'object',
		properties: { items: { type: 'array', items: { type: 'object', properties: props, required, additionalProperties: false } } },
		required: ['items'],
		additionalProperties: false,
	};
}

/** JSON-Schema der Antwort je Familie (nur Form). `null` für Markdown-Familien. Das Feld des Frontmatters ist der Mess-Crew „tags“ entnommen. */
export function antwortSchema(familie: Familie, feld = 'tags'): Record<string, unknown> | null {
	switch (familie) {
		case 'frontmatter.set':
			return itemsOf({ path: str, set: { type: 'object', properties: { [feld]: { type: 'array', items: str } }, required: [feld], additionalProperties: false } }, ['path', 'set']);
		case 'note.file':
			return itemsOf({ path: str, to: str }, ['path', 'to']);
		case 'notes.create':
			return itemsOf({ title: str, body: str }, ['title', 'body']);
		case 'section.write':
			return null;
	}
}

/** Legt `response_format` (OpenAI-kompatibel, `json_schema` mit `strict`) in jeden Chat-Körper, der über den Transport geht. */
export function mitSchema(inner: SseTransport, schema: Record<string, unknown>): SseTransport {
	return {
		postStream(url, body, headers, onChunk, signal) {
			const b = typeof body === 'object' && body !== null ? { ...(body as Record<string, unknown>) } : {};
			b.response_format = { type: 'json_schema', json_schema: { name: 'antwort', strict: true, schema } };
			return inner.postStream(url, b, headers, onChunk, signal);
		},
	};
}
