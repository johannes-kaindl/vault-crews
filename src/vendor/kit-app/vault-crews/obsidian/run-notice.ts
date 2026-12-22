// vendored from obsidian-kit@0.161.0, src/apps/vault-crews/obsidian/run-notice.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { Notice } from "obsidian";
import { makeActivatable } from "../../../kit-obsidian/activatable";

/** Notice mit einem Klick-Weg. Obsidian nimmt fuer eine Notice ein DocumentFragment an;
 *  ohne DOM (Unit-Tests) faellt sie auf den reinen Text zurueck. */
export const NOTICE_WITH_LINK_MS = 12_000;

export function noticeWithLink(text: string, linkLabel: string, onClick: () => void): string | DocumentFragment {
  if (typeof createFragment !== "function") return text;
  return createFragment((frag) => {
    frag.appendText(`${text} `);
    const a = frag.createEl("a", { text: linkLabel, cls: "vault-crews-notice-link" });
    makeActivatable(a, (e) => {
      e.preventDefault();
      onClick();
    }, { role: "link" });
  });
}

/** Die Notice mit dem Klick-Weg. Beim Mausklick schließt Obsidian sie selbst, per Enter nicht: wer den Link aktiviert, schließt sie hier. */
export function showNoticeWithLink(text: string, linkLabel: string, onClick: () => void): Notice {
  const notice: Notice = new Notice(noticeWithLink(text, linkLabel, () => { notice.hide(); onClick(); }), NOTICE_WITH_LINK_MS);
  return notice;
}
