import getMessage from "@/constants/messages";

// SHIELD: service level objectives — what an SLO is, how a request body
// becomes one, and the views the routes return. Pure, so the page and the
// server share it.
//
// An SLO belongs to an app (its service name) in one environment (the
// project's database config). Its indicator says which requests are good:
//
//   availability  requests (server or root spans) that are not an error
//                 status and not an HTTP 5xx, out of all requests;
//   latency       requests that finish within the threshold, out of all;
//   uptime        an uptime monitor's successful checks, out of all checks.
//
// The target is the share of good events the app promises over a rolling
// window of 7, 28 (the default, as Dash0 and pyrra use) or 30 days.

export const SLO_INDICATORS = ["availability", "latency", "uptime"] as const;
export type SloIndicator = (typeof SLO_INDICATORS)[number];
export const isSloIndicator = (v: unknown): v is SloIndicator => typeof v === "string" && (SLO_INDICATORS as readonly string[]).includes(v);

export const SLO_WINDOW_DAYS = [7, 28, 30] as const;
export type SloWindowDays = (typeof SLO_WINDOW_DAYS)[number];
export const DEFAULT_WINDOW_DAYS: SloWindowDays = 28;
export const isSloWindowDays = (v: unknown): v is SloWindowDays => typeof v === "number" && (SLO_WINDOW_DAYS as readonly number[]).includes(v);

export const SLO_STATUSES = ["healthy", "at_risk", "breached", "no_data"] as const;
export type SloStatus = (typeof SLO_STATUSES)[number];

/** Targets from 50% up to 99.999%; 100% leaves no budget to burn. */
export const MIN_TARGET = 50;
export const MAX_TARGET = 99.999;
export const MIN_LATENCY_MS = 1;
export const MAX_LATENCY_MS = 600_000;
/** SLOs per environment: each one is read on a schedule. */
export const MAX_SLOS_PER_CONFIG = 100;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const SERVICE = /^[^\u0000-\u001f\u007f]{1,256}$/;
export const isSloId = (v: unknown): v is string => typeof v === "string" && ID.test(v);

export type SloInput = {
	name: string;
	description: string;
	service: string;
	indicator: SloIndicator;
	latencyThresholdMs: number | null;
	uptimeMonitorId: string | null;
	target: number;
	windowDays: SloWindowDays;
};

const num = (v: unknown): number | null => {
	const n = typeof v === "string" && v.trim() ? Number(v) : v;
	return typeof n === "number" && Number.isFinite(n) ? n : null;
};

/**
 * An SLO from a request body. On update (`existing` given) anything left out
 * keeps its value. Returns [error, null] or [null, input].
 */
export function parseSloInput(body: unknown, existing?: SloInput): [string | null, SloInput | null] {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.SLO_INVALID_BODY, null];
	const raw = body as Record<string, unknown>;
	const keep = (key: keyof SloInput) => (raw[key] === undefined && existing ? existing[key] : raw[key]);

	const name = typeof keep("name") === "string" ? String(keep("name")).trim() : "";
	if (!name || name.length > 120) return [m.SLO_INVALID_NAME, null];
	const descriptionRaw = keep("description");
	const description = descriptionRaw === undefined || descriptionRaw === null ? "" : typeof descriptionRaw === "string" ? descriptionRaw.trim() : null;
	if (description === null || description.length > 500) return [m.SLO_INVALID_DESCRIPTION, null];
	const service = typeof keep("service") === "string" ? String(keep("service")).trim() : "";
	if (!SERVICE.test(service)) return [m.SLO_INVALID_SERVICE, null];

	const indicator = keep("indicator");
	if (!isSloIndicator(indicator)) return [m.SLO_INVALID_INDICATOR, null];

	const target = num(keep("target"));
	if (target === null || target < MIN_TARGET || target > MAX_TARGET || Math.abs(Math.round(target * 1000) - target * 1000) > 1e-6) return [m.SLO_INVALID_TARGET(MIN_TARGET, MAX_TARGET), null];

	const windowDays = num(keep("windowDays") ?? DEFAULT_WINDOW_DAYS);
	if (!isSloWindowDays(windowDays)) return [m.SLO_INVALID_WINDOW(SLO_WINDOW_DAYS.join(", ")), null];

	let latencyThresholdMs: number | null = null;
	if (indicator === "latency") {
		const t = num(keep("latencyThresholdMs"));
		if (t === null || !Number.isInteger(t) || t < MIN_LATENCY_MS || t > MAX_LATENCY_MS) return [m.SLO_INVALID_THRESHOLD(MIN_LATENCY_MS, MAX_LATENCY_MS), null];
		latencyThresholdMs = t;
	}
	let uptimeMonitorId: string | null = null;
	if (indicator === "uptime") {
		const id = keep("uptimeMonitorId");
		if (!isSloId(id)) return [m.SLO_INVALID_MONITOR, null];
		uptimeMonitorId = id;
	}
	return [null, { name, description, service, indicator, latencyThresholdMs, uptimeMonitorId, target, windowDays }];
}

/** Good and total events over some span of time. */
export type Counts = { good: number; total: number };

export type BurnTierId = "page_fast" | "page_slow" | "ticket";
export type AlertTier = "page" | "ticket";
export const ALERT_TIERS: readonly AlertTier[] = ["page", "ticket"];

export type TierReading = {
	id: BurnTierId;
	alert: AlertTier;
	factor: number;
	longMinutes: number;
	shortMinutes: number;
	longBurn: number | null;
	shortBurn: number | null;
	firing: boolean;
};

export type SloSnapshot = {
	status: SloStatus;
	/** Good / total over the whole window; null with no events. */
	sli: number | null;
	/** Share of the window's error budget left; below 0 once overspent. */
	budgetRemaining: number | null;
	/** The burn rate over the last hour (1 spends the budget exactly by the window's end). */
	burnRate: number | null;
	good: number;
	total: number;
	tiers: TierReading[];
	/** Whether every hour of the window has been read yet (the first reads catch up over a few passes). */
	complete: boolean;
	at: string;
};

export type SloView = SloInput & {
	id: string;
	snapshot: SloSnapshot | null;
	lastError: string | null;
	refreshedAt: string | null;
	createdAt: string;
};

export type SloListView = { items: SloView[]; canManage: boolean };

export type SloPoint = { at: string; sli: number | null; budgetRemaining: number | null; good: number; total: number };

export type SloFiredAlert = { id: string; title: string; severity: string; status: string; firedAt: string; resolvedAt: string | null; ruleId: string | null };

export type SloDetailView = SloView & {
	points: SloPoint[];
	alerts: SloFiredAlert[];
	rules: { id: string; name: string; enabled: boolean; alertOn: AlertTier[] }[];
	canManage: boolean;
};

export type SloSuggestion = {
	/** The observed share of good events, or null with no data. */
	observed: number | null;
	suggestedTarget: number | null;
	total: number;
	/** What it was read from: the hourly rollups over 28 days, or the last day of requests. */
	basis: "rollup_28d" | "requests_24h" | "uptime_28d" | "none";
	days: number;
};
