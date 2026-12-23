/**
 * Reine Prüfung eines Laufs der Listing-Crew (`scripts/listing.ts`): Was nach dem Lauf in der Übersicht steht, muss zur
 * Aussage der Bilder passen, sonst schreibt der Treiber kein Bild.
 */
export const TEAM_ID = "reading-digest";
export const ZIEL = "Weekly overview.md";
export const PLATZHALTER = "_No digest yet._";
/** Länger passt nicht in die Kästen der Store-Bilder. */
export const HOECHSTLAENGE = 200;

/** Text vor dem Abschnitt (samt Startmarke), sein Inhalt und der Rest (samt Endmarke). */
export function abschnitt(text: string, teamId = TEAM_ID): { davor: string; inhalt: string; danach: string } {
  const start = `<!-- crew:${teamId} -->`;
  const ende = `<!-- /crew:${teamId} -->`;
  const a = text.indexOf(start);
  const b = text.indexOf(ende);
  if (a < 0 || b < a) throw new Error(`Marker ${start} / ${ende} fehlen`);
  return { davor: text.slice(0, a + start.length), inhalt: text.slice(a + start.length, b).trim(), danach: text.slice(b) };
}

/** Grobe Sprachprobe für zwei Sätze Gartennotiz: keine deutschen Wörter, mindestens zwei englische Funktionswörter. */
export function istEnglisch(text: string): boolean {
  if (/[äöüß]/i.test(text)) return false;
  if (/\b(der|das|und|ist|nicht|werden|wird|eine|einen|sind|sollten|noch|müssen)\b/i.test(text)) return false;
  return (text.match(/\b(the|is|are|and|to|be|a|need|needs|has|have|should|while|but)\b/gi)?.length ?? 0) >= 2;
}

export const saetze = (text: string): number => text.split(/[.!?]+(?=\s|$)/).filter((s) => s.trim() !== "").length;

/** Liefert den neuen Abschnitt; wirft, wenn der Lauf nicht genau diesen Abschnitt mit zwei kurzen englischen Sätzen gefüllt hat. */
export function pruefeDigest(vorher: string, nachher: string): string {
  const alt = abschnitt(vorher);
  const neu = abschnitt(nachher);
  if (neu.davor !== alt.davor || neu.danach !== alt.danach) throw new Error("der Lauf hat Text außerhalb des Abschnitts geändert");
  const t = neu.inhalt;
  if (t === "" || t === alt.inhalt) throw new Error("der Abschnitt ist nicht gefüllt");
  if (!istEnglisch(t)) throw new Error(`die Antwort ist nicht englisch: ${t}`);
  if (/^\s*(#|[-*] )/m.test(t)) throw new Error(`die Antwort ist kein Fließtext: ${t}`);
  if (saetze(t) !== 2) throw new Error(`${saetze(t)} statt 2 Sätze: ${t}`);
  if (t.length > HOECHSTLAENGE) throw new Error(`${t.length} Zeichen, höchstens ${HOECHSTLAENGE}: ${t}`);
  return t;
}
