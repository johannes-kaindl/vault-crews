// vendored from obsidian-kit@0.166.0, src/apps/vault-crews/core/install-examples.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { VaultPort } from "./ports";
import type { Lang } from "../../../kit/i18n";
import * as DE from "./example-assets";
import * as EN from "./example-assets-en";
import { normalizeVaultDir } from "../../../kit/vault-path";
import { CliActionError } from "../../../kit/cli-contract";
import { errorMessage } from "../../../kit/error-message";

/** Pfade (relativ zur Crew-Wurzel) und Inhalte der Beispiel-Crews je Sprache. Die Dateinamen
 *  tragen die Sprache der Vault-Oberfläche mit (`task-triage.md` / `notiz-tagger.md` …), damit
 *  der Crew-Name im Befehl und die Datei im Explorer zusammenpassen. */
function exampleAssets(lang: Lang): { path: string; content: string }[] {
  if (lang === "de") {
    return [
      { path: "agents/triage-analyst.md", content: DE.TRIAGE_ANALYST_AGENT },
      { path: "agents/briefing-autor.md", content: DE.BRIEFING_AUTOR_AGENT },
      { path: "teams/task-triage.md", content: DE.TASK_TRIAGE_TEAM },
      { path: "teams/daily-briefing.md", content: DE.DAILY_BRIEFING_TEAM },
      { path: "runs/runs.base", content: DE.RUNS_BASE },
      { path: "agents/notiz-tagger.md", content: DE.NOTIZ_TAGGER_AGENT },
      { path: "agents/reifegrad-tagger.md", content: DE.REIFEGRAD_TAGGER_AGENT },
      { path: "teams/notiz-tagger.md", content: DE.NOTIZ_TAGGER_TEAM },
      { path: "teams/reifegrad-tagger.md", content: DE.REIFEGRAD_TAGGER_TEAM },
      { path: "agents/eingang-sortierer.md", content: DE.EINGANG_SORTIERER_AGENT },
      { path: "teams/eingang-einsortieren.md", content: DE.EINGANG_EINSORTIEREN_TEAM },
      { path: "agents/transkript-kurator.md", content: DE.TRANSKRIPT_KURATOR_AGENT },
      { path: "teams/transkript-einordnen.md", content: DE.TRANSKRIPT_EINORDNEN_TEAM },
    ];
  }
  return [
    { path: "agents/triage-analyst.md", content: EN.TRIAGE_ANALYST_AGENT },
    { path: "agents/briefing-author.md", content: EN.BRIEFING_AUTHOR_AGENT },
    { path: "teams/task-triage.md", content: EN.TASK_TRIAGE_TEAM },
    { path: "teams/daily-briefing.md", content: EN.DAILY_BRIEFING_TEAM },
    { path: "runs/runs.base", content: EN.RUNS_BASE },
    { path: "agents/note-tagger.md", content: EN.NOTE_TAGGER_AGENT },
    { path: "agents/maturity-tagger.md", content: EN.MATURITY_TAGGER_AGENT },
    { path: "teams/note-tagger.md", content: EN.NOTE_TAGGER_TEAM },
    { path: "teams/maturity-tagger.md", content: EN.MATURITY_TAGGER_TEAM },
    { path: "agents/inbox-sorter.md", content: EN.INBOX_SORTER_AGENT },
    { path: "teams/sort-inbox.md", content: EN.SORT_INBOX_TEAM },
    { path: "agents/transcript-curator.md", content: EN.TRANSCRIPT_CURATOR_AGENT },
    { path: "teams/classify-transcript.md", content: EN.CLASSIFY_TRANSCRIPT_TEAM },
  ];
}

/** Ein Lauf, der nach den ersten Dateien abbrach: `created` liegt schon im Vault. */
export class ExampleInstallError extends Error {
  constructor(readonly created: string[], cause: unknown) {
    super(errorMessage(cause));
    this.name = "ExampleInstallError";
  }
}

/** Die Crew-Wurzel als Ziel: leer (Vault-Wurzel), `..` und versteckte Ordner (auch der Konfigurationsordner) werden vor jedem
 *  Anlegen abgelehnt, auch im Trockenlauf. */
function exampleBase(root: string): string {
  const base = normalizeVaultDir(root);
  if (base === "" || base.split("/").some((part) => part.startsWith("."))) {
    throw new CliActionError("refused", "the crew folder is not a visible folder inside the vault", 'Set "Crew folder" in the settings of Vault Crews.');
  }
  return base;
}

/** Was ein Aufruf von {@link installExampleCrews} schreiben würde: die fehlenden Dateien mit Inhalt und die vorhandenen, die
 *  stehen bleiben. Liest nur. */
export async function planExampleCrews(
  vault: VaultPort,
  root: string,
  lang: Lang,
): Promise<{ base: string; create: { path: string; content: string }[]; skipped: string[] }> {
  const base = exampleBase(root);
  const create: { path: string; content: string }[] = [];
  const skipped: string[] = [];
  for (const asset of exampleAssets(lang)) {
    const path = `${base}/${asset.path}`;
    if (await vault.exists(path)) skipped.push(path);
    else create.push({ path, content: asset.content });
  }
  return { base, create, skipped };
}

/**
 * Installiert die sechs mitgelieferten Beispiel-Crews (Task-Triage,
 * Daily-Briefing, Notiz-Tagger, Reifegrad-Tagger, Eingangsordner einsortieren, Transkript einordnen) + ihre Agenten + das
 * `runs.base`-Dashboard in `<root>/…`, in der Sprache der Oberfläche (`lang`).
 * Schreibt NUR Ziele, die noch nicht existieren (nie ein Overwrite — der Nutzer
 * editiert Beispiel-Crews nach der Installation frei, ein erneuter Aufruf des
 * Commands darf lokale Änderungen nie zurücksetzen). `root` ist der konfigurierte
 * Crew-Wurzelordner (Settings, Default `_crews`).
 */
export async function installExampleCrews(
  vault: VaultPort,
  root: string,
  lang: Lang,
): Promise<{ created: string[]; skipped: string[] }> {
  const { base, create, skipped } = await planExampleCrews(vault, root, lang);
  await vault.mkdir(`${base}/agents`);
  await vault.mkdir(`${base}/teams`);
  await vault.mkdir(`${base}/runs`);

  const created: string[] = [];
  for (const { path, content } of create) {
    // Zwischen Planung und Anlegen kann die Datei entstanden sein (Sync, zweiter Aufruf): sie bleibt, der Rest wird geschrieben.
    if (await vault.exists(path)) {
      skipped.push(path);
      continue;
    }
    try {
      await vault.create(path, content);
    } catch (e) {
      if (await vault.exists(path)) {
        skipped.push(path);
        continue;
      }
      throw new ExampleInstallError(created, e);
    }
    created.push(path);
  }
  return { created, skipped };
}
