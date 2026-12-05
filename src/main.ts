// Vault Crews — Einstieg. Das Plugin trägt nur Manifest, diese Verdrahtung und `styles.css`; alles andere ist die App `vault-crews` im obsidian-kit (`src/apps/vault-crews`), hier vendort nach
// `src/vendor/kit-app/vault-crews/`. Die App hängt ihre Naht (`api`, `settings`, Bedien-Methoden, `SEAM` im Index) an dieses Plugin-Objekt und das Entladen über `register`.
import { Plugin } from "obsidian";
import { mountVaultCrews } from "./vendor/kit-app/vault-crews";

export default class VaultCrewsPlugin extends Plugin {
  async onload(): Promise<void> {
    await mountVaultCrews(this);
  }
}
