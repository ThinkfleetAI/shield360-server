// SHIELD: Engineering command center — types and rules the /command page
// shares with its two summary routes. Safe in the browser: no server imports.
//
// The page answers six questions an engineer asks, top to bottom. Each answer
// comes from the module that owns it, read for the caller's current project
// and environment (the header's switcher), never across workspaces:
//
//   1 health       services' throughput, errors and p95, uptime checks, deploys
//   2 logs         the latest error and warning records (its own route)
//   3 performance  latency trend, slowest endpoints, hosts, external APIs
//   4 risks        problems, incidents, firing alerts, SLO burn, new errors,
//                  failing checks, saturated hosts
//   5 code         what GitHub reports for the connected repositories
//   6 cost         AI and external API cost per app (estimated), costly code
//
// Parts 1, 3 and 4 are "now": asked every 30 s, cached 15 s on the server.
// Parts 5 and 6 are "code": they change slowly and are cached 5 minutes.

export const ENG_WINDOWS = ["15m", "1h", "6h", "24h"] as const;
export type EngWindow = (typeof ENG_WINDOWS)[number];
export const DEFAULT_ENG_WINDOW: EngWindow = "1h";
export const isEngWindow = (value: unknown): value is EngWindow => typeof value === "string" && (ENG_WINDOWS as readonly string[]).includes(value);
export const ENG_WINDOW_MS: Record<EngWindow, number> = { "15m": 900_000, "1h": 3_600_000, "6h": 21_600_000, "24h": 86_400_000 };
/** About 30 points on the trend in any window. */
export const ENG_BUCKET_SEC: Record<EngWindow, number> = { "15m": 30, "1h": 120, "6h": 720, "24h": 2_880 };

export const ENG_PARTS = ["now", "code"] as const;
export type EngPart = (typeof ENG_PARTS)[number];
export const isEngPart = (value: unknown): value is EngPart => typeof value === "string" && (ENG_PARTS as readonly string[]).includes(value);

export const ENG_LOG_LEVELS = ["error", "warning"] as const;
export type EngLogLevel = (typeof ENG_LOG_LEVELS)[number];
export const isEngLogLevel = (value: unknown): value is EngLogLevel => typeof value === "string" && (ENG_LOG_LEVELS as readonly string[]).includes(value);

/** A service name as the routes accept it: 1–200 characters, no control characters. */
export const ENG_SERVICE_NAME = /^[^\u0000-\u001f]{1,200}$/;

/** How often the page asks: "now" and logs every 30 and 15 seconds, "code" every 5 minutes. Never faster than 15 s. */
export const ENG_POLL_MS = { now: 30_000, logs: 15_000, code: 300_000 } as const;

export const ENG_LIMITS = {
	services: 50,
	endpoints: 8,
	deploys: 10,
	hosts: 8,
	externalApis: 8,
	logs: 50,
	signals: 40,
	repos: 25,
	aiCostApps: 10,
	codeFindings: 8,
} as const;

/** Thresholds behind the status colors. */
export const ENG_THRESHOLDS = {
	/** Error rate: warning above 1%, critical above 5%. */
	errorWarn: 0.01,
	errorCritical: 0.05,
	/** Host CPU or memory share: warning from 75%, critical (saturated) from 90%. */
	saturationWarn: 0.75,
	saturationCritical: 0.9,
	/** An endpoint needs this many requests in the window to rank as slow. */
	endpointMinRequests: 5,
} as const;

export type EngStatus = "ok" | "warning" | "critical" | "unknown";

/** The name of each section, in the order the page shows them. */
export const ENG_SECTIONS = ["health", "logs", "performance", "risks", "code", "cost"] as const;
export type EngSection = (typeof ENG_SECTIONS)[number];

export type EngUptimeCounts = { up: number; down: number; unknown: number };

export type EngServiceRow = {
	service: string;
	environment: string;
	requests: number;
	perSecond: number;
	errorRate: number;
	p95: number | null;
	apdex: number | null;
	lastSeen: number | null;
	status: EngStatus;
	/** The service's uptime checks; null when it has none. */
	uptime: EngUptimeCounts | null;
	/** The newest version first seen in the window. */
	deploy: { version: string; at: number } | null;
};

export type EngDeploy = { service: string; version: string; at: number; requests: number; errorRate: number };

export type EngMonitor = {
	id: string;
	name: string;
	service: string;
	status: "up" | "down" | "unknown";
	downSince: string | null;
	lastResponseMs: number | null;
	uptime24h: number | null;
};

export type EngHealth = {
	services: EngServiceRow[];
	totals: { services: number; requests: number; perSecond: number; errorRate: number; p95: number | null; degraded: number };
	deploys: EngDeploy[];
	monitors: EngMonitor[];
};

export type EngSeriesPoint = { at: number; requests: number; errors: number; p95: number | null };
export type EngEndpoint = { service: string; operation: string; requests: number; errorRate: number; p95: number | null; p99: number | null };
export type EngHost = { name: string; cpu: number | null; memory: number | null; services: string[]; status: EngStatus };
export type EngExternalApi = { host: string; kind: "ai" | "api"; provider: string; calls: number; errorRate: number; p95: number | null; services: string[] };

export type EngPerformance = {
	series: EngSeriesPoint[];
	endpoints: EngEndpoint[];
	hosts: EngHost[];
	externalApis: EngExternalApi[];
};

export const ENG_SIGNAL_KINDS = ["problem", "incident", "alert", "slo", "issue", "uptime", "saturation"] as const;
export type EngSignalKind = (typeof ENG_SIGNAL_KINDS)[number];

/** One thing that would cause issues, worst first. Ids are the owning record's. */
export type EngSignal = {
	id: string;
	kind: EngSignalKind;
	severity: "critical" | "warning" | "info";
	title: string;
	service: string;
	at: string | null;
	/** A short figure: "burn 4.2×", "12 events", "93% CPU". */
	detail: string;
	/** Whether an engineer has taken it (acknowledged). */
	acknowledged: boolean;
	/** The record's own page inside Engineering. */
	href: string | null;
	/** What the caller may do from the side panel (the owning route checks again). */
	actions: ("acknowledge")[];
};

export type EngRisks = {
	signals: EngSignal[];
	counts: { problems: number; incidents: number; alerts: number; slos: number; issues: number; uptime: number; saturation: number };
	canManage: boolean;
};

export type EngRepo = {
	repoKey: string;
	/** Open critical and high dependency alerts; null when GitHub would not say. */
	criticalHigh: number | null;
	secretScanning: "on" | "push_protection" | "off" | "unknown";
	codeScanning: { analyses: number; lastAnalysisAt: string | null } | null;
	branchProtected: boolean | null;
	codeowners: boolean | null;
	readAt: string | null;
	/** Why the last read failed, as a fixed sentence. */
	readError: string | null;
	status: EngStatus;
};

export type EngCode = { repos: EngRepo[]; totals: { repos: number; criticalHigh: number; withoutSecretScanning: number; unread: number } };

export type EngAiCost = { app: string; amount: number };
export type EngExternalCost = { host: string; amount: number; basis: "usage" | "rate" };
export type EngCodeFinding = { repoKey: string; filePath: string; line: number; driver: string; severity: string; title: string; committedAt: string };

export type EngCost = {
	/** Model calls priced from tokens (estimated), per app, in the window. */
	aiByApp: EngAiCost[] | null;
	/** Third-party API calls priced per host (estimated), in the window. */
	externalApis: EngExternalCost[] | null;
	/** Costly patterns in recently committed code (last 30 days). */
	codeFindings: EngCodeFinding[] | null;
	currency: "USD";
};

/** A section the caller's role does not reach, or one that did not answer in time. */
export type EngPartState = { denied: EngSection[]; partial: string[] };

export type EngSetup = {
	traces: boolean;
	logs: boolean | null;
	infrastructure: boolean;
	uptime: boolean;
	repositories: boolean | null;
};

export type EngNowSummary = EngPartState & {
	part: "now";
	window: EngWindow;
	generatedAt: string;
	health: EngHealth | null;
	performance: EngPerformance | null;
	risks: EngRisks | null;
	setup: EngSetup;
};

export type EngCodeSummary = EngPartState & {
	part: "code";
	window: EngWindow;
	generatedAt: string;
	code: EngCode | null;
	cost: EngCost | null;
};

export type EngLogItem = {
	id: string;
	at: string;
	service: string;
	level: EngLogLevel;
	levelText: string;
	message: string;
	traceId: string;
	spanId: string;
};

export type EngLogs = { window: EngWindow; level: EngLogLevel; service: string | null; generatedAt: string; items: EngLogItem[]; truncated: boolean };

const RANK: Record<EngStatus, number> = { critical: 3, warning: 2, unknown: 1, ok: 0 };
export const worst = (...statuses: EngStatus[]): EngStatus => statuses.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), "ok" as EngStatus);
export const statusRank = (status: EngStatus) => RANK[status];

/** A service's status from its errors and checks. */
export function serviceStatus(errorRate: number, uptime: EngUptimeCounts | null): EngStatus {
	const errors: EngStatus = errorRate > ENG_THRESHOLDS.errorCritical ? "critical" : errorRate > ENG_THRESHOLDS.errorWarn ? "warning" : "ok";
	const checks: EngStatus = uptime && uptime.down > 0 ? "critical" : "ok";
	return worst(errors, checks);
}

/** A host's status from its CPU and memory shares (0..1). */
export function saturationStatus(...shares: (number | null)[]): EngStatus {
	const top = Math.max(...shares.map((s) => (typeof s === "number" && Number.isFinite(s) ? s : 0)));
	return top >= ENG_THRESHOLDS.saturationCritical ? "critical" : top >= ENG_THRESHOLDS.saturationWarn ? "warning" : "ok";
}

/** The paths the page asks. */
export const engSummaryPath = (part: EngPart, window: EngWindow) => `/api/command/engineering?${new URLSearchParams({ part, window }).toString()}`;
export function engLogsPath(window: EngWindow, level: EngLogLevel, service: string | null): string {
	const query = new URLSearchParams({ window, level });
	if (service) query.set("service", service);
	return `/api/command/engineering/logs?${query.toString()}`;
}
