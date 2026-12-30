// vendored from obsidian-kit@0.172.0, src/apps/vault-crews/core/write-session.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Die Schreibsitzung eines Laufs: Sichern vor jedem Schreiben, Mitführen des Stands, den der Lauf hinterlässt, Nachführen des
 *  Schreibregisters und Abschluss des Snapshots. Geteilt von Lauf und Anwenden. Pure. */
import { isLinkRetarget } from '../../../kit/link-retarget';
import { plainNoteText, sameNoteText } from '../../../kit/note-edit';
import { frontmatterEnd } from '../../../kit/critic-review';
import { fnv1a } from './collectors';
import type { ExecutorContext } from './action-executor';
import type { SnapshotStore, VaultPort } from './ports';
import type { FileChange } from './types';

export type WriteHooks = Required<Pick<ExecutorContext, 'preWrite' | 'postWrite' | 'preMove' | 'postMove' | 'sawBase' | 'ownHashes'>>;

/** Der Text unter dem Frontmatter, Zeilenenden als `\n`: Schreibt der Zug über den offenen Editor, wird aus `\r\n` in der Datei `\n`. */
const bodyOf = (text: string): string => { const plain = plainNoteText(text); return plain.slice(frontmatterEnd(plain)); };
/** Ohne die Ordneranteile der Verweisziele: eine verschobene Notiz schreibt ihre eigenen relativen Verweise um, der Name bleibt. */
const bareTargets = (text: string): string => text.replace(/(\[\[|\]\(<?)[^[\]()<>|#\n]*\//g, '$1');

export class WriteSession {
	/** Pfad → fnv1a des Stands, den dieser Lauf zuletzt selbst geschrieben hat (Stale-Schutz späterer Schritte). */
	private readonly ownHashes = new Map<string, string>();
	/** Je geschriebenem Pfad der Text, den der Lauf selbst hinterlassen hat. Er wird beim Schreiben festgehalten, nicht am Laufende von der Platte gelesen: sonst zählte, was Nutzer oder Sync
	 *  während des Laufs ändern, als Ergebnis des Laufs, und das Rückgängig überschriebe es mit Haken. */
	private readonly runTexts = new Map<string, string>();
	/** Pfade, in die während des Laufs jemand anderes geschrieben hat. Ihr Stand in `runTexts` bleibt der davor, auch wenn der Lauf sie danach noch einmal schreibt (beim Rückgängig: geändert). */
	private readonly foreign = new Set<string>();
	/** Stand unmittelbar vor dem Sichern; `null`: die Datei fehlte. */
	private readonly bases = new Map<string, string | null>();
	/** Je Pfad der Stand vor dem ERSTEN Schreiben des Laufs (`null`: die Datei fehlte), für den Vergleich in der Ergebnis-Karte. */
	private readonly firstBases = new Map<string, string | null>();
	/** Neuer Pfad einer verschobenen Notiz → der Pfad, unter dem sie am Anfang lag. */
	private readonly movedFrom = new Map<string, string>();
	/** Der Lauf-Stand ist abgeschlossen; ein zweiter Ausgang (Absturz, dann Schwärzungsfehler) schließt ihn nicht noch einmal. */
	private sealed = false;
	readonly hooks: WriteHooks;

	constructor(
		private readonly run: { runId(): string; teamId: string; createdAt(): number },
		private readonly deps: { vault: VaultPort; snapshot: SnapshotStore; now(): number },
	) {
		this.hooks = {
			ownHashes: this.ownHashes,
			// Copy-on-Write: Pre-Image sichern, BEVOR der Executor schreibt (first-write-wins
			// macht der Store). Ein Throw hier → Aktion failed, nie Write ohne Sicherheitsnetz.
			preWrite: async (path) => {
				await this.noticeForeign(path);
				await this.keepBase(path);
				await this.deps.snapshot.capture(this.run.runId(), this.run.teamId, this.run.createdAt(), path);
			},
			postWrite: async (path, text) => {
				// Obsidian bildet den Text selbst (`frontmatter.patch`): zwischen `sawBase` und seinem Lesen wie zwischen Schreiben und Nachlesen kann jemand
				// dazwischenkommen. Ändern darf der Zug nur das Frontmatter.
				if (text === null) await this.noticeBeyond(path, path, (base, now) => bodyOf(base) === bodyOf(now));
				await this.keepRunText(path, text);
			},
			// Verschiebung: den Zug write-ahead erfassen, BEVOR rename läuft (Throw → Aktion failed, Notiz bleibt). Ein früher gesicherter
			// Vorab-Inhalt der Quelle wandert mit auf den neuen Pfad; der Abschluss trägt den Hash am neuen Pfad aus dem Schreibregister nach.
			preMove: async (from, to) => {
				await this.noticeForeign(from);
				// Obsidian zieht beim Zug Verweise in anderen Notizen nach: vorher bei allen geschriebenen prüfen, damit `postMove` nur den eigenen Zug als Laufstand übernimmt.
				for (const path of this.runTexts.keys()) await this.noticeForeign(path);
				await this.keepBase(from);
				await this.deps.snapshot.captureMove(this.run.runId(), this.run.teamId, this.run.createdAt(), from, to);
			},
			postMove: (from, to) => this.keepAfterMove(from, to),
			// Zwischen Sichern und Schreiben fremd geändert: dieser Pfad zählt nicht als Laufstand, das Rückgängig meldet ihn als geändert.
			sawBase: (path, current) => {
				const base = this.bases.get(path);
				if (base === undefined) return;
				// Der offene Editor führt andere Zeilenenden als die Datei; das allein ist keine fremde Änderung.
				if (base === null || !sameNoteText(current, base)) this.foreign.add(path);
			},
		};
	}

	/** Führt `writes` und `moves` im Register nach (eine verschobene Notiz steht danach unter dem neuen Pfad). */
	register(register: string[], writes: readonly string[], moves: readonly { from: string; to: string }[]): void {
		for (const w of writes) if (!register.includes(w)) register.push(w);
		// Eine verschobene Notiz ist ein Schreibvorgang, nicht zwei; der alte Pfad existiert nicht mehr.
		for (const m of moves) {
			const at = register.indexOf(m.from);
			if (at !== -1) register[at] = m.to;
			if (!register.includes(m.to)) register.push(m.to);
		}
	}

	/** Die Pfade des Registers, die so dastehen wie vor dem Lauf. */
	unchanged(register: readonly string[]): string[] {
		return this.changes(register).filter((c) => c.kind === 'unchanged').map((c) => c.path);
	}

	/** Was der Lauf je Datei des Registers getan hat. Ohne bekannten Stand davor oder danach gilt „geändert“, auch wenn jemand anderes dazwischen in die Datei geschrieben hat
	 *  (`runTexts` bleibt dann beim Stand davor und sagte sonst „unverändert“ über eine Datei, in die der Lauf geschrieben hat). */
	changes(register: readonly string[]): FileChange[] {
		return [...new Set(register)].map((path) => {
			const from = this.movedFrom.get(path);
			const before = this.firstBases.get(path);
			const after = this.foreign.has(path) ? null : this.runTexts.get(path) ?? null;
			const moved = from !== undefined && from !== path;
			const kind = before === null ? 'new' : moved ? 'moved' : typeof before === 'string' && after !== null && sameNoteText(before, after) ? 'unchanged' : 'changed';
			return { path, kind, before: before ?? null, after };
		});
	}

	/** Schließt den Snapshot einmal ab; ohne geschriebene Pfade geschieht nichts. Ein Pfad ohne festgehaltenen Stand bleibt ungenannt (gilt als
	 *  unverändert gegenüber dem Vorabstand, eine Abweichung also als Änderung). */
	async seal(written: readonly string[], keepLast: number): Promise<void> {
		const unique = [...new Set(written)];
		if (unique.length === 0 || this.sealed) return;
		const left = new Map<string, string | null>();
		for (const p of unique) {
			const text = this.runTexts.get(p);
			if (text !== undefined) left.set(p, text);
		}
		await this.deps.snapshot.finalize(this.run.runId(), left, keepLast, this.deps.now());
		this.sealed = true;
	}

	/** Der Stand unmittelbar VOR dem Sichern (vor `capture` gelesen: eine Änderung zwischen Lesen und Sichern meldet sich eher zu oft als gar nicht). Eine fehlende Datei ist ein Stand: legt sie jemand vor dem Schreiben an, ist sie fremd. Eine vorhandene, unlesbare bleibt ohne Stand. */
	private async keepBase(path: string): Promise<void> {
		this.bases.delete(path);
		try {
			this.bases.set(path, await this.deps.vault.read(path));
		} catch {
			if (!(await this.deps.vault.exists(path))) this.bases.set(path, null);
		}
		const base = this.bases.get(path);
		if (base !== undefined && !this.firstBases.has(path)) this.firstBases.set(path, base);
	}

	/** Liegt unter `path` nicht mehr, was der Lauf dort hinterlassen hat (oder ist es nicht lesbar), war jemand anderes dran. */
	private async noticeForeign(path: string): Promise<void> {
		// Ohne eigenen Stand zählt der Stand beim letzten Sichern: eine Aktion, die danach scheiterte, hat ihn stehen lassen.
		const own = this.runTexts.has(path) ? this.runTexts.get(path) : this.bases.get(path);
		if (own === undefined || this.foreign.has(path)) return;
		let now: string | null = null;
		try { now = await this.deps.vault.read(path); } catch { /* weg oder nicht lesbar */ }
		if (now !== own) this.foreign.add(path);
	}

	/** Meldet `path` als fremd geändert, wenn der Stand dort mehr vom Stand vor dem Schreiben (unter `basePath`) abweicht, als `same` erlaubt. */
	private async noticeBeyond(basePath: string, path: string, same: (base: string, now: string) => boolean): Promise<void> {
		const base = this.bases.get(basePath);
		if (typeof base !== 'string') return;
		let now: string | null = null;
		try { now = await this.deps.vault.read(path); } catch { /* weg oder nicht lesbar */ }
		if (now === null || !same(base, now)) this.foreign.add(path);
	}

	/** Hält fest, was der Lauf eben geschrieben hat. `ownHashes` ist der eigene Schreibstand: ein späterer Schritt darf auf die Notiz schreiben, ohne daran als stale zu scheitern. */
	private async keepRunText(path: string, written: string | null): Promise<void> {
		let text = written;
		if (text === null) try { text = await this.deps.vault.read(path); } catch { /* seither entfernt */ }
		if (text === null) {
			// Unbekannt: nichts behaupten. Beim Rückgängig gilt dann der Vorabstand, jede Abweichung davon als Änderung.
			this.ownHashes.delete(path);
			if (!this.foreign.has(path)) this.runTexts.delete(path);
			this.foreign.add(path);
			return;
		}
		this.bases.delete(path);
		this.ownHashes.set(path, fnv1a(text));
		if (!this.foreign.has(path)) this.runTexts.set(path, text);
	}

	private async keepAfterMove(from: string, to: string): Promise<void> {
		this.movedFrom.set(to, this.movedFrom.get(from) ?? from);
		this.movedFrom.delete(from);
		// Der Stand vom Anfang wandert mit: eine neue Notiz unter dem alten Pfad hat ihren eigenen.
		const first = this.firstBases.get(from);
		this.firstBases.delete(from);
		if (first !== undefined) this.firstBases.set(to, first);
		// Dieselbe Lücke wie beim Patch: am Ziel dürfen gegenüber dem Stand vor dem Zug nur Verweisziele abweichen.
		await this.noticeBeyond(from, to, (base, now) => bareTargets(base) === bareTargets(now) || isLinkRetarget(base, now, from, to));
		if (this.foreign.delete(to)) this.foreign.add(from);
		const own = this.runTexts.get(from);
		const wasForeign = this.foreign.delete(from);
		this.runTexts.delete(from);
		this.ownHashes.delete(from);
		this.bases.delete(from);
		if (wasForeign) {
			this.foreign.add(to);
			if (own !== undefined) this.runTexts.set(to, own);
		} else {
			this.foreign.delete(to);
			await this.keepRunText(to, null);
		}
		// Verweise, die der Zug in schon geschriebenen Notizen nachgezogen hat, gehören zum Stand des Laufs. Nur eine Abweichung, die ausschließlich Verweise auf die verschobene
		// betrifft, hat der Zug gemacht; jede andere ist fremd (beim Rückgängig: geändert ohne Haken).
		for (const [path, before] of [...this.runTexts]) {
			if (path === to || this.foreign.has(path)) continue;
			let now: string | null = null;
			try { now = await this.deps.vault.read(path); } catch { /* weg oder nicht lesbar */ }
			if (now !== null && isLinkRetarget(before, now, from, to)) await this.keepRunText(path, now);
			else if (now !== before) this.foreign.add(path);
		}
	}
}
