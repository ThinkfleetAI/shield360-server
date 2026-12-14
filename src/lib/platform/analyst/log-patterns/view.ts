import getMessage from "@/constants/messages";
import { MAX_LOG_SEARCH_LENGTH } from "@/lib/platform/logs/filters";
import { LOGS_PATH } from "@/lib/platform/logs/links";
import { PATTERN_CATEGORIES, PATTERN_SEVERITIES, type DigestNotice, type LabelStatus, type LogPatternDigest, type LogTemplateView, type PatternLabel } from "./types";

// SHIELD: AI Defense — log patterns in real time: what a reader sees. Pure and
// client-safe: the digest route and the AI Defense command center build it
// from stored templates.

const PLACEHOLDER = /<\*>|<n>|<uuid>|<email>|<hex>|"…"|\?…/g;

/** The longest run of fixed text in a template, to search the log explorer with. */
export function templateSearchText(template: string): string {
	const parts = template
		.split(PLACEHOLDER)
		.map((p) => p.trim())
		.filter((p) => p.length >= 3);
	return (parts.sort((a, b) => b.length - a.length)[0] || "").slice(0, MAX_LOG_SEARCH_LENGTH);
}

/** The log explorer searched for a template. */
export function logSearchHref(template: string): string {
	const q = templateSearchText(template);
	return q ? `${LOGS_PATH}?${new URLSearchParams({ q }).toString()}` : LOGS_PATH;
}

const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === "string" && (list as readonly string[]).includes(v);
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** A stored label, checked; null when it is not one. */
export function parseLabel(raw: unknown): PatternLabel | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const l = raw as Record<string, unknown>;
	if (!oneOf(PATTERN_SEVERITIES, l.severity) || !oneOf(PATTERN_CATEGORIES, l.category) || typeof l.securityRelevant !== "boolean") return null;
	return {
		summary: typeof l.summary === "string" ? l.summary.slice(0, 240) : "",
		severity: l.severity,
		securityRelevant: l.securityRelevant,
		category: l.category,
		nextStep: typeof l.nextStep === "string" ? l.nextStep.slice(0, 240) : "",
	};
}

export type TemplateRow = {
	hash: string;
	template: string;
	levels: unknown;
	services: unknown;
	firstSeenAt: Date;
	lastSeenAt: Date;
	windowCount: number;
	ratePerMinute: number;
	baseline: boolean;
	burstAt: Date | null;
	labelStatus: string;
	label: unknown;
};

export function toTemplateView(row: TemplateRow, since: Date): LogTemplateView {
	const label = row.labelStatus === "labeled" ? parseLabel(row.label) : null;
	return {
		hash: row.hash,
		template: row.template,
		levels: strings(row.levels),
		services: strings(row.services),
		firstSeenAt: row.firstSeenAt.toISOString(),
		lastSeenAt: row.lastSeenAt.toISOString(),
		windowCount: row.windowCount,
		usualPerMinute: Math.round(row.ratePerMinute * 100) / 100,
		isNew: !row.baseline && row.firstSeenAt >= since,
		burst: !!row.burstAt && row.burstAt >= since,
		labelStatus: (["pending", "labeled", "skipped", "failed"].includes(row.labelStatus) ? row.labelStatus : "pending") as LabelStatus,
		label,
		href: logSearchHref(row.template),
	};
}

const SEVERITY_RANK = { critical: 0, warning: 1, info: 2 } as const;
const isError = (v: LogTemplateView) => v.levels.includes("error") || v.levels.includes("fatal");

/** How bad an item is: the analyst's label when there is one, else error templates are warnings. */
export const itemSeverity = (v: LogTemplateView) => v.label?.severity ?? (isError(v) ? "warning" : "info");

/** Most severe first, then security-relevant, then bursts, then volume; noise labels last. */
export function orderItems(items: LogTemplateView[]): LogTemplateView[] {
	return [...items].sort(
		(a, b) =>
			Number(a.label?.category === "noise") - Number(b.label?.category === "noise") ||
			SEVERITY_RANK[itemSeverity(a)] - SEVERITY_RANK[itemSeverity(b)] ||
			Number(!!b.label?.securityRelevant) - Number(!!a.label?.securityRelevant) ||
			Number(b.burst) - Number(a.burst) ||
			b.windowCount - a.windowCount
	);
}

/** The plain sentence a reader sees first. Never a raw template. */
export function itemSentence(v: LogTemplateView): string {
	const m = getMessage();
	const app = v.services[0] ?? "";
	if (v.label?.summary) return v.label.summary;
	if (v.burst) return m.ANALYST_LOG_ITEM_BURST(app, v.windowCount, v.usualPerMinute);
	return isError(v) ? m.ANALYST_LOG_ITEM_NEW_ERROR(app) : m.ANALYST_LOG_ITEM_NEW(app);
}

export function buildDigest(input: {
	rows: TemplateRow[];
	windowMinutes: number;
	now: Date;
	scannedAt: Date | null;
	warmed: boolean;
	pendingLabels: number;
	notices: DigestNotice[];
	maxItems?: number;
}): LogPatternDigest {
	const since = new Date(input.now.getTime() - input.windowMinutes * 60_000);
	const views = input.rows.map((r) => toTemplateView(r, since)).filter((v) => v.isNew || v.burst);
	const ordered = orderItems(views);
	const newPatterns = views.filter((v) => v.isNew).length;
	const newErrorPatterns = views.filter((v) => v.isNew && isError(v)).length;
	const bursts = views.filter((v) => v.burst).length;
	const securityRelevant = views.filter((v) => v.label?.securityRelevant).length;
	const notices = [...input.notices];
	if (!input.scannedAt) notices.unshift("no_logs_yet");
	else if (!input.warmed) notices.unshift("warming_up");
	const m = getMessage();
	return {
		windowMinutes: input.windowMinutes,
		generatedAt: input.now.toISOString(),
		scannedAt: input.scannedAt?.toISOString() ?? null,
		newPatterns,
		newErrorPatterns,
		bursts,
		securityRelevant,
		headline: m.ANALYST_LOG_HEADLINE(newPatterns, newErrorPatterns, bursts, securityRelevant, input.windowMinutes),
		items: ordered.slice(0, input.maxItems ?? 25),
		notices: Array.from(new Set(notices)),
		pendingLabels: input.pendingLabels,
	};
}
