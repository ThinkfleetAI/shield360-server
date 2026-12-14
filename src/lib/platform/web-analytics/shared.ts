// SHIELD: web analytics — types and constants the console shares with the
// server. Safe in the browser.
//
// Built on the Web SDK's browser.page_view summary (engaged time, scroll
// depth, sections) and the page load's acquisition attributes, with one
// identity per visitor linked from whatever identifiers a page view carried:
// always the consent-free ones (session, client address), and the visitor id
// and browser fingerprint only when the browser sent them with analytics
// consent.

import type { WaFilter } from "./filters";

export const WEB_ANALYTICS_PATH = "/telemetry/web-analytics";

export const WA_RANGES = ["24h", "7d", "30d", "90d"] as const;
export type WaRange = (typeof WA_RANGES)[number];
export const WA_DEFAULT_RANGE: WaRange = "7d";
export const isWaRange = (value: unknown): value is WaRange => typeof value === "string" && (WA_RANGES as readonly string[]).includes(value);
export const WA_RANGE_MS: Record<WaRange, number> = { "24h": 86_400_000, "7d": 7 * 86_400_000, "30d": 30 * 86_400_000, "90d": 90 * 86_400_000 };

/** No read reaches further back than this, whatever it is asked. */
export const WA_MAX_WINDOW_MS = 90 * 86_400_000;
/** "Live" visitors: a page view started in the last five minutes. */
export const WA_LIVE_WINDOW_MS = 5 * 60_000;
/** A bounce: a session of one page view with under this much engaged time. */
export const WA_BOUNCE_ENGAGED_MS = 10_000;
/** Rows are kept a little longer than the longest range. */
export const WA_TTL_DAYS = 95;

export const WA_LIMITS = {
	pages: 100,
	referrers: 50,
	campaigns: 50,
	audience: 30,
	visitors: 100,
	sessionsPerPage: 50,
	sections: 50,
	timeline: 300,
	links: 200,
	edge: 200,
	rasp: 100,
	days: 90,
} as const;

/** Identifier kinds in the identity graph. edge_fp and edge_sid arrive with Edge. */
export const IDENTIFIER_KINDS = ["visitor_id", "browser_fp", "session", "ip", "edge_fp", "edge_sid"] as const;
export type IdentifierKind = (typeof IDENTIFIER_KINDS)[number];
export const isIdentifierKind = (value: unknown): value is IdentifierKind => typeof value === "string" && (IDENTIFIER_KINDS as readonly string[]).includes(value);

export type Confidence = "certain" | "high" | "low";
export const CONFIDENCE_RANK: Record<Confidence, number> = { certain: 3, high: 2, low: 1 };

/** What a visitors-list row or a timeline is about. */
export const SUBJECT_KINDS = ["visitor", "session", "fingerprint", "ip"] as const;
export type SubjectKind = (typeof SUBJECT_KINDS)[number];
export const isSubjectKind = (value: unknown): value is SubjectKind => typeof value === "string" && (SUBJECT_KINDS as readonly string[]).includes(value);

export type Subject = { kind: SubjectKind; value: string; ip?: string };

export type WaDay = { day: string; views: number; visitors: number };

export type WaOverview = {
	range: WaRange;
	/** False when the environment has no live browser key: nothing can arrive. */
	enabled: boolean;
	pageViews: number;
	/** Unique visitor ids plus sessions without one. */
	visitors: number;
	identifiedVisitors: number;
	anonymousSessions: number;
	sessions: number;
	avgEngagedMs: number | null;
	/** Share of sessions with one page view under WA_BOUNCE_ENGAGED_MS engaged (0..1). */
	bounceRate: number | null;
	liveVisitors: number;
	/** Page views and visitors per day, from the daily rollup. */
	days: WaDay[];
};

export type WaPageRow = { path: string; views: number; visitors: number; avgEngagedMs: number | null; avgScrollPct: number | null; exitRate: number | null };

export type WaSection = { name: string; views: number; share: number; avgEngagedMs: number; avgFirstMs: number };

/** How one page's sessions list is ordered: newest first, or by the measure a page tile drilled from. */
export const WA_SESSION_SORTS = ["recent", "views", "engaged", "scroll"] as const;
export type WaSessionSort = (typeof WA_SESSION_SORTS)[number];
export const isWaSessionSort = (value: unknown): value is WaSessionSort => typeof value === "string" && (WA_SESSION_SORTS as readonly string[]).includes(value);

export type WaSessionRow = {
	session: string;
	subject: Subject;
	startedAt: number;
	pageViews: number;
	engagedMs: number;
	/** Deepest scroll on the page in the session, null when no summary arrived. */
	scrollPct: number | null;
	country: string;
	device: string;
	browser: string;
};

export type WaPageDetail = {
	range: WaRange;
	path: string;
	views: number;
	visitors: number;
	avgEngagedMs: number | null;
	avgScrollPct: number | null;
	sections: WaSection[];
	/** The order the sessions list was read in. */
	sort: WaSessionSort;
	sessions: WaSessionRow[];
};

export type WaCount = { name: string; sessions: number; views: number };
export type WaCampaign = { source: string; medium: string; campaign: string; sessions: number; views: number };
export type WaAcquisition = { range: WaRange; referrers: WaCount[]; campaigns: WaCampaign[] };
export type WaAudience = { range: WaRange; countries: WaCount[]; devices: WaCount[]; browsers: WaCount[] };

export type WaVisitorRow = {
	subject: Subject;
	/** How the row's sessions are tied together. */
	confidence: Confidence;
	sessions: number;
	pageViews: number;
	engagedMs: number;
	firstSeen: number;
	lastSeen: number;
	country: string;
	device: string;
	browser: string;
	/** The client address or network shown for the row, as the caller may see it. */
	ip: string;
};

/** `filter` echoes the drill filter the list was read with (empty when none). */
export type WaVisitors = { range: WaRange; rows: WaVisitorRow[]; clientIps: boolean; filter: WaFilter };

export type WaTimelineSection = { name: string; firstMs: number; engagedMs: number };
export type WaTimelineView = {
	pageViewId: string;
	session: string;
	at: number;
	path: string;
	engagedMs: number;
	scrollPct: number;
	sections: WaTimelineSection[];
	referrer: string;
	campaign: string;
	country: string;
	device: string;
	browser: string;
	ip: string;
};

export type WaIdentifier = { kind: IdentifierKind; value: string; confidence: Confidence; firstSeen: number; lastSeen: number };
export type WaEdgeRequest = { at: number; traceId: string; method: string; route: string; status: number; findings: string[]; attacks: string[]; kind: string; country: string };
export type WaRaspFinding = { at: number; app: string; route: string; attack: string; rule: string; decision: string; count: number; traceId: string };

export type WaTimeline = {
	range: WaRange;
	subject: Subject;
	identifiers: WaIdentifier[];
	views: WaTimelineView[];
	/** Edge requests and RASP findings for an address or network; null when not asked for or not allowed. */
	security: { edge: WaEdgeRequest[]; rasp: WaRaspFinding[] } | null;
	/** Why security is null for an address timeline: the caller's role does not reach it. */
	securityHidden: boolean;
	clientIps: boolean;
};

/** "name:first_ms:engaged_ms,…" as the SDK sends it (already cleaned by the ingest). */
export function parseSections(text: string): WaTimelineSection[] {
	if (!text) return [];
	const out: WaTimelineSection[] = [];
	for (const part of text.split(",").slice(0, WA_LIMITS.sections)) {
		const [name, first, engaged] = part.split(":");
		const f = Number(first);
		const e = Number(engaged);
		if (!name || !Number.isFinite(f) || !Number.isFinite(e)) continue;
		out.push({ name, firstMs: f, engagedMs: e });
	}
	return out;
}

/** The query string the console's reads take. */
export function waQuery(range: WaRange, extra: Record<string, string | undefined | null> = {}): string {
	const q = new URLSearchParams({ range });
	for (const [k, v] of Object.entries(extra)) if (v) q.set(k, v);
	return q.toString();
}

/** Where a subject's timeline opens. */
export function timelineHref(subject: Subject, range: WaRange): string {
	return `${WEB_ANALYTICS_PATH}?${waQuery(range, { tab: "visitors", kind: subject.kind, value: subject.value, ip: subject.ip })}`;
}
