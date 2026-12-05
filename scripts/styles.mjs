// styles.css ist die Kopie der Kit-Konstante VAULT_CREWS_CSS (das Kit injiziert kein CSS). Nach jedem Neu-Vendoring: `npm run styles`; der Verdrahtungstest wird rot, wenn die Kopie driftet.
import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";

const kit = JSON.parse(readFileSync("src/vendor/kit-app/VENDOR.json", "utf8"));
const out = await build({
  stdin: { contents: 'export { VAULT_CREWS_CSS } from "./src/vendor/kit-app/vault-crews/css";', resolveDir: process.cwd(), loader: "ts" },
  bundle: true, write: false, format: "esm", platform: "node", logLevel: "error",
  // Die Kit-Module importieren `obsidian`; für das Lesen einer Konstante reicht ein Stumpf.
  plugins: [{ name: "obsidian-stub", setup(b) {
    b.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "stub" }));
    b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "module.exports = new Proxy({}, { get: (_t, k) => k === '__esModule' ? false : class {} });", loader: "js" }));
  } }],
});
const { VAULT_CREWS_CSS } = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
const head = `/* Vault Crews — styles. Kopie der Kit-Konstante VAULT_CREWS_CSS (obsidian-kit ${kit.version}, src/apps/vault-crews/css.ts); nicht hier ändern, sondern im Kit, dann \`npm run styles\`. */\n`;
writeFileSync("styles.css", head + VAULT_CREWS_CSS);
console.log(`styles.css: ${VAULT_CREWS_CSS.length} Zeichen aus obsidian-kit ${kit.version}`);
