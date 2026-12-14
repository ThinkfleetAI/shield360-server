import type { Pseudonymiser } from "../privacy";
import type { AnalystSettingsValues, CheckKind, ClassificationEvidence, CostEstimate, DriftEvidence, FindingConfidence, FindingSeverity, PolicySuggestion, StoryEvidence } from "../types";
export { money, moneyRange } from "../types";

// The analyst's own checks: the plausibility auditor (kind "auditor"), the
// cost waste finder (kind "cost"), policy tuning (kind "policy") and the
// unknown-AI classification (kind "classification"). Each is an entry in a registry — an id, a
// default severity, the window it reads, where its evidence is, what to do
// about it — with two halves kept apart so each can be tested on its own:
//
//   load       reads what the check needs for one database config. Every
//              ClickHouse query carries the tenant predicate and bounds its
//              window and rows; values a person chose are escaped.
//   evaluate   a pure function from that data to hits: one per thing that
//              cannot be right (auditor) or money that could be saved (cost).
//
// A hit names people and machines only through the pseudonymiser it is
// rendered with, so the stored text holds aliases unless the organisation
// turned pseudonymisation off; the names are put back for a viewer allowed to
// see people, as for every finding.

export type CheckContext = {
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	now: Date;
	/**
	 * Reads shared by several checks in one scan (the priced usage, time on
	 * AI websites) are read once: the first check to ask loads it, the rest
	 * get the same promise. A failed read fails every check that needs it.
	 */
	memo: <T>(key: string, load: () => Promise<T>) => Promise<T>;
	/** The organisation's analyst settings, for the checks that take theirs (the story pass). Defaults when absent. */
	settings?: Partial<AnalystSettingsValues>;
	/** SHIELD: AI analyst on demand — false: no check may call the model in this scan. */
	allowModel?: boolean;
};

/** A scan's memo: one promise per key. */
export function createMemo(): CheckContext["memo"] {
	const cache = new Map<string, Promise<unknown>>();
	return <T>(key: string, load: () => Promise<T>) => {
		if (!cache.has(key)) cache.set(key, load());
		return cache.get(key) as Promise<T>;
	};
}

export type CheckWindow = { start: Date; end: Date };

export type RenderedText = {
	title: string;
	summary: string;
	/** Structured evidence a story or drift finding carries for its view; people in it through the same pseudonymiser. */
	evidence?: { story?: StoryEvidence; drift?: DriftEvidence };
};

export type CheckHit = {
	/**
	 * What the hit is about, stably: the same person, machine, model or
	 * subscription gives the same key on every scan, so a finding is refreshed
	 * rather than repeated. Hashed before it is stored; it may hold names.
	 */
	subjectKey: string;
	severity?: FindingSeverity;
	confidence: FindingConfidence;
	/** The title and markdown summary, people and machines through `p`. */
	render: (p: Pseudonymiser) => RenderedText;
	counts: { label: string; value: number }[];
	/** Pages beyond the check's own, relative ("/costs?tab=models"). */
	links?: { label: string; href: string }[];
	/** Cost findings: the monthly saving as a range. */
	estimate?: CostEstimate;
	/** What this hit's verdict or estimate rests on, beyond the check's own. */
	assumptions?: string[];
	/** Policy tuning: the change it proposes, never applied by the analyst. */
	suggestion?: PolicySuggestion;
	/** Unknown-AI classification: the verdict and what it rests on. */
	classification?: ClassificationEvidence;
	/**
	 * The evidence in the terms that matter: when it changes, a dismissed
	 * finding is raised again. Counts that drift a little must not change it.
	 */
	fingerprint: string;
};

export type CheckDefinition<T = unknown> = {
	id: string;
	kind: CheckKind;
	severity: FindingSeverity;
	/** Days read back from now. */
	windowDays: number;
	/** The pages the evidence is on. */
	links: () => { label: string; href: string }[];
	load: (ctx: CheckContext, window: CheckWindow) => Promise<T>;
	evaluate: (data: T, ctx: CheckContext, window: CheckWindow) => CheckHit[];
	/** The window, when it is not simply `windowDays` back from now (the story pass's hours, drift's whole weeks). */
	windowOf?: (ctx: CheckContext) => CheckWindow;
	/**
	 * False for findings that record something that happened (a story, a
	 * week's drift): a later scan that no longer sees it does not resolve it.
	 */
	autoResolve?: boolean;
	/** Days between scheduled runs, when it is not every scan (drift: weekly). "Run checks now" ignores it. */
	cadenceDays?: number;
};

/** Hits kept per check per scan, the most important first: a broken feed cannot flood the inbox. */
export const MAX_HITS_PER_CHECK = 25;

export const DAY_MS = 86_400_000;

export const windowFor = (check: Pick<CheckDefinition, "windowDays">, now: Date): CheckWindow => ({
	start: new Date(now.getTime() - check.windowDays * DAY_MS),
	end: now,
});

export const hours = (seconds: number) => Math.round((seconds / 3600) * 10) / 10;

/** A bucket for a money figure, so a fingerprint moves when the figure roughly doubles, not when it drifts. */
export const moneyBucket = (value: number) => (value <= 0 ? 0 : Math.round(Math.log2(Math.max(1, value))));
