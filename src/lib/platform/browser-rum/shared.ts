// SHIELD: browser monitoring (RUM) — types and constants the console shares
// with the server. Safe in the browser.

/** Public browser keys: never a secret, always this prefix. */
export const BROWSER_KEY_PREFIX = "s360_web_";
export const BROWSER_KEY_PATTERN = /^s360_web_[A-Za-z0-9_-]{32}$/;

/** What marks browser telemetry in the shared traces and logs tables. */
export const BROWSER_SOURCE_ATTRIBUTE = "shield360.source";
export const BROWSER_SOURCE_VALUE = "browser";
export const BROWSER_KEY_ATTRIBUTE = "shield360.browser_key_id";

export const SPAN_PAGE_LOAD = "browser.page_load";
export const SPAN_ROUTE_CHANGE = "browser.route_change";
/** SHIELD: web analytics — one summary per page view: engaged time, scroll depth, sections. */
export const SPAN_PAGE_VIEW = "browser.page_view";
export const EVENT_WEB_VITAL = "browser.web_vital";
export const EVENT_ERROR = "browser.error";
/**
 * Session replay's event name, reserved. The ingest drops these records until
 * replay ships as an opt-in under Settings → Data retention.
 */
export const EVENT_REPLAY = "browser.replay";

export const BROWSER_LIMITS = {
	name: 80,
	origins: 20,
	origin: 255,
	queryParams: 20,
	queryParam: 64,
	keysPerEnvironment: 20,
} as const;

export const BROWSER_RANGES = ["1h", "6h", "24h", "7d"] as const;
export type BrowserRange = (typeof BROWSER_RANGES)[number];
export const isBrowserRange = (value: unknown): value is BrowserRange => typeof value === "string" && (BROWSER_RANGES as readonly string[]).includes(value);
export const BROWSER_RANGE_MS: Record<BrowserRange, number> = { "1h": 3_600_000, "6h": 21_600_000, "24h": 86_400_000, "7d": 604_800_000 };

export const VITALS = ["LCP", "INP", "CLS", "FCP", "TTFB"] as const;
export type VitalName = (typeof VITALS)[number];
export const isVital = (value: unknown): value is VitalName => typeof value === "string" && (VITALS as readonly string[]).includes(value);

/** web.dev's thresholds: at or under the first is good, over the second is poor. Same as the SDK's. */
export const VITAL_THRESHOLDS: Record<VitalName, [number, number]> = {
	LCP: [2500, 4000],
	INP: [200, 500],
	CLS: [0.1, 0.25],
	FCP: [1800, 3000],
	TTFB: [800, 1800],
};

export type VitalRating = "good" | "needs-improvement" | "poor";

export function rateVital(name: VitalName, value: number | null): VitalRating | null {
	if (value === null || !Number.isFinite(value)) return null;
	const [good, poor] = VITAL_THRESHOLDS[name];
	return value <= good ? "good" : value <= poor ? "needs-improvement" : "poor";
}

export type BrowserKeyRow = {
	id: string;
	name: string;
	publicKey: string;
	origins: string[];
	queryParams: string[];
	createdAt: string;
	revokedAt: string | null;
	lastUsedAt: string | null;
};

export type BrowserKeysView = { keys: BrowserKeyRow[]; canManage: boolean };

export type VitalSummary = { name: VitalName; p75: number | null; rating: VitalRating | null; samples: number; good: number; needsImprovement: number; poor: number };

export type BrowserOverview = {
	range: BrowserRange;
	services: string[];
	pageViews: number;
	sessions: number;
	errors: number;
	/** JS errors per page view (0..n). */
	errorRate: number;
	vitals: VitalSummary[];
	pages: PageRow[];
	/** SHIELD: websites by domain — traffic to each domain in the window, busiest first. */
	hosts: HostRow[];
};

export type HostRow = {
	/** The domain the pages were served from; empty when a record carried none. */
	host: string;
	views: number;
	sessions: number;
	pages: number;
	/** Page-load time p75 in ms, null when only route changes were seen. */
	loadP75: number | null;
};

export type PageRow = {
	/** SHIELD: websites by domain — the domain the page was served from; empty when unknown. */
	host: string;
	path: string;
	views: number;
	/** Page-load time p75 in ms, null for routes only reached by route changes. */
	loadP75: number | null;
	lcpP75: number | null;
	inpP75: number | null;
	clsP75: number | null;
	errors: number;
};

export type ErrorGroupRow = {
	fingerprint: string;
	type: string;
	message: string;
	/** The first frames of a recent stack. */
	stack: string;
	count: number;
	pages: number;
	sessions: number;
	firstSeen: number;
	lastSeen: number;
	/** The page view an example happened in, for its trace. */
	example: { traceId: string; spanId: string; path: string } | null;
};

export type SlowLoad = { traceId: string; spanId: string; at: number; durationMs: number; navigation: string };
export type SlowRequest = { traceId: string; spanId: string; at: number; durationMs: number; method: string; url: string; status: number | null; error: boolean };

export type PageDetail = {
	range: BrowserRange;
	path: string;
	views: number;
	vitals: VitalSummary[];
	loads: SlowLoad[];
	requests: SlowRequest[];
	errors: ErrorGroupRow[];
};

export const BROWSER_PATH = "/telemetry/browser";

/** Where a span opens in the trace view, coming back to the browser tab. */
export function browserTraceHref(traceId: string, spanId: string, from: string = BROWSER_PATH): string {
	const params = new URLSearchParams({ traceId, from });
	return `/telemetry/traces/${encodeURIComponent(spanId)}?${params.toString()}`;
}
