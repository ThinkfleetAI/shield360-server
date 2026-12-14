import { POLICIES_PATH, POLICY_TABS } from "@/lib/platform/collector/policy-links";
import { COLLECTION_LINKS } from "@/lib/platform/collector/collection-links";
import type { SuggestionChange, SuggestionOption } from "./types";

// A policy suggestion's "Apply": where the change is made, and the change
// laid over what that screen holds now. Nothing here saves anything — the
// screen opens with the change filled in, the person reviews it, and saving
// goes through that screen's own route, which checks its own permission and
// records the change in the audit log. No server imports: the screens use it.

/** The query parameters a screen reads to fill a suggestion in. */
export const SUGGESTION_PARAM = "suggestion";
export const OPTION_PARAM = "option";

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const OPTION = /^[a-z_]{1,32}$/;

/** The finding and option ids from a screen's query string, or null when either is missing or malformed. */
export function suggestionRef(params: { get: (name: string) => string | null } | null | undefined): { findingId: string; optionId: string } | null {
	const findingId = params?.get(SUGGESTION_PARAM) ?? "";
	const optionId = params?.get(OPTION_PARAM) ?? "";
	return ID.test(findingId) && OPTION.test(optionId) ? { findingId, optionId } : null;
}

/** The Policies tab an enforcement change belongs on. */
export function enforcementTab(set: Record<string, unknown>): string {
	const keys = Object.keys(set);
	if (keys.some((k) => k === "approvedModelsMode" || k.startsWith("aiTools."))) return POLICY_TABS.aiTools;
	if (keys.length && keys.every((k) => k.startsWith("sensitive.coding_agents."))) return POLICY_TABS.codingAgents;
	return POLICY_TABS.sensitiveData;
}

/** Where an option is applied, with the finding and option for the screen to fill it in. */
export function applyHref(findingId: string, option: Pick<SuggestionOption, "id" | "change">): string {
	const ref = `${SUGGESTION_PARAM}=${encodeURIComponent(findingId)}&${OPTION_PARAM}=${encodeURIComponent(option.id)}`;
	const change = option.change;
	if (change.target === "enforcement") return `${POLICIES_PATH}?tab=${enforcementTab(change.set)}&${ref}`;
	if (change.target === "approved_models") return `${COLLECTION_LINKS.approvedModels}&${ref}`;
	return `/rule-engine/detections/${encodeURIComponent(change.ruleId)}?${ref}`;
}

/** The environment's overrides with the change laid over them. */
export function applyToOverrides<T extends Record<string, unknown>>(overrides: T, change: Extract<SuggestionChange, { target: "enforcement" }>): T {
	return { ...overrides, ...change.set };
}

export type ApprovedListDraft = { enabled: boolean; providers: string[]; models: string[] };

/** The approved list with entries added and removed. */
export function applyToApprovedList(list: ApprovedListDraft, change: Extract<SuggestionChange, { target: "approved_models" }>): ApprovedListDraft {
	const lower = (values: string[]) => values.map((v) => v.toLowerCase());
	const dropProviders = new Set(lower(change.removeProviders));
	const dropModels = new Set(lower(change.removeModels));
	const providers = Array.from(new Set([...list.providers.filter((p) => !dropProviders.has(p.toLowerCase())), ...change.addProviders]));
	const models = Array.from(new Set([...list.models.filter((p) => !dropModels.has(p.toLowerCase())), ...change.addModels]));
	return { enabled: list.enabled, providers, models };
}

/** The part of a detection rule a suggestion may change. */
export type DetectionDraftPart = {
	definition: { kind: string; value?: number; threshold?: number } & Record<string, unknown>;
	cooldownMinutes: number;
};

/** A detection rule's draft with the threshold (a threshold rule's value, a baseline's score) and the cooldown changed. */
export function applyToDetectionDraft<T extends DetectionDraftPart>(draft: T, change: Extract<SuggestionChange, { target: "detection_rule" }>): T {
	const definition = { ...draft.definition };
	if (change.threshold !== undefined) {
		if (definition.kind === "threshold") definition.value = change.threshold;
		else if (definition.kind === "baseline") definition.threshold = change.threshold;
	}
	return { ...draft, definition, ...(change.cooldownMinutes !== undefined ? { cooldownMinutes: change.cooldownMinutes } : {}) };
}
