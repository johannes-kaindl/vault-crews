// vendored from obsidian-kit@0.169.0, src/apps/vault-crews/core/run-files.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Die zwei Schreibwege, die jeder Vorgang an einem Lauf teilt (Lauf, Anwenden, Verwerfen, Wiederherstellung): der Lauf-Ordner
 *  (`run.md`, `state.json`, geschwärzt) und die Ein-Lauf-Sperre. Pure: nur über Ports. */
import { t } from '../../../kit/i18n';
import { vaultDirname } from '../../../kit/vault-path';
import { redactForStorage } from '../../../kit/redact-value';
import { errorMessage } from '../../../kit/error-message';
import { isPlainObject } from '../../../kit/settings_schema';
import { buildRunMd, buildStateJson } from './run-log';
import type { VaultPort } from './ports';
import type { PlannedAction, RunState } from './types';

/** Die Schwärzung des Lauf-Zustands warf (fail-closed); es wurde nichts geschrieben. */
export class RedactionFailed extends Error {
	constructor(reason: string) { super(t('run.notRedactable', reason)); }
}

export interface RunFilesDeps { vault: VaultPort; crewRoot: string; redactKeys: readonly (string | undefined)[] }

async function writeFile(vault: VaultPort, path: string, content: string): Promise<void> {
	if (await vault.exists(path)) await vault.modify(path, content);
	else await vault.create(path, content);
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Wo die Aktion schreibt: Pfade, Überschrift, Feldnamen. */
function placesOf({ action, resolved }: PlannedAction): unknown[] {
	return [
		action.path, resolved?.path, resolved?.to, action.type === 'note.move' ? action.to : null, action.type === 'note.append' ? action.heading : null,
		...(action.type === 'frontmatter.patch' ? [Object.keys(action.set), action.remove, Object.keys(action.add ?? {})] : []),
	];
}

/** Was die Aktion in die Notiz schreibt. Ein Feld zählt mit dem Wert nach dem Rück-Mapping: Die Kurzform des Modells steht nie in der Notiz. */
const textOf = ({ action, resolved }: PlannedAction): unknown =>
	action.type === 'note.move' ? null : action.type === 'frontmatter.patch' ? [resolved?.set ?? action.set, resolved?.add ?? action.add ?? null] : action.content;

/** Warum eine Aktion, die `raw` war und als `kept` im Lauf-Ordner stünde, nicht warten darf; null: sie darf. Eine unkenntliche Stelle träfe keine oder eine andere Notiz, ein unkenntlicher
 *  Text stünde anstelle eines vorhandenen Werts. Nur neuer Text (neue Notiz, Anhängen) darf unkenntlich warten: Das Original steht weiter in der gelesenen Notiz. */
export function maskedReason(raw: PlannedAction, kept: PlannedAction): string | null {
	if (!same(placesOf(raw), placesOf(kept))) return t('why.placeMasked', kept.action.path);
	const replaces = raw.action.type === 'frontmatter.patch' || raw.action.type === 'section.replace';
	return replaces && !same(textOf(raw), textOf(kept)) ? t('why.valueMasked', kept.action.path) : null;
}

/** „Anwenden“ schreibt den geschwärzten Text aus `state.json`: jede geplante Aktion, deren Text die Schwärzung ändert, bekommt `masked`. Ein weiteres Schwärzen ändert
 *  nichts mehr, das Feld steht dann schon im Zustand und bleibt. Was so nicht warten darf, ist schon beim Planen abgelehnt; hier fällt es noch, wenn ein Schlüssel erst
 *  eingetragen wurde, während der Lauf wartete. */
function markMasked(before: RunState, after: RunState): void {
	after.tasks.forEach((rec, r) => {
		rec.outcomes.forEach((o, i) => {
			const raw = before.tasks[r]?.outcomes[i];
			if (o.result !== 'planned' || raw === undefined) return;
			const reason = maskedReason(raw, o);
			if (reason !== null) Object.assign(o, { result: 'rejected', reason });
			else if (!same(textOf(raw), textOf(o))) o.masked = true;
		});
	});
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
		// Auch was wie ein Schlüssel aussieht, muss heraus: Der Chat-Client verbirgt es nur vor dem Modell und setzt es in die Antwort zurück.
		redacted = redactForStorage(state, deps.redactKeys);
	} catch (e) {
		throw new RedactionFailed(errorMessage(e));
	}
	markMasked(state, redacted);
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
