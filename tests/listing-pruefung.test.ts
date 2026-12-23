import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { CREW_MARKER } from "../src/vendor/kit-app/vault-crews/core/action-executor";
import { parseAgentDef, parseTeamDef } from "../src/vendor/kit-app/vault-crews/core/crew-parser";
import { abschnitt, istEnglisch, PLATZHALTER, pruefeDigest, TEAM_ID, ZIEL } from "../scripts/listing-pruefung";

const lies = (p: string): string => readFileSync(new URL(`../docs/images/fixture/listing/notes/${p}`, import.meta.url), "utf-8");
const teile = (p: string): { fm: Record<string, unknown>; body: string } => {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(lies(p));
  if (!m) throw new Error(`${p}: kein Frontmatter`);
  return { fm: parse(m[1] as string) as Record<string, unknown>, body: m[2] as string };
};
const fuelle = (text: string, inhalt: string): string => {
  const a = abschnitt(text);
  return `${a.davor}\n${inhalt}\n${a.danach}`;
};
const GUT = "- Beans are planted and the carrots need water.\n- The hose leaks and seeds have to be ordered.";

describe("Listing-Fixture", () => {
  it("die Übersicht trägt die Marker, die der Code für die Crew sucht", () => {
    const { start, end } = CREW_MARKER(TEAM_ID);
    expect(lies(ZIEL)).toContain(`${start}\n${PLATZHALTER}\n${end}`);
  });

  it("Crew und Agent parsen ohne Fehler", () => {
    const agent = teile("_crews/agents/digest-writer.md");
    const a = parseAgentDef("_crews/agents/digest-writer.md", agent.fm, agent.body);
    expect(a.ok ? [] : a.errors).toEqual([]);
    const t = parseTeamDef(`_crews/teams/${TEAM_ID}.md`, teile(`_crews/teams/${TEAM_ID}.md`).fm, {
      knownAgents: ["digest-writer"],
      maxima: { maxWrites: 10, maxLlmCalls: 20, wallClockMs: 600_000, maxNoteBytes: 100_000, callTimeoutMs: 300_000, stallTimeoutMs: 60_000 },
      denylist: [],
    });
    expect(t.ok ? [] : t.errors).toEqual([]);
  });
});

describe("pruefeDigest", () => {
  const vorher = lies(ZIEL);

  it("nimmt zwei englische Listenpunkte im Abschnitt an", () => {
    expect(pruefeDigest(vorher, fuelle(vorher, GUT))).toBe(GUT);
  });

  it.each([
    ["ungefüllt", vorher],
    ["deutsch", fuelle(vorher, "- Die Bohnen sind gesetzt.\n- Der Schlauch ist undicht.")],
    ["ein Punkt", fuelle(vorher, "- The beans are planted and the hose is leaking.")],
    ["Fließtext", fuelle(vorher, "The beans are planted and in the bed. The hose is leaking.")],
    ["mit Überschrift", fuelle(vorher, `## Summary\n${GUT}`)],
    ["außerhalb geändert", fuelle(vorher, GUT).replace("[[Tools]]", "[[Other]]")],
  ])("lehnt ab: %s", (_name, nachher) => {
    expect(() => pruefeDigest(vorher, nachher)).toThrow();
  });

  it("erkennt Deutsch ohne Umlaute", () => {
    expect(istEnglisch("Die Bohnen und der Schlauch sind the and.")).toBe(false);
  });
});
