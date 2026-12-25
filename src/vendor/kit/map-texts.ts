// vendored from obsidian-kit@0.169.0, src/pure/map-texts.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Herkunft: llm-lab `core/redact-pii.ts` (`mapTexts`, dort nur Werte); zweiter Verbraucher `redact-value.ts` (Werte und Feldnamen, Welle 50).
import { isRecord } from "./is-record";

/** Eine Kopie von `value`, in der jeder Text durch `change` gelaufen ist, in jeder Tiefe; Zahlen, Wahrheitswerte und `null` bleiben. Die Eingabe bleibt unverändert.
 *  `names`: auch die Feldnamen. Werden zwei Namen dabei gleich, bekommt der zweite `#2` angehängt, kein Wert geht verloren. Für JSON-Werte: ein Kreis läuft endlos, eine Klasse wird ein einfaches Objekt. */
export function mapTexts(value: unknown, change: (text: string) => string, options: { names?: boolean } = {}): unknown {
  if (typeof value === "string") return change(value);
  if (Array.isArray(value)) return value.map((v) => mapTexts(v, change, options));
  if (!isRecord(value)) return value;
  const out = new Map<string, unknown>();
  for (const [key, v] of Object.entries(value)) {
    const wanted = options.names === true ? change(key) : key;
    let name = wanted;
    for (let i = 2; out.has(name); i++) name = `${wanted}#${i}`;
    out.set(name, mapTexts(v, change, options));
  }
  return Object.fromEntries(out);
}
