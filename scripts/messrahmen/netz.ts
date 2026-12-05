/** Messrahmen: die Netz-Anschlüsse des Läufers in Node (fetch statt XHR/requestUrl). Nur für den Messrahmen, nie im Plugin.
 *  Vorbild für den Stream-Transport: koda-agent `scripts/koda-lab.ts` (fetch-basierter `SseTransport` fürs Lab). */
import type { SseTransport } from '../../src/vendor/kit/chat-client';
import type { CapabilityFetch } from '../../src/vendor/kit/capabilities';
import type { ClockPort } from '../../src/vendor/kit/clock';
import type { JsonTransport } from '../../src/vendor/kit-app/vault-crews/core/ports';

/** Streamender Transport: reicht die Rohstücke des Antwortkörpers weiter und gibt den HTTP-Status zurück (auch bei 4xx/5xx mit Körper). */
export const fetchSseTransport: SseTransport = {
	async postStream(url, body, headers, onChunk, signal) {
		const res = await fetch(url, {
			method: 'POST',
			headers: { 'content-type': 'application/json', ...headers },
			body: JSON.stringify(body),
			signal,
		});
		const reader = res.body?.getReader();
		if (reader) {
			const dec = new TextDecoder();
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				onChunk(dec.decode(value, { stream: true }));
			}
		}
		return res.status;
	},
};

/** JSON-Transport für ping/listModels: wirft bei Nicht-2xx wie der Obsidian-Transport (`requestUrl` wirft dort). */
export const fetchJsonTransport: JsonTransport = {
	async getJson(url, headers) {
		const res = await fetch(url, { headers: headers ?? {} });
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		return (await res.json()) as unknown;
	},
	async postJson(url, body, headers) {
		const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...(headers ?? {}) }, body: JSON.stringify(body) });
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		return (await res.json()) as unknown;
	},
};

/** Kit `CapabilityFetch` über fetch: `null`, wenn die Antwort kein 2xx mit JSON ist (wie `requestUrlCapabilityFetch`). */
export const fetchCapability: CapabilityFetch = async (req) => {
	try {
		const res = await fetch(req.url, { method: req.method ?? 'GET', headers: req.headers ?? {}, ...(req.body !== undefined ? { body: req.body } : {}) });
		if (!res.ok) return null;
		return { json: (await res.json()) as unknown };
	} catch {
		return null;
	}
};

/** Uhr für Node (`realClock` des Kits greift auf `window`). */
export const nodeClock: ClockPort = {
	now: () => Date.now(),
	setTimeout: (fn, ms) => setTimeout(fn, ms) as unknown as number,
	clearTimeout: (id) => { clearTimeout(id as unknown as ReturnType<typeof setTimeout>); },
};
