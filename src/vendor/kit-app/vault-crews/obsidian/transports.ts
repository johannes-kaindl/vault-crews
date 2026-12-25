// vendored from obsidian-kit@0.169.0, src/apps/vault-crews/obsidian/transports.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { requestJsonOrThrow } from "../../../kit-obsidian/request";
import { keyedRequest } from "../../../kit-obsidian/safe-redirect-request";
import type { JsonTransport } from "../core/ports";

/** Frist fuer Abfragen (ping, Modell-Liste, Modell-Info): kein Aufrufer setzt eine eigene, ohne Frist haengt ein stummer Server den Lauf. */
const GET_TIMEOUT_MS = 5_000;
/** Ein nicht gestreamter Lauf rechnet lange; kein Aufrufer in der App nutzt `postJson` heute. */
const POST_TIMEOUT_MS = 30 * 60_000;

/**
 * Non-Streaming-JSON ueber den Kit-Aufruf `requestJsonOrThrow` (`keyedRequest`: am Desktop Node, sonst ohne Schlüssel `requestUrl`): HTTP-Fehlerstatus wirft nicht, der
 * (Fehler-)Body wird geparst durchgereicht; Nicht-JSON → `null`, der Client entscheidet. Netzwerk-Fehler und abgelaufene Frist
 * rejecten — genau die Unterscheidung, die der LocalLlmClient fuer ping/listModels/modelInfo braucht.
 */
export class RequestUrlJsonTransport implements JsonTransport {
  async getJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
    return (await requestJsonOrThrow({ url, headers }, { timeoutMs: GET_TIMEOUT_MS, request: keyedRequest })).json ?? null;
  }

  async postJson(url: string, body: unknown, headers: Record<string, string> = {}): Promise<unknown> {
    return (await requestJsonOrThrow({ url, method: "POST", body, headers }, { timeoutMs: POST_TIMEOUT_MS, request: keyedRequest })).json ?? null;
  }
}
