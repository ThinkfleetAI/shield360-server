/**
 * SHIELD: app overview — one app's health on one screen: performance, open
 * problems, logs and security, each from the source its own tab reads, and
 * each only where the caller's role reads that tab. Safe in the browser.
 */

export const APP_OVERVIEW_RANGES = ["1h", "24h", "7d"] as const;
export type AppOverviewRange = (typeof APP_OVERVIEW_RANGES)[number];
export const isAppOverviewRange = (v: unknown): v is AppOverviewRange => typeof v === "string" && (APP_OVERVIEW_RANGES as readonly string[]).includes(v);

/** A part: its data, or why there is none. */
export type AppOverviewPart<T> = { state: "ok"; data: T } | { state: "denied" } | { state: "error" };

export type AppPerformance = {
	requests: number;
	errorRate: number;
	p95: number | null;
	apdex: number | null;
	/** The window before, for the trend; null when it could not be read. */
	previous: { requests: number; errorRate: number; p95: number | null } | null;
	/** The most frequent error groups (operation, exception type, message). */
	topErrors: { operation: string; type: string; message: string; count: number }[];
};

export type AppLogs = { total: number; errors: number; warnings: number; previousErrors: number };

export type AppProblems = { open: number; critical: number; items: { id: string; title: string; severity: string; startedAt: string }[] };

export type AppSecurity = {
	waf: string | null;
	runtime: string | null;
	guard: string | null;
	vulnerabilities: { open: number; reappeared: number } | null;
	code: { open: number; p1: number; secrets: number } | null;
};

export type AppOverview = {
	app: string;
	range: AppOverviewRange;
	performance: AppOverviewPart<AppPerformance>;
	problems: AppOverviewPart<AppProblems>;
	logs: AppOverviewPart<AppLogs>;
	security: AppOverviewPart<AppSecurity>;
	generatedAt: string;
};

/** What needs a look, worst first, from the parts that answered. */
export type AppAttention = { kind: "problems" | "errors" | "latency" | "logs" | "vulnerabilities" | "code" | "unprotected"; tab: string; count?: number; value?: number };

const ERROR_RATE_ALERT = 0.05;
const LATENCY_RISE = 1.5;
const LOG_ERROR_RISE = 2;

export function appAttention(o: AppOverview): AppAttention[] {
	const out: AppAttention[] = [];
	if (o.problems.state === "ok" && o.problems.data.open > 0) out.push({ kind: "problems", tab: "problems", count: o.problems.data.open });
	if (o.performance.state === "ok") {
		const p = o.performance.data;
		if (p.requests > 0 && p.errorRate >= ERROR_RATE_ALERT) out.push({ kind: "errors", tab: "performance", value: p.errorRate });
		if (p.p95 !== null && p.previous?.p95 && p.p95 >= p.previous.p95 * LATENCY_RISE) out.push({ kind: "latency", tab: "performance", value: p.p95 / p.previous.p95 });
	}
	if (o.security.state === "ok") {
		const s = o.security.data;
		if (s.vulnerabilities && s.vulnerabilities.open > 0) out.push({ kind: "vulnerabilities", tab: "security", count: s.vulnerabilities.open });
		if (s.code && (s.code.p1 > 0 || s.code.secrets > 0)) out.push({ kind: "code", tab: "security", count: s.code.p1 + s.code.secrets });
		if (s.runtime && s.runtime !== "blocking" && s.runtime !== "monitoring" && (s.waf === null || s.waf === "none" || s.waf === "off")) out.push({ kind: "unprotected", tab: "security" });
	}
	if (o.logs.state === "ok" && o.logs.data.errors > 0 && o.logs.data.errors >= Math.max(10, o.logs.data.previousErrors * LOG_ERROR_RISE)) out.push({ kind: "logs", tab: "logs", count: o.logs.data.errors });
	return out;
}
