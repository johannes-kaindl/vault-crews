// vendored from obsidian-kit@0.145.0, src/apps/vault-crews/core/undo-plan.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Was „Letzten Lauf rückgängig machen“ täte, aus dem Rückhol-Plan des Kit-Laufs (code-kit `run-manifest`) in der Gliederung, die CLI-Vorschau und Verwerfen-Frage zeigen.
 *  Rein: Lesen und Schreiben macht der Aufrufer. Import von obsidian ist verboten (check:pure). */
import type { RunEntry, RunManifest, RunRestoreStep } from '../../../kit/run-manifest';

export interface UndoPlan {
	moves: { from: string; to: string }[];          // Notiz vom neuen zurück an den alten Pfad (läuft vor den Restores)
	restores: string[];                             // Vorab-Stand zurückschreiben
	deletes: string[];                              // vom Lauf angelegt → in Papierkorb
	conflicts: string[];                            // seit dem Lauf geändert oder entfernt, dazu die übersprungenen
	skipped: string[];                              // Rückholen nicht möglich: Eintrag bleibt unberührt
	unrestored: string[];                           // Teilmenge von skipped: Eintrag trägt einen Vorab-Stand, der nicht zurückgeschrieben wird
	unrestoredWhy: Record<string, UnrestoredReason>; // Pfad aus `unrestored` → Grund (für den Dialog „Lauf verwerfen“)
	pending: string[];                              // Einträge, bei denen der Dialog noch etwas zurückholen kann
	unreadable: string[];                           // Einträge, deren Vorab-Stand sich nicht lesen lässt
}

/** Ergebnis der ersten Hälfte von „Letzten Lauf rückgängig machen“ (lesen und planen, nichts schreiben): Dialog und CLI-Vorschau bauen darauf auf.
 *  `busy`: ein Lauf oder ein Rückgängig ist aktiv; `nothing`: kein rückgängig-fähiger Lauf mit Ständen. `id` ist die Kennung des Kit-Laufs. */
export type UndoPreparation =
	| { kind: 'busy' }
	| { kind: 'nothing' }
	| { kind: 'ready'; runId: string; id: string; teamId: string; when: number; files: string[]; plan: UndoPlan };

/** `taken`: die Notiz liegt noch am neuen Pfad, aber der alte ist belegt (nach dem Freiräumen wiederherstellbar). `changed`: sie liegt nicht am neuen Pfad, der alte ist belegt
 *  (etwa von Hand zurückgeschoben und bearbeitet). `blocked`: der Pfad darf nicht beschrieben werden. */
export type UnrestoredReason = 'taken' | 'changed' | 'blocked';

export interface UndoState {
	/** Pfad (`path` und `movedFrom`) → aktueller Text (`null`: keine Datei). */
	current: ReadonlyMap<string, string | null>;
	/** Vorab-Stände, Schlüssel `entry.saved`. */
	saved: ReadonlyMap<string, string>;
}

/**
 * @param steps Der Rückhol-Plan (`restoreRun` mit `dryRun`). Ein Eintrag ohne Schritt ist gesperrt (Pfadregel).
 * Ein Zug, dessen Vorab-Stand schon dem heutigen Inhalt gleicht, zählt nur als Zug: das Zurückschreiben änderte nichts.
 */
export function buildUndoPlan(manifest: RunManifest, steps: readonly RunRestoreStep[], state: UndoState): UndoPlan {
	const plan: UndoPlan = { moves: [], restores: [], deletes: [], conflicts: [], skipped: [], unrestored: [], unrestoredWhy: {}, pending: [], unreadable: [] };
	const byPath = new Map(steps.map((s) => [s.path, s]));
	const stuck = (e: RunEntry, why: UnrestoredReason): void => {
		plan.skipped.push(e.path);
		plan.conflicts.push(e.path);
		if (e.saved === null) return;
		plan.unrestored.push(e.path);
		plan.unrestoredWhy[e.path] = why;
	};
	for (const e of manifest.entries) {
		const step = byPath.get(e.path);
		if (step === undefined) { stuck(e, 'blocked'); continue; }
		if (step.decision === 'done') {
			// Vom Lauf angelegt und seither entfernt: nichts zu holen, aber eine Änderung seit dem Lauf.
			if (!e.existed && e.afterHash !== null) plan.conflicts.push(e.path);
			continue;
		}
		if (step.decision === 'taken' || step.decision === 'missing') {
			stuck(e, step.decision === 'taken' && (state.current.get(e.path) ?? null) !== null ? 'taken' : 'changed');
			continue;
		}
		plan.pending.push(e.path);
		if (e.saved !== null && !state.saved.has(e.saved)) plan.unreadable.push(e.path);
		if (step.decision === 'changed' || (step.decision === 'gone' && e.afterHash !== null)) plan.conflicts.push(e.path);
		const moves = step.actions.some((a) => a.op === 'move');
		for (const a of step.actions) {
			if (a.op === 'move') plan.moves.push({ from: a.from, to: a.to });
			else if (a.op === 'delete') plan.deletes.push(a.path);
			else if (!(moves && state.saved.get(a.saved) === state.current.get(e.path))) plan.restores.push(a.path);
		}
	}
	return plan;
}
