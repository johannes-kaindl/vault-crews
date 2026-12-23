// Verdrahtung: `main.ts` montiert die vendorte App, und `styles.css` ist die Kopie der App-Konstante. Die Fachtests liegen im obsidian-kit (`tests/apps/vault-crews`).
import { readFileSync } from "node:fs";
import type { App, PluginManifest } from "obsidian";
import { describe, expect, it } from "vitest";
import VaultCrewsPlugin from "../src/main";
import { SEAM, type VaultCrewsApp } from "../src/vendor/kit-app/vault-crews";
import { VAULT_CREWS_CSS } from "../src/vendor/kit-app/vault-crews/css";
import { isToolProviderApi } from "../src/vendor/kit/tool-provider";
import { isVaultCrewsApi } from "../src/vendor/kit/vault-crews-source";
import { makeFakeApp } from "./__mocks__/obsidian";

const MANIFEST = { id: "vault-crews", name: "Vault Crews", version: "0.0.0", minAppVersion: "1.15.1", author: "Test", description: "Test fixture manifest" } as PluginManifest;

type Mock = { commands: { id: string }[]; views: Record<string, unknown>; settingTabs: unknown[]; cliHandlers: Record<string, unknown>; registered: Array<() => unknown> };

describe("Verdrahtung", () => {
  it("montiert die Kit-App beim Laden: Befehle, Ansicht, Einstellungs-Tab, CLI, Naht und Plugin-API v1; das Entladen schließt die Schlange", async () => {
    const plugin = new VaultCrewsPlugin(makeFakeApp() as App, MANIFEST);
    await plugin.onload();
    const mock = plugin as unknown as Mock;
    expect(mock.commands.map((c) => c.id)).toEqual(["run-crew", "abort-current-run", "undo-last-run", "file-versions", "open-crews-panel", "open-last-run-log", "show-crew-folder", "install-example-crews"]);
    expect(Object.keys(mock.views)).toEqual(["vault-crews-panel"]);
    expect(mock.settingTabs).toHaveLength(1);
    expect(Object.keys(mock.cliHandlers)).toEqual(["status", "run", "list-crews", "last-run", "undo", "install-examples", "abort"].map((n) => `${MANIFEST.id}:${n}`));
    const seam = plugin as unknown as Record<string, unknown>;
    for (const name of SEAM) expect(Object.getOwnPropertyDescriptor(plugin, name), name).toBeDefined();
    expect(isVaultCrewsApi(seam.api)).toBe(true);
    expect(isToolProviderApi(seam.api)).toBe(true);
    expect((seam.settings as VaultCrewsApp["settings"]).crewRoot).toBe("_crews");
    expect(typeof seam.runCrew).toBe("function");
    const api = seam.api as { run(id: string, o: { caller: string }): Promise<unknown> };
    for (const callback of [...mock.registered].reverse()) callback();
    expect(await api.run("team", { caller: "test" })).toMatchObject({ error: "unloaded" });
  });

  it("styles.css ist die Kopie der App-Konstante", () => {
    const css = readFileSync("styles.css", "utf8");
    expect(css.slice(css.indexOf("\n") + 1)).toBe(VAULT_CREWS_CSS);
  });
});
