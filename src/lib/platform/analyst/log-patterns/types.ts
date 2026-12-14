// SHIELD: AI Defense — log patterns in real time: the shapes the log explorer
// and the AI Defense command center read. Client-safe.

export const PATTERN_SEVERITIES = ["info", "warning", "critical"] as const;
export type PatternSeverity = (typeof PATTERN_SEVERITIES)[number];

export const PATTERN_CATEGORIES = ["error", "performance", "security", "auth", "availability", "config", "deprecation", "noise", "other"] as const;
export type PatternCategory = (typeof PATTERN_CATEGORIES)[number];

/** pending: new and waiting for the analyst; labeled; skipped: known before the first scan, or noise; failed: the analyst could not label it. */
export const LABEL_STATUSES = ["pending", "labeled", "skipped", "failed"] as const;
export type LabelStatus = (typeof LABEL_STATUSES)[number];

/** What the analyst said about a new template, once. */
export type PatternLabel = {
	summary: string;
	severity: PatternSeverity;
	securityRelevant: boolean;
	category: PatternCategory;
	nextStep: string;
};

export type LogTemplateView = {
	hash: string;
	/** The template, values masked (<*>, <n>, <uuid>…). Shown one click down, never as the headline. */
	template: string;
	levels: string[];
	services: string[];
	firstSeenAt: string;
	lastSeenAt: string;
	/** Lines in the last scan window. */
	windowCount: number;
	/** Usual lines a minute before this window. */
	usualPerMinute: number;
	isNew: boolean;
	burst: boolean;
	labelStatus: LabelStatus;
	label: PatternLabel | null;
	/** The log explorer, searched for this template's longest fixed text. */
	href: string;
};

/** Why the digest has no labels or no data, with the fix a reader can act on. */
export type DigestNotice = "no_logs_yet" | "warming_up" | "analyst_off" | "labels_on_demand" | "plan_limit" | "budget" | "no_model" | "scan_failed";

export type LogPatternDigest = {
	windowMinutes: number;
	generatedAt: string;
	/** When the miner last read this environment's logs; null before the first scan. */
	scannedAt: string | null;
	newPatterns: number;
	newErrorPatterns: number;
	bursts: number;
	/** New or bursting templates the analyst says look like an attack or abuse. */
	securityRelevant: number;
	/** One sentence: "3 new error types in 10 min, 1 looks like an attack". */
	headline: string;
	/** New and bursting templates, most severe first; repeats collapsed. */
	items: LogTemplateView[];
	notices: DigestNotice[];
	/** Templates still waiting for a label. */
	pendingLabels: number;
};

export const DIGEST_WINDOWS = [10, 60, 1440] as const;
export type DigestWindow = (typeof DIGEST_WINDOWS)[number];
export const digestWindowOf = (raw: unknown): DigestWindow => {
	const n = Number(raw);
	return (DIGEST_WINDOWS as readonly number[]).includes(n) ? (n as DigestWindow) : 10;
};
