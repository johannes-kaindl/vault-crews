// `assets/examples/<sprache>/**` ist der Klartext-Spiegel der Beispiel-Crews im Repo. Der Inhalt lebt in der App (obsidian-kit `src/apps/vault-crews`); hier steht, dass beides byte-gleich ist.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { installExampleCrews } from "../src/vendor/kit-app/vault-crews/core/install-examples";
import type { VaultPort } from "../src/vendor/kit-app/vault-crews/core/ports";

/** Gerade so viel Vault, wie der Installer braucht: er prüft, legt Ordner an und erzeugt. */
function sammelVault(): { port: VaultPort; dateien: Map<string, string> } {
  const dateien = new Map<string, string>();
  const port = {
    exists: (p: string) => Promise.resolve(dateien.has(p)),
    mkdir: () => Promise.resolve(),
    create: (p: string, c: string) => { dateien.set(p, c); return Promise.resolve(); },
  } as unknown as VaultPort;
  return { port, dateien };
}

function alleDateien(ordner: string): string[] {
  return readdirSync(ordner).flatMap((n) => { const p = join(ordner, n); return statSync(p).isDirectory() ? alleDateien(p) : [p]; });
}

describe.each(["de", "en"] as const)("assets/examples/%s ist byte-gleich zu den Beispielen der App", (lang) => {
  const wurzel = join("assets", "examples", lang);

  it("jede installierte Datei steht gleich im Spiegel, und der Spiegel hat keine weitere", async () => {
    const { port, dateien } = sammelVault();
    await installExampleCrews(port, "_crews", lang);
    expect(dateien.size).toBe(13);
    // Der Spiegel legt runs.base ohne den Ordner `runs/` ab.
    const erwartet = new Map([...dateien].map(([p, c]) => [p.slice("_crews/".length).replace(/^runs\//, ""), c]));
    const imRepo = alleDateien(wurzel).map((p) => relative(wurzel, p)).filter((p) => p !== ".DS_Store");
    expect(imRepo.sort()).toEqual([...erwartet.keys()].sort());
    for (const p of imRepo) expect(readFileSync(join(wurzel, p), "utf8"), p).toBe(erwartet.get(p));
  });
});
