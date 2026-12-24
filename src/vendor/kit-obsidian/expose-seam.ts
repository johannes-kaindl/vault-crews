// vendored from obsidian-kit@0.166.0, src/obsidian/expose-seam.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { Plugin } from "obsidian";

/** Legt je Name eine Durchreiche ans Plugin-Objekt: Lesen liefert das Feld der App (eine Methode an die App gebunden), Schreiben setzt es dort.
 *
 *  Für Plugins, deren Zustand in eine App-Klasse gewandert ist: Nachbar-Plugins lesen `plugin.api`, GUI-Smoke, README-Aufnahme, `setPluginSetting` und Tests rufen Felder und Methoden weiter am Plugin-Objekt,
 *  auch `private` (zur Laufzeit sichtbar), deshalb sind `names` bloße Zeichenketten.
 *
 *  Träger (gelesen am 2026-12-13): koda-agent, neurovim, slide-deck, vault-crews, vault-retrieval (`index.ts`, fünf gleiche Rümpfe `exposeSeam`, Vorlage vault-crews).
 *  Varianten: pseudonymizer `defineSeam` trennt Felder und Methoden (gleiche Wirkung beim Lesen, Grund steht nirgends), protocol-droid `installSeam` macht Felder nur lesbar und aufzählbar
 *  (Grund steht nirgends; es gibt dafür keine Option). Eine berechnete Größe (`statusBar`, `vadComplete` in protocol-droid) ist ein Getter der App-Klasse.
 *  @example exposeSeam(plugin, app, ["settings", "api", "saveSettings"]); */
export function exposeSeam(plugin: Plugin, app: object, names: readonly string[]): void {
  const target = app as Record<string, unknown>;
  const props: PropertyDescriptorMap = {};
  for (const name of names) {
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
