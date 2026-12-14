// SHIELD: uptime monitoring — types and constants the screens share with the
// server. Safe in the browser.

export const UPTIME_INTERVALS = [1, 5, 15] as const;
export type UptimeInterval = (typeof UPTIME_INTERVALS)[number];

export const UPTIME_METHODS = ["GET", "HEAD"] as const;
export type UptimeMethod = (typeof UPTIME_METHODS)[number];

export const UPTIME_LIMITS = {
	minTimeoutSeconds: 1,
	maxTimeoutSeconds: 30,
	maxFailAfter: 10,
	maxKeywordLength: 200,
	maxTlsWarnDays: 90,
	/** Where no plan limits monitors (self-hosted), an organisation can still have at most this many. */
	defaultMaxMonitors: 200,
	rawRetentionDays: 14,
	dayRetentionDays: 400,
} as const;

export const UPTIME_RANGES = ["24h", "7d", "30d"] as const;
export type UptimeRange = (typeof UPTIME_RANGES)[number];

export type UptimeStatus = "unknown" | "up" | "down";

export type UptimeMonitorView = {
	id: string;
	name: string;
	service: string;
	url: string;
	method: UptimeMethod;
	expectedStatus: string;
	keyword: string | null;
	intervalMinutes: number;
	timeoutSeconds: number;
	failAfter: number;
	severity: "info" | "warning" | "critical";
	checkTls: boolean;
	tlsWarnDays: number;
	enabled: boolean;
	status: UptimeStatus;
	downSince: string | null;
	lastCheckedAt: string | null;
	lastStatusCode: number | null;
	lastResponseMs: number | null;
	lastError: string | null;
	tlsExpiresAt: string | null;
	/** Share of checks that passed, 0..1, or null with no checks. */
	uptime24h: number | null;
	uptime30d: number | null;
	createdAt: string;
	/** SHIELD: multi-step synthetics — http (one request) or multistep (ordered steps). */
	kind: "http" | "multistep";
	steps: import("@/lib/uptime/steps").SyntheticStep[] | null;
	/** The names of the check's secrets; their values are never returned. */
	secretNames: string[];
};

export type UptimePoint = { at: string; checks: number; failures: number; avgMs: number | null; maxMs: number | null };

export type UptimeDetailView = UptimeMonitorView & {
	range: UptimeRange;
	uptime: number | null;
	points: UptimePoint[];
	recent: { at: string; ok: boolean; statusCode: number | null; responseMs: number | null; error: string | null; steps?: import("@/lib/uptime/steps").StepResult[] }[];
};

export type UptimeListView = { items: UptimeMonitorView[]; limit: number | null; used: number; canManage: boolean };
