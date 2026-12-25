// vendored from obsidian-kit@0.169.0, src/pure/agent-library.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Die gemeinsame Sammlung für Rollen, Skills und Gedächtnis (Konzept `_SDD/2026-12-23-rollen-skills-gedaechtnis-konzept.md`, Stufe 1): ein Ordner im Vault mit
 *  `Roles/`, `Skills/` und `Memory/`. Der Unterordner sagt, was eine Notiz ist, der Dateiname ist ihr Name. Hier stehen die Ordnernamen, der Schreibschutz und der
 *  Leser für Rollen und Skills; das Lesen aus dem Vault macht `obsidian/agent-library.ts`. Herkunft des Skill-Lesers: koda-agent `core/skills/skill.ts`. Kein `obsidian`-Import. */
import { isInFolder } from "./folder-scope";
import { coerceStringList } from "./string-list";
import { parseFrontmatter } from "./frontmatter";
import { joinVaultPath, normalizeVaultDir } from "./vault-path";

export const AGENT_LIBRARY_DEFAULT_FOLDER = "AI";
export const ROLES_SUBFOLDER = "Roles";
export const SHARED_SKILLS_SUBFOLDER = "Skills";
export const SHARED_MEMORY_SUBFOLDER = "Memory";
/** Dateiname eines Skills im offenen Standard „Agent Skills“ (`Skills/<name>/SKILL.md`). */
const SKILL_FILE = "skill.md";

/** Der Ordner der gemeinsamen Sammlung, wie ihn alle Leser und der Schutz verstehen: ohne Randleerzeichen, ohne führendes `./` und ohne Randschrägstriche. */
export function libraryBase(folder: string): string {
  return normalizeVaultDir(folder.trim().replace(/^(\.\/)+/, ""));
}

/** Liegt `path` in den Rollen, Skills oder im Gedächtnis der gemeinsamen Sammlung? Wer ohne Nutzer schreibt, lehnt dort ab; wer mit ihm schreibt, fragt nach.
 *  Gelesen wird wie das strengste Dateisystem (`Roles `, `roles.` sind dort `Roles`). Ein leerer Ordner (auch `/`) ist die Vault-Wurzel; `null` schützt nichts. */
export function isAgentLibraryProtected(path: string, folder: string | null): boolean {
  if (folder === null) return false;
  const base = libraryBase(folder);
  return [ROLES_SUBFOLDER, SHARED_SKILLS_SUBFOLDER, SHARED_MEMORY_SUBFOLDER]
    .some((sub) => isInFolder(path, joinVaultPath(base, sub), { self: true, reading: "filesystem" }));
}

/** Der Name, unter dem eine Notiz in `dir` geführt wird: `<dir>/<name>.md`, mit `skillFolders` auch `<dir>/<name>/SKILL.md`. Tiefer liegende Notizen sind keine Einträge. */
export function libraryEntryName(path: string, dir: string, options: { skillFolders?: boolean } = {}): string | null {
  if (!isInFolder(path, dir, { ignoreCase: true }) || !/\.md$/i.test(path)) return null;
  const depth = dir === "" ? 0 : normalizeVaultDir(dir).split("/").length;
  const rest = path.split("/").slice(depth);
  const [first = "", second = ""] = rest;
  if (rest.length === 1) return first.slice(0, -3);
  if (options.skillFolders === true && rest.length === 2 && second.toLowerCase() === SKILL_FILE) return first;
  return null;
}

/** Name aus einem Verweis: `[[Ordner/name|Alias]]`, `name` oder `name.md`; `[[…/name/SKILL]]` meint den Skill `name`. `""`, wenn nichts bleibt. */
export function libraryRefName(ref: string): string {
  let s = ref.trim();
  if (s.startsWith("[[") && s.endsWith("]]")) s = s.slice(2, -2);
  s = s.split("|")[0]?.split("#")[0]?.trim() ?? "";
  const parts = s.replace(/\.md$/i, "").split("/").filter((p) => p !== "");
  const last = parts[parts.length - 1] ?? "";
  return last.toLowerCase() === "skill" && parts.length > 1 ? (parts[parts.length - 2] ?? "") : last;
}

/** Ein Skill: benannte Verhaltensanweisung. Der Name ist der Dateiname, bewusst KEIN Frontmatter-Feld, damit es keine zweite Wahrheit über den Namen gibt. */
export interface Skill {
  name: string;
  description: string;
  enabled: boolean;
  /** `pinned: true` im Frontmatter: der Body geht immer voll in den Prompt. */
  pinned: boolean;
  body: string;
  /** Die gewählte Rolle lädt diesen Skill mit. Kein Dateistand: nicht speichern. */
  rolePinned?: boolean;
}

export type ParseResult =
  | { ok: true; skill: Skill }
  | { ok: false; name: string; reason: "no-description" };

/** `parseFrontmatter` wirft nie und liefert Strings: fehlt der Block, ist `data` leer, und `enabled: false` kommt als "false" an. Deshalb gibt es genau einen Fehlergrund. */
export function parseSkill(name: string, raw: string): ParseResult {
  const fm = parseFrontmatter(raw);
  const desc = fm.data["description"];
  if (typeof desc !== "string" || desc.trim() === "") return { ok: false, name, reason: "no-description" };
  // Umgekehrte Vorgaben: `enabled` gilt, wenn nicht ausdrücklich `false`; `pinned` nur bei ausdrücklichem `true`.
  return { ok: true, skill: { name, description: desc.trim(), enabled: flag(fm.data["enabled"]) !== "false", pinned: flag(fm.data["pinned"]) === "true", body: fm.body.trim() } };
}

function flag(v: unknown): string {
  return typeof v === "string" ? v.trim().toLowerCase() : "";
}

/** Eine Rolle: wer spricht und in welcher Haltung. */
export interface Role {
  name: string;
  description: string;
  enabled: boolean;
  /** Namen der Skills, die mit der Rolle voll geladen werden. */
  skills: string[];
  body: string;
}

export type RoleResult =
  | { ok: true; role: Role }
  | { ok: false; name: string; reason: "no-description" | "no-text" };

export function parseRole(name: string, raw: string): RoleResult {
  const fm = parseFrontmatter(raw);
  const desc = fm.data["description"];
  if (typeof desc !== "string" || desc.trim() === "") return { ok: false, name, reason: "no-description" };
  const body = fm.body.trim();
  if (body === "") return { ok: false, name, reason: "no-text" };
  const skills = coerceStringList(fm.data["skills"]).map(libraryRefName).filter((s) => s !== "");
  return { ok: true, role: { name, description: desc.trim(), enabled: flag(fm.data["enabled"]) !== "false", skills, body } };
}

/** Der Abschnitt der Rolle im System-Prompt. Er nennt den Rang, weil die Rolle hinter den Regeln steht und sonst wie eine gleichrangige Anweisung wirkt. */
export function roleSection(role: Role): string {
  return `## Role: ${role.name}\nSpeak and judge in this role. The rules above, the user's message and the skills take precedence over it.\n\n${role.body}`;
}

/** Eigene Skills eines Plugins zuerst, gemeinsame dahinter; bei Namensgleichheit (Groß/klein egal) gewinnt der eigene. */
export function mergeSkills(own: readonly Skill[], shared: readonly Skill[]): Skill[] {
  const taken = new Set(own.map((s) => s.name.toLowerCase()));
  const out = [...own];
  for (const s of shared) {
    const key = s.name.toLowerCase();
    if (!taken.has(key)) { taken.add(key); out.push(s); }
  }
  return out;
}
