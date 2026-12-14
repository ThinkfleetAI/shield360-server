import { isGuardId, MAX_GUARDS } from "./guards";

// SHIELD: virtual patching — CVE function guards, reachability. Pure and
// browser-safe: the report check (the SDK's `shield360.rasp.guards` record
// on POST /api/guard/events, whose `guards` array lists each guard: about
// 15 s after start, every 24 h, and once on a guard's first call, at most
// every 10 minutes), and what the stored reports say per app and CVE.
//
//   reached     a guard of the CVE was called with request input in its
//               checked argument (inputCalls > 0): the vulnerable function
//               is reachable from requests;
//   called      called, never with request input;
//   loaded      the module is loaded and the function wrapped, but it was
//               not called for a full report interval: priority drops;
//   not_loaded  the SDK reported the guard but never wrapped it (the module
//               was not loaded, or its version is outside the ranges) for a
//               full report interval;
//   unknown     no report yet, or not a full interval yet.
//
// None of these marks a CVE fixed: an app is fixed only by reporting a
// version outside the advisory's ranges (exposure.ts). Reachability only
// orders the work (auto-protect.ts puts reached CVEs first).

export const REACH_STATES = ["reached", "called", "unknown", "loaded", "not_loaded"] as const;
export type ReachState = (typeof REACH_STATES)[number];
/** Lower first: the order automatic protection takes CVEs in. */
export const reachRank = (state: ReachState | undefined): number => REACH_STATES.indexOf(state ?? "unknown");

/** The record the SDKs send it in. */
export const GUARD_REPORT_EVENT = "shield360.rasp.guards";

/** One guard as the SDK reports it. */
export type GuardReport = { id: string; wrapped: boolean; version: string | null; calls: number; inputCalls: number; firstCallAt: string | null };

const MAX_COUNT = 1e12;
const VERSION = /^v?[0-9A-Za-z][0-9A-Za-z.+_~-]{0,63}$/;
/** An ISO time the SDK can have produced: 2000 to a day ahead of the server. */
function isoTime(v: unknown, now: Date): string | null | undefined {
	if (v === null || v === undefined) return null;
	if (typeof v !== "string" || v.length > 40 || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/.test(v)) return undefined;
	const t = Date.parse(v);
	if (!Number.isFinite(t) || t < Date.UTC(2000, 0, 1) || t > now.getTime() + 86_400_000) return undefined;
	return new Date(t).toISOString();
}
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= MAX_COUNT;

/** One entry, checked field by field; null when any field is out of contract. Unknown fields are ignored. */
export function parseGuardEntry(raw: unknown, now: Date): GuardReport | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const r = raw as Record<string, unknown>;
	if (!isGuardId(r.id) || typeof r.wrapped !== "boolean" || !isCount(r.calls) || !isCount(r.inputCalls) || r.inputCalls > r.calls) return null;
	if (!r.wrapped && r.calls > 0) return null;
	let version: string | null = null;
	if (r.version !== undefined && r.version !== null) {
		if (typeof r.version !== "string" || !VERSION.test(r.version)) return null;
		version = r.version;
	}
	const firstCallAt = isoTime(r.firstCallAt, now);
	if (firstCallAt === undefined) return null;
	if (r.calls > 0 && firstCallAt === null) return null;
	return { id: r.id, wrapped: r.wrapped, version, calls: r.calls, inputCalls: r.inputCalls, firstCallAt };
}

/**
 * The report's `guards`: absent is none; anything but an array of at most
 * 256 is refused as a whole (`ok: false`); an entry out of contract is
 * dropped and counted, never the rest. A repeated id keeps its first entry.
 */
export function parseGuardReport(raw: unknown, now = new Date()): { ok: true; guards: GuardReport[]; rejected: number } | { ok: false } {
	if (raw === undefined || raw === null) return { ok: true, guards: [], rejected: 0 };
	if (!Array.isArray(raw) || raw.length > MAX_GUARDS) return { ok: false };
	const guards: GuardReport[] = [];
	const seen = new Set<string>();
	let rejected = 0;
	for (const item of raw) {
		const entry = parseGuardEntry(item, now);
		if (!entry || seen.has(entry.id)) {
			rejected += 1;
			continue;
		}
		seen.add(entry.id);
		guards.push(entry);
	}
	return { ok: true, guards, rejected };
}

/** What the stored reports say for one app and guard over the read window. */
export type GuardReachRow = {
	app: string;
	guard: string;
	/** Some report said wrapped. */
	wrapped: boolean;
	calls: number;
	inputCalls: number;
	firstCallAt: string | null;
	/** The first report of the guard, and the first that said wrapped (null: never). */
	firstReport: string;
	firstWrapped: string | null;
	lastReport: string;
};

/** One app's reachability for one CVE (the strongest of its guards). */
export type GuardReach = { state: ReachState; calls: number; inputCalls: number; firstCallAt: string | null; lastReport: string | null };

const time = (s: string | null) => {
	if (!s) return NaN;
	return Date.parse(s.includes("T") ? s : `${s.replace(" ", "T")}Z`);
};

/** The state of one guard from its row; a full report interval must have passed for "loaded" or "not_loaded". */
export function guardState(row: GuardReachRow, now: Date, intervalMs: number): ReachState {
	if (row.inputCalls > 0) return "reached";
	if (row.wrapped && row.calls > 0) return "called";
	if (row.wrapped) return now.getTime() - time(row.firstWrapped ?? row.firstReport) >= intervalMs ? "loaded" : "unknown";
	return now.getTime() - time(row.firstReport) >= intervalMs ? "not_loaded" : "unknown";
}

/** One app's reachability for these guard ids; null when none was reported. */
export function reachOf(rows: GuardReachRow[], app: string, guards: string[], now: Date, intervalMs: number): GuardReach | null {
	const ids = new Set(guards);
	const mine = rows.filter((r) => r.app === app && ids.has(r.guard));
	if (!mine.length) return null;
	const state = mine.map((r) => guardState(r, now, intervalMs)).reduce((a, b) => (reachRank(b) < reachRank(a) ? b : a));
	const firsts = mine.map((r) => r.firstCallAt).filter((t): t is string => !!t);
	return {
		state,
		calls: mine.reduce((n, r) => n + r.calls, 0),
		inputCalls: mine.reduce((n, r) => n + r.inputCalls, 0),
		firstCallAt: firsts.length ? firsts.reduce((a, b) => (time(a) <= time(b) ? a : b)) : null,
		lastReport: mine.map((r) => r.lastReport).reduce((a, b) => (time(a) >= time(b) ? a : b)),
	};
}
