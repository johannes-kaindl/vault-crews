// Der Obsidian-Mock kommt vendored aus obsidian-kit/src/testing (kit-sync).
import { Plugin } from "../vendor/kit/obsidian-mock";

export * from "../vendor/kit/obsidian-mock";

// Lücke im Kit-Mock (obsidian-kit 0.115.0): In Obsidian erbt `Plugin` `register` von `Component`, der Mock-`Plugin` hat es nicht.
// Kit `watchFolder` ruft `owner.register(...)`; ohne diese Zeile wirft er im Test, und `initDeferred` schluckt den Fehler still.
// Entfällt, sobald der Kit-Mock `Plugin.register` trägt (an den Master gemeldet, Welle 39).
const proto = Plugin.prototype as unknown as { register?: (cb: () => unknown) => void };
proto.register ??= function register(): void { /* wie Component.register im Mock: nichts */ };
