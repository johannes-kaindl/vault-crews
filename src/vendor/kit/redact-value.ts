// vendored from obsidian-kit@0.169.0, src/pure/redact-value.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Herkunft: vault-crews `core/run-files.ts` (Welle 50). `redactFields` aus code-kit leert zusätzlich jedes Feld, das nach einem Geheimnis heißt (`token`, `password`), und kennt keine eingetragenen Schlüssel.
import { redactKeysInValue, redactText } from "./redact";
import { mapTexts } from "./map-texts";

/** Eine Kopie von `value` für eine Datei, die liegen bleibt und mit abgeglichen wird: ohne die eingetragenen Schlüssel (`keys`) und ohne alles, was wie ein Schlüssel, Token oder Kennwort
 *  aussieht, in jeder Tiefe und auch in Feldnamen. Ein zweites Mal angewendet ändert sie nichts mehr. Wirft fail-closed, wenn der Wert kein JSON-Abbild hat: Dann schreibt der Aufrufer nichts. */
export function redactForStorage<T>(value: T, keys: readonly (string | undefined)[]): T {
  return mapTexts(redactKeysInValue(value, [...keys]), (text) => redactText(text).text, { names: true }) as T;
}
