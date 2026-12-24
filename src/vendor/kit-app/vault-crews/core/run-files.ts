// vendored from obsidian-kit@0.166.0, src/apps/vault-crews/core/run-files.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Die zwei Schreibwege, die jeder Vorgang an einem Lauf teilt (Lauf, Anwenden, Verwerfen, Wiederherstellung): der Lauf-Ordner
 *  (`run.md`, `state.json`, geschwärzt) und die Ein-Lauf-Sperre. Pure: nur über Ports. */
import { t } from '../../../kit/i18n';
import { vaultDirname } from '../../../kit/vault-path';
import { redactKeysInValue } from '../../../kit/redact';
import { errorMessage } from '../../../kit/error-message';
import { isPlainObject } from '../../../kit/settings_schema';
import { buildRunMd, buildStateJson } from './run-log';
import type { VaultPort } from './ports';
import type { RunState } from './types';

/** Die Schwärzung des Lauf-Zustands warf (fail-closed); es wurde nichts geschrieben. */
export class RedactionFailed extends Error {
	constructor(reason: string) { super(t('run.notRedactable', reason)); }
}

export interface RunFilesDeps { vault: VaultPort; crewRoot: string; redactKeys: readonly (string | undefined)[] }

async function writeFile(vault: VaultPort, path: string, content: string): Promise<void> {
	if (await vault.exists(path)) await vault.modify(path, content);
	else await vault.create(path, content);
}

/** Schwärzt den Zustand (fail-closed), übernimmt das Ergebnis in `state` und schreibt erst run.md, dann state.json. */
export async function persistRun(state: RunState, deps: RunFilesDeps): Promise<void> {
	const dir = `${deps.crewRoot}/runs/${state.runId}`;
	try { await deps.vault.mkdir(dir); } catch { /* existiert bereits */ }
	// EINE Stelle, an der alles vorbeikommt, was den Lauf verlässt: Log, state.json und
	// der zurückgegebene RunResult stammen aus diesem Objekt. Fehlerkörper sind der
	// wahrscheinliche Weg, auf dem ein Schlüssel in den (gesyncten) Vault gerät —
	// manche Gateways spiegeln den Authorization-Header in ihrer 401-Antwort.
	let redacted: RunState;
	try {
		redacted = redactKeysInValue(state, [...deps.redactKeys]);
	} catch (e) {
		throw new RedactionFailed(errorMessage(e));
	}
	Object.assign(state, redacted);
	await writeFile(deps.vault, `${dir}/run.md`, buildRunMd(state));
	await writeFile(deps.vault, `${dir}/state.json`, buildStateJson(state));
}

export interface RunLockDeps { vault: VaultPort; crewRoot: string; now(): number; wallClockMs: number }
export interface HeldRunLock { runId: string; release(): Promise<void> }

/** Non-dotfile: Obsidians TFile-Index indiziert keine Dotfiles, `vault.read`/`vault.modify` würden auf `.lock` zur Laufzeit werfen. */
function runLockPath(crewRoot: string): string {
	return `${crewRoot}/runs/run-lock.json`;
}

function isHeld(content: string, deps: RunLockDeps): boolean {
	try {
		const parsed: unknown = JSON.parse(content);
		if (!isPlainObject(parsed) || parsed.active === false || typeof parsed.startedAt !== 'number') return false;
		return deps.now() - parsed.startedAt <= deps.wallClockMs;
	} catch {
		return false;   // korrupt → verwaist, übernehmen
	}
}

/** null: ein anderer Lauf hält die Sperre. `runId` wird erst gewählt, wenn sie frei ist (die Sperre schützt die Wahl vor einem Wettlauf). */
export async function takeRunLock(deps: RunLockDeps, want: { runId(): Promise<string>; startedAt: number }): Promise<HeldRunLock | null> {
	const path = runLockPath(deps.crewRoot);
	const locked = await deps.vault.exists(path);
	if (locked && isHeld(await deps.vault.read(path).catch(() => ''), deps)) return null;
	// Die endgültige Lauf-Id steht fest, bevor die Sperrdatei sie trägt (die Wiederherstellung nach einem Absturz liest
	// `runs/<runId>/state.json` aus ihr).
	const runId = await want.runId();
	const content = JSON.stringify({ active: true, runId, startedAt: want.startedAt });
	if (locked) {
		// Noch einmal beim Schreiben geprüft: zwischen der Prüfung oben und hier kann ein anderer Lauf die Sperre genommen haben.
		let taken = false;
		await deps.vault.process(path, (current) => {
			taken = isHeld(current, deps);
			return taken ? current : content;
		});
		if (taken) return null;
	} else {
		// `vault.create` legt keinen Ordner an: in einem Vault, in dem die Crews von Hand angelegt wurden, fehlt
		// `<crewRoot>/runs/` noch. `mkdir` ist idempotent und rekursiv (VaultPort).
		await deps.vault.mkdir(vaultDirname(path));
		await deps.vault.create(path, content);
	}
	return { runId, release: () => releaseRunLock(deps.vault, deps.crewRoot, runId) };
}

/** Gibt frei, wenn die Datei noch `runId` trägt (nach Ablauf kann ein anderer Lauf sie übernommen haben). Die Datei wird nie gelöscht. */
export async function releaseRunLock(vault: VaultPort, crewRoot: string, runId: string): Promise<void> {
	const path = runLockPath(crewRoot);
	if (!(await vault.exists(path))) return;
	try {
		await vault.process(path, (current) => {
			let lock: unknown;
			try {
				lock = JSON.parse(current);
			} catch {
				return current;
			}
			return isPlainObject(lock) && lock.runId === runId ? JSON.stringify({ active: false }) : current;
		});
	} catch (e) {
		// Fehlt die Sperrdatei inzwischen, gibt es nichts freizugeben.
		if (await vault.exists(path)) throw e;
	}
}
