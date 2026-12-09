// vendored from obsidian-kit@0.138.0, src/apps/vault-crews/core/crew-run.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Die Naht zwischen Lauf-Schlange, Plugin-API und Orchestrator: die frisch gelesene Crew-Datei bei der Annahme, und der eine Lauf je Eintrag
 *  der Schlange. Ohne Plugin testbar; `main.ts` liefert nur die Ports. Pure. */
import { touchedPaths, type CrewInspection, type CrewTouch } from './api';
import { acceptsNotes, parseTeamDef } from './crew-parser';
import { executeRun, type RunDeps } from './orchestrator';
import type { MetadataPort } from './ports';
import type { JobOutcome, RunJob } from './run-queue';
import type { RunLimits, TeamDef } from './types';

export interface CrewLookupDeps { meta: MetadataPort; crewRoot: string; denylist: string[]; maxima: RunLimits }

/** Liest die eine Crew-Datei `<crewRoot>/teams/<id>.md` und prüft sie wie der Lauf. Eine Id mit Pfadanteil ist keine Crew. */
export async function inspectCrew(crewId: string, deps: CrewLookupDeps): Promise<CrewInspection> {
	if (crewId === '' || /[/\\]/.test(crewId)) return { kind: 'unknown' };
	const path = `${deps.crewRoot}/teams/${crewId}.md`;
	// Nur ein Pfad, den die Dateiliste selbst führt: kein Raten über Groß-/Kleinschreibung oder Punkt-Segmente.
	if (!(await deps.meta.listMarkdownFiles(`${deps.crewRoot}/teams`)).includes(path)) return { kind: 'unknown' };
	let knownAgents: string[] = [];
	try {
		knownAgents = (await deps.meta.listMarkdownFiles(`${deps.crewRoot}/agents`)).map((p) => p.slice(p.lastIndexOf('/') + 1, -'.md'.length));
	} catch { knownAgents = []; }
	const parsed = parseTeamDef(path, await deps.meta.getFrontmatter(path), { knownAgents, maxima: deps.maxima, denylist: deps.denylist });
	if (!parsed.ok) return { kind: 'invalid', message: parsed.errors[0] ?? '' };
	const team = parsed.value;
	return { kind: 'ok', name: team.name, acceptsNotes: acceptsNotes(team), ...touchOf(team) };
}

function touchOf(team: TeamDef): CrewTouch {
	return { writeScope: [...team.writeScope], movesNotes: team.tasks.some((t) => t.kind === 'actions' && t.allowedActions.includes('note.move')) };
}

/** Führt den Lauf eines Eintrags: die Crew-Datei wird erst jetzt gelesen, die Übergabe geht als `input` mit, jeder Aufgabenbeginn ist ein
 *  Fortschritt. Jedes Ereignis geht an `deps.reporter` weiter. Trägt der Eintrag bestätigte Pfade, startet der Lauf nur, wenn die gelesene Crew
 *  nichts darüber hinaus berühren kann. */
export async function runJob(
	job: RunJob, signal: AbortSignal, progress: (taskIndex: number, taskTotal: number) => void, deps: Omit<RunDeps, 'abort' | 'input' | 'admit'>,
): Promise<JobOutcome> {
	const { confirmed } = job;
	const admit = confirmed === undefined ? {} : {
		admit: (team: TeamDef): string | null => {
			const folders = { crewRoot: deps.settings.crewRoot, configDir: deps.settings.configDir };
			const extra = touchedPaths(touchOf(team), folders).filter((p) => !confirmed.includes(p));
			return extra.length === 0 ? null : `Die Crew kann Pfade berühren, die nicht bestätigt wurden: ${extra.join(', ')}`;
		},
	};
	const result = await executeRun(`${deps.settings.crewRoot}/teams/${job.crewId}.md`, {
		...deps,
		...admit,
		abort: signal,
		input: { caller: job.caller, notes: [...job.notes] },
		reporter: {
			emit: (e) => {
				if (e.type === 'taskStarted') progress(e.index, e.total);
				deps.reporter.emit(e);
			},
		},
	});
	return { runId: result.runId, status: result.status, writes: result.writes, planned: 0, errorKind: result.errorKind, durationS: result.durationS };
}
