// vendored from obsidian-kit@0.178.1, src/apps/vault-crews/core/crew-request.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Die Request-Bau-Funktion DES PLUGINS: nur sie kennt den festen Modus (`structured`) und die
 *  drei Ebenen, die hier zusammenkommen. Goldene Requests laufen dagegen, nicht gegen
 *  `resolveRequestParams` direkt — sonst prüfte der Test das Kit statt das Plugin.
 *
 *  Reihenfolge der Quellen, von oben nach unten wirksam:
 *    1. Persona-Frontmatter (`temperature`, `seed`, `max_tokens`, `thinking`) — die Persona ist der
 *       bewusste Eingriff für genau diesen Agenten;
 *    2. Plugin-Überschreibung je Modus × Modellfamilie (Abschnitt „Anfrage");
 *    3. Profil-Tabelle des Kits (Modus `structured`: Temperatur 0.1, Denken aus).
 *  Verträge sind Prosa + `validate()` (kein `json_schema`), deshalb ist `structured` der Modus:
 *  Ablauf steht vorher fest, das Modell füllt nur schema-validierte Verträge. */
import {
	resolveRequestParams, resolveThinkingLevel, thinkingFor,
	type BackendId, type FamilyId, type FieldId, type ModelProfile, type RequestSettings, type ThinkingContext, type ThinkingLevel,
} from '../../../kit/sampling-profiles';
import { adoptUnknownOverrides } from '../../../kit/unknown-overrides';
import type { AgentDef } from './types';

export const MODE = 'structured';

/** `thinking: on` heißt in der Persona „der Agent soll denken", nicht „wie der Modus es will":
 *  fest `medium`. `onLevelFor` liefe für `structured` auf `low` (Modusstufe ist `off`) und wäre
 *  damit eine andere Zusage als die, die der Nutzer in die Persona geschrieben hat. */
const PERSONA_ON_LEVEL: ThinkingLevel = 'medium';

export function thinkingLevelFor(agent: Pick<AgentDef, 'thinking'>, settings: RequestSettings, context: ThinkingContext = {}): ThinkingLevel {
	if (agent.thinking === 'on') return PERSONA_ON_LEVEL;
	if (agent.thinking === 'off') return 'off';
	return thinkingFor(settings, MODE, context); // auto: Wahl für dieses Modell, sonst sein Profil, sonst die Wahl des Plugins, sonst die Modusvorgabe (off)
}

/** `model` ist das Modell, das auf den Draht geht (`sentModel`). Es zählt nur bei Claude: dort hängt die Liste der Stufen am Modell
 *  (Opus 4.6: low, medium, high, max; ein gespeichertes `off` heißt „keine eigene Wahl“ und wird zum Standard des Modells), und der Abschnitt
 *  „Request“ rechnet mit demselben Modell. Bei den lokalen Familien sendet der Draht mit code-kit 0.66.0 mit und ohne Modell dasselbe
 *  (gemessen 2026-11-12, 144 Fälle Familie × Backend × Stufe, einzige Abweichung Claude/Anthropic/off); sie bleiben auf dem alten Weg,
 *  weil `thinkingLevel` im Ergebnis die gewünschte Stufe bleiben muss: der Hinweis „Modell dachte trotz thinking: off“ (`alwaysOnThinker`)
 *  hängt an `off` und würde bei gpt-oss und Gemma stumm, wenn hier die geklemmte Stufe stünde. Bis code-kit 0.64.0 hob das Modell bei gpt-oss
 *  `off` von `minimal` auf `low` (goldener Request). */
export function buildCrewParams(input: {
	family: FamilyId | null;
	backend: BackendId;
	agent: Pick<AgentDef, 'temperature' | 'maxTokens' | 'maxTokensSet' | 'thinking' | 'seed'>;
	settings: RequestSettings;
	model?: string;
	/** Das Profil des Modells beim Manager: unter Persona und Plugin-Überschreibung, über Familie und Aufgabe. */
	profile?: ModelProfile;
}): { params: Record<string, number | string>; thinkingLevel: ThinkingLevel; requestedSeed?: number } {
	const wanted = thinkingLevelFor(input.agent, input.settings, { ...(input.model ? { model: input.model } : {}), ...(input.profile ? { profile: input.profile } : {}) });
	// Eine eigene Antwortlänge der Persona schlägt die des Profils; die Vorgabe des Plugins (2048) nicht.
	let profile = input.profile;
	if (profile && input.agent.maxTokensSet) {
		const { maxTokens: _own, ...rest } = profile;
		profile = rest;
	}
	const modelPart = input.family === 'claude' && input.model !== undefined && input.model !== '' ? { model: input.model } : {};
	const thinkingLevel = 'model' in modelPart ? resolveThinkingLevel(wanted, input.family, input.backend, modelPart.model) : wanted;
	// Ein Wert unter `unknown` (aus der Zeit, als die Familie noch niemand nannte) gilt für die jetzt bekannte Familie, wenn dort nichts steht.
	// Gespeichert wird der Umzug in der Obsidian-Schicht; hier zählt er schon für diesen Aufruf, denn der Lauf hält noch die alten Einstellungen.
	const adopted = input.family === null ? null : adoptUnknownOverrides(input.settings, input.family);
	const fromPlugin = (adopted ?? input.settings).overrides[MODE]?.[input.family ?? 'unknown'] ?? {};
	const overrides: Partial<Record<FieldId, number | string>> = {
		...fromPlugin,
		...(input.agent.temperature !== undefined ? { temperature: input.agent.temperature } : {}),
		...(input.agent.seed !== undefined ? { seed: input.agent.seed } : {}),
	};
	const { params } = resolveRequestParams({
		family: input.family, mode: MODE, backend: input.backend, thinking: thinkingLevel,
		maxTokens: input.agent.maxTokens, overrides, ...modelPart, ...(profile ? { profile } : {}),
	});
	// Der angeforderte Seed (Persona vor Überschreibung), auch wo das Kit ihn nicht auf den Draht legt: das Lauf-Protokoll vermerkt ihn dann als „nicht gesendet“.
	const requestedSeed = typeof overrides.seed === 'number' ? overrides.seed : undefined;
	return { params, thinkingLevel, ...(requestedSeed !== undefined ? { requestedSeed } : {}) };
}
