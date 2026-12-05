// vendored from obsidian-kit@0.128.0, src/apps/vault-crews/index.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Vault Crews als App im Kit (Welle 42): lokale LLM-Agenten-Teams als deterministische Pipelines auf dem Vault (collector → llm → actions) mit git-freiem Rückgängig, Lauf-Panel, Einstellungs-Tab,
 *  Befehle, Lauf-Schlange, Obsidian-CLI und die Plugin-API v1 (Kit-Verträge `vault-crews-source` und `tool-provider`). Das Plugin trägt nur noch Manifest, `main.ts` (`extends Plugin`, ruft `mountVaultCrews`),
 *  `styles.css` (Kopie von `VAULT_CREWS_CSS` aus `./css`, nicht aus diesem Index), Doku, den GUI-Smoke und den Messrahmen; vendort wird `src/apps/vault-crews/` über `tools/kit-sync` nach `src/vendor/kit-app/vault-crews/`.
 *  Kein Export über das Haupt-Barrel.
 *
 *  Die Naht für Nachbar-Plugins und Treiber bleibt, wie sie am Plugin war: `plugin.api`, `plugin.settings`, `plugin.saveSettings()`, die Bedien-Methoden und die Prüfnähte des GUI-Smoke ({@link SEAM}). */
import type { Plugin } from "obsidian";
import { VaultCrewsApp } from "./obsidian/app";

export { VAULT_CREWS_STRINGS, VAULT_CREWS_STRINGS_EN, VAULT_CREWS_STRINGS_DE } from "./strings";
export { VaultCrewsApp } from "./obsidian/app";
export type { VaultCrewsPluginApi } from "./core/api";

/** Die Namen, unter denen die Verdrahtung am Plugin-Objekt sichtbar bleibt. Am Plugin standen sie als Felder und Methoden (auch `private`, zur Laufzeit sichtbar); Nachbar-Plugins lesen `api`,
 *  der GUI-Smoke, die README-Aufnahme und die Tests rufen die übrigen. */
export const SEAM = [
  "settings", "api", "lastRuns", "teamCache", "strayCount", "queue", "requestSession", "statusItem", "llm", "vault", "meta", "snapshot", "clock",
  "loadSettings", "saveSettings", "runCrew", "heartbeatTick", "abortCurrentRun", "undoLastRun", "startUndo", "performUndo", "installExamples", "activatePanel", "refreshTeams",
  "getTeams", "getStrayCrewCount", "getQueuedCount", "getLastRunSummary", "openSettings", "openLog", "openCrewLog",
  "initPorts", "checkRecovery", "buildLlmClient", "effectiveEndpoints", "resolveActive", "probeEndpoint", "listModels", "modelContext", "resetModelContext", "requestSectionState", "refreshRequestSource",
  "managerRefusalReason", "showRunNotice", "onRunEvent", "onRunFinished",
] as const;

/** Legt je Name aus {@link SEAM} eine Durchreiche ans Plugin-Objekt: Lesen liefert das Feld der App (eine Methode an die App gebunden), Schreiben setzt es dort. */
function exposeSeam(plugin: Plugin, app: VaultCrewsApp): void {
  const target = app as unknown as Record<string, unknown>;
  const props: PropertyDescriptorMap = {};
  for (const name of SEAM) {
    props[name] = {
      get: (): unknown => {
        const value = target[name];
        return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(app) : value;
      },
      set: (value: unknown): void => { target[name] = value; },
      configurable: true,
    };
  }
  Object.defineProperties(plugin, props);
}

/** Baut die App, hängt das Entladen als erste Abmeldung an (es läuft damit nach allen anderen) und legt die Naht ans Plugin; geladen ist damit noch nichts. */
export function attachVaultCrews(plugin: Plugin): VaultCrewsApp {
  const app = new VaultCrewsApp(plugin);
  plugin.register(() => { app.unload(); });
  exposeSeam(plugin, app);
  return app;
}

/** Aufrufort: `onload`. Rückgabe ist der Ablauf (Zustand) für den Verdrahtungstest. */
export async function mountVaultCrews(plugin: Plugin): Promise<VaultCrewsApp> {
  const app = attachVaultCrews(plugin);
  await app.load();
  return app;
}
