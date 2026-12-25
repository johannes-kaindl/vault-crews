// vendored from obsidian-kit@0.169.0, src/pure/crew-files.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Wo Crew-Dateien liegen: `<crewRoot>/teams/<id>.md` und `<crewRoot>/agents/<id>.md`. vault-crews baut für einen Lauf genau diese Pfade; eine Datei in einem Unterordner steht zwar in der
 *  Dateiliste des Ordners, ausführen lässt sie sich nicht. Pure, ohne `obsidian`-Import. */
import { noteName } from "./rel-path";
import { normalizeVaultDir, vaultDirname } from "./vault-path";
import type { CrewFileKind } from "./vault-crews-source";

const folderOf = (kind: CrewFileKind, crewRoot: string): string => normalizeVaultDir(`${crewRoot.trim()}/${kind}s`);

/** Der Ordner, in dem die Datei direkt liegen müsste; `null`, wenn sie dort liegt. */
export function misplacedCrewFile(kind: CrewFileKind, path: string, crewRoot: string): string | null {
  const folder = folderOf(kind, crewRoot);
  return vaultDirname(path) === folder ? null : folder;
}

/** Die Ids der Crews oder Agenten, die ein Lauf findet, aus der (rekursiven) Dateiliste ihres Ordners. */
export function crewFileIds(kind: CrewFileKind, paths: readonly string[], crewRoot: string): string[] {
  return paths.filter((p) => misplacedCrewFile(kind, p, crewRoot) === null).map(noteName);
}
