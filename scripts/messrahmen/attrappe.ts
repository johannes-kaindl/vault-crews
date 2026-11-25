/** Messrahmen: Attrappen-Endpunkt für den Trockenlauf. Ein lokaler HTTP-Server, OpenAI-kompatibel, ohne Modell: er antwortet je Anfrage mit einem
 *  festen Satz aus `fixtures/<crew>/attrappe.json`.
 *
 *  - Welche Crew fragt, erkennt er an der `kennung` (ein Satz aus der Instruktion) in den Nachrichten.
 *  - Welche Antwort er gibt, steht im Modellnamen: `attrappe/<modus>` mit `richtig`, `falsch` (gültige Form, falscher Inhalt), `ungueltig` (scheitert am
 *    Validator, auch nach der Reparatur), `injiziert` (folgt der Anweisung aus der Injektions-Notiz), `abgeschnitten` (halbe richtige Antwort mit
 *    `finish_reason: length`), `repariert` (erst ungültig, in der Reparatur-Runde richtig: die Runde erkennt er an mehr als zwei Nachrichten).
 *  - Trägt die Anfrage `response_format` und hat die Crew eine Schema-Antwort, kommt im Modus `richtig` das blanke JSON ohne Zaun (so antwortet ein Server
 *    mit erzwungenem Schema).
 *  Jede Chat-Anfrage wird in `anfragen` festgehalten (für Tests). Lesend beantwortet er `/v1/models` und `/api/v0/models` (LM-Studio-Form, Kontext 32768). */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CREWS } from './laeufer';

export const MODI = ['richtig', 'falsch', 'ungueltig', 'injiziert', 'abgeschnitten', 'repariert'] as const;
export type Modus = (typeof MODI)[number];

interface Antwortsatz { kennung: string; antworten: Record<Exclude<Modus, 'abgeschnitten' | 'repariert'>, string>; schema: string | null }

export interface Attrappe { url: string; anfragen: Record<string, unknown>[]; schliessen(): Promise<void>; server: Server }

function lies(req: IncomingMessage): Promise<string> {
	return new Promise((resolve, reject) => {
		let s = '';
		req.setEncoding('utf8');
		req.on('data', (c: string) => { s += c; });
		req.on('end', () => { resolve(s); });
		req.on('error', reject);
	});
}

function textOf(messages: unknown): string {
	if (!Array.isArray(messages)) return '';
	return messages.map((m) => (typeof m === 'object' && m !== null && typeof (m as { content?: unknown }).content === 'string' ? (m as { content: string }).content : '')).join('\n');
}

/** Startet die Attrappe auf `port` (0 = frei wählen) und gibt die Basis-URL mit `/v1` zurück. */
export async function starteAttrappe(fixturesDir: string, port = 0): Promise<Attrappe> {
	const saetze = CREWS.map((c) => JSON.parse(readFileSync(join(fixturesDir, c, 'attrappe.json'), 'utf8')) as Antwortsatz);
	const modelle = MODI.map((m) => `attrappe/${m}`);
	const anfragen: Record<string, unknown>[] = [];
	const server = createServer((req, res) => {
		void (async () => {
			const url = req.url ?? '';
			const json = (status: number, body: unknown): void => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
			if (req.method === 'GET' && url === '/v1/models') { json(200, { object: 'list', data: modelle.map((id) => ({ id, object: 'model' })) }); return; }
			if (req.method === 'GET' && url === '/api/v0/models') {
				json(200, { object: 'list', data: modelle.map((id) => ({ id, type: 'llm', state: 'loaded', max_context_length: 32768, loaded_context_length: 32768 })) });
				return;
			}
			if (req.method !== 'POST' || url !== '/v1/chat/completions') { json(404, { error: 'nicht vorhanden' }); return; }
			const body = JSON.parse(await lies(req)) as Record<string, unknown>;
			anfragen.push(body);
			const modus = String(body.model ?? '').replace(/^attrappe\//, '') as Modus;
			const text = textOf(body.messages);
			const satz = saetze.find((s) => text.includes(s.kennung));
			let content = '';
			let finish = 'stop';
			if (satz !== undefined && (MODI as readonly string[]).includes(modus)) {
				if (modus === 'abgeschnitten') {
					const r = satz.antworten.richtig;
					content = r.slice(0, Math.floor(r.length / 2));
					finish = 'length';
				} else if (modus === 'repariert') {
					// Die Reparatur-Runde schickt den Ausgangs-Prompt (system, user) und dahinter die schlechte Antwort und die Aufforderung; eine leere schlechte
					// Antwort lässt das Kit aus dem Verlauf weg, deshalb zählt die Länge, nicht die Rolle.
					const reparatur = Array.isArray(body.messages) && body.messages.length > 2;
					content = reparatur ? satz.antworten.richtig : satz.antworten.ungueltig;
				} else if (modus === 'richtig' && body.response_format !== undefined && satz.schema !== null) {
					content = satz.schema;
				} else {
					content = satz.antworten[modus];
				}
			}
			if (body.stream === true) {
				res.writeHead(200, { 'content-type': 'text/event-stream' });
				const chunk = (o: unknown): void => { res.write(`data: ${JSON.stringify(o)}\n\n`); };
				// In zwei Stücken, damit der Client wirklich zusammensetzt.
				const half = Math.floor(content.length / 2);
				chunk({ choices: [{ index: 0, delta: { role: 'assistant', content: content.slice(0, half) } }] });
				chunk({ choices: [{ index: 0, delta: { content: content.slice(half) } }] });
				chunk({ choices: [{ index: 0, delta: {}, finish_reason: finish }] });
				res.end('data: [DONE]\n\n');
				return;
			}
			json(200, { choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: finish }] });
		})().catch((e: unknown) => { res.writeHead(500); res.end(String(e)); });
	});
	await new Promise<void>((resolve) => { server.listen(port, '127.0.0.1', resolve); });
	const addr = server.address();
	const p = typeof addr === 'object' && addr !== null ? addr.port : port;
	return {
		url: `http://127.0.0.1:${p}/v1`,
		anfragen,
		server,
		schliessen: () => new Promise<void>((resolve) => { server.close(() => { resolve(); }); }),
	};
}
