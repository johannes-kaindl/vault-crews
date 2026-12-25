// vendored from obsidian-kit@0.169.0, src/obsidian/vault-adapter-port.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Pfadbasierter Port über `vault.adapter` (Welle 47, F20). Für Dateien, die (noch) keine `TFile` sind: viele neue Dateien eines Imports, Punkt-Ordner, die der Vault nicht listet. Mobil-tauglich (kein `fs`).
// Vorlage: finance-ledger `obsidian/vault-port.ts` (die Obermenge); Form auch `BinaryStore` (code-kit `chunk-journal`, protocol-droid `VaultBinaryStore`; der Typ wird nicht importiert, ein Test hält die Passung).
// Jeder Pfad geht durch `normalizePath`; `""` und `"/"` sind die Vault-Wurzel.
// Benannte Unterschiede zu den Trägern:
//  - `list` liefert `{ files, folders }` (BinaryStore, adapter-Form), `listFiles` die sortierten Dateien (finance-ledger). Ein fehlender Ordner ist in beiden leer (`adapter.list` wirft dort).
//  - `mkdir` legt die Elternkette an und ist auf Vorhandenem still (finance-ledger, `ensureDir`). Es gibt keine „muss neu sein“-Stellung: `adapter.mkdir` ist im echten Obsidian rekursiv und wirft auf Vorhandenem nicht
//    (Review W47 am Quelltext von FileSystemAdapter und Capacitor-Adapter). Wer einen neuen Ordner braucht (protocol-droid, Besprechungs-Ordner), prüft vorher `exists` und trägt die Lücke zwischen beiden.
//  - `write` und `writeBinary` legen die Elternkette immer an (finance-ledger; protocol-droid tat es nicht).
//  - `write`, `writeBinary` und `mkdir` werfen unter Windows bei einem Doppelpunkt im Pfad (`assertWritableName`); der Adapter meldete dort Erfolg, und der Inhalt wäre weg.
//  - `remove` reicht durch und wirft bei Fehlendem (finance-ledger, protocol-droid; vault-crews prüft vorher `exists`).
// `write` und `writeBinary` kürzen eine vorhandene Datei, bevor sie schreiben; Zustände, die einen Abbruch überstehen müssen, schreibt `replaceTextSafely` (`replace-file-safely`).
import { normalizePath, Platform, type DataAdapter, type Stat } from "obsidian";
import { ensureDir } from "../kit/ensure-dir";
import { assertWritableName, vaultDirname } from "../kit/vault-path";

/** Die Adapter-Aufrufe, die der Port braucht (`app.vault.adapter` hat sie). */
export type VaultAdapterSource = Pick<DataAdapter, "exists" | "mkdir" | "read" | "readBinary" | "write" | "writeBinary" | "list" | "remove" | "rmdir" | "stat">;

export interface VaultAdapterPort {
  read(path: string): Promise<string>;
  readBinary(path: string): Promise<ArrayBuffer>;
  write(path: string, content: string): Promise<void>;
  writeBinary(path: string, data: ArrayBuffer): Promise<void>;
  exists(path: string): Promise<boolean>;
  mkdir(path: string): Promise<void>;
  /** Volle Vault-Pfade, wie `adapter.list` sie liefert. */
  list(dir: string): Promise<{ files: string[]; folders: string[] }>;
  /** Nur die Dateien, sortiert. */
  listFiles(dir: string): Promise<string[]>;
  remove(path: string): Promise<void>;
  rmdir(path: string, recursive: boolean): Promise<void>;
  stat(path: string): Promise<Stat | null>;
}

export function vaultAdapterPort(adapter: VaultAdapterSource): VaultAdapterPort {
  /** Der normalisierte Zielpfad, dessen Elternordner stehen. */
  const writable = async (path: string): Promise<string> => {
    const target = normalizePath(path);
    assertWritableName(target, Platform.isWin);
    await ensureDir(adapter, vaultDirname(target));
    return target;
  };
  const list = async (dir: string): Promise<{ files: string[]; folders: string[] }> => {
    const path = normalizePath(dir);
    if (!(await adapter.exists(path))) return { files: [], folders: [] };
    const { files, folders } = await adapter.list(path);
    return { files, folders };
  };
  return {
    read: (path) => adapter.read(normalizePath(path)),
    readBinary: (path) => adapter.readBinary(normalizePath(path)),
    write: async (path, content) => adapter.write(await writable(path), content),
    writeBinary: async (path, data) => adapter.writeBinary(await writable(path), data),
    exists: (path) => adapter.exists(normalizePath(path)),
    mkdir: async (path) => {
      const target = normalizePath(path);
      assertWritableName(target, Platform.isWin);
      if (target !== "/") await ensureDir(adapter, target);
    },
    list,
    listFiles: async (dir) => [...(await list(dir)).files].sort(),
    remove: (path) => adapter.remove(normalizePath(path)),
    rmdir: (path, recursive) => adapter.rmdir(normalizePath(path), recursive),
    stat: (path) => adapter.stat(normalizePath(path)),
  };
}
