// SHIELD: what the rollups and the trace index hold, so a read uses them only
// where they are complete.
//
// A target (rollup_1h, rollup_1d, index) holds an hour completely when its day
// has not been marked stale since it was last rebuilt (see staleDays), and
// any of these is true:
//
//   live    the hour starts at or after the moment its materialized view began
//           filling it (the migration's marker: the next whole hour after it ran).
//   done    the backfill rebuilt that UTC day from otel_traces and checked the
//           count (backfill.ts).
//   floor   the day is older than anything otel_traces held when the backfill
//           first looked: there is nothing to rebuild, so the (empty, or longer
//           kept) rollup is the whole answer.
//   expired the day has left otel_traces under its TTL, so likewise.
//
// The daily table has one more rule: it is built from the hourly one for days
// that have ended, and `daily_through` says up to where it was last rebuilt.
//
// Everything is read in one small query and kept for a short while per
// database. Anything unreadable — the migration has not run, the login cannot
// see the table — is "no coverage", and the caller reads otel_traces as before.

import { escapeClickHouseString } from "@/lib/clickhouse-escape";
import { ROLLUP_STATE_TABLE, ROLLUP_TARGETS, type RollupTarget } from "./schema";
import { siblingTableFor } from "../table-ref";
import { DEFAULT_RAW_RETENTION_MS, knownRawRetentionMs } from "@/lib/platform/otlp/retention";

export const HOUR_SECONDS = 3600;
export const DAY_SECONDS = 86_400;
/** How long a database's coverage is reused before it is read again. */
export const COVERAGE_CACHE_MS = 60_000;

export type TargetCoverage = {
	/** Epoch seconds from which the view fills every hour; null before it exists. */
	liveFrom: number | null;
	/** Epoch seconds (UTC midnight) of the oldest day the backfill found raw spans for. */
	floorDay: number | null;
	/** UTC midnight of each day the backfill rebuilt and verified, and when. */
	doneDays: Map<number, number>;
	/**
	 * UTC midnight of each day found not to match otel_traces (the daily
	 * reconciliation, a restore, an operator's reset), and when. A day marked
	 * stale after it was last rebuilt is not held, live or not.
	 */
	staleDays: Map<number, number>;
	/**
	 * Days ending at or before this have left otel_traces under its TTL: raw
	 * has nothing for them, so the rollups are the whole answer. Null when
	 * the spans are kept for ever, or unknown.
	 */
	expiredBefore: number | null;
};

export type RollupCoverage = {
	hourly: TargetCoverage;
	index: TargetCoverage;
	/** SHIELD: release tracking — the per-release hourly table (release-rollup.ts). */
	release: TargetCoverage;
	/** Days before this UTC midnight are in the daily table; null when it is not built. */
	dailyThrough: number | null;
};

export const emptyTargetCoverage = (): TargetCoverage => ({
	liveFrom: null,
	floorDay: null,
	doneDays: new Map(),
	staleDays: new Map(),
	expiredBefore: null,
});

export const NO_COVERAGE: RollupCoverage = {
	hourly: emptyTargetCoverage(),
	index: emptyTargetCoverage(),
	release: emptyTargetCoverage(),
	dailyThrough: null,
};

export const dayOf = (seconds: number) => Math.floor(seconds / DAY_SECONDS) * DAY_SECONDS;

/** Marked stale since it was last rebuilt. */
export function isStale(target: TargetCoverage, day: number): boolean {
	const stale = target.staleDays.get(day);
	if (stale === undefined) return false;
	const done = target.doneDays.get(day);
	return done === undefined || done < stale;
}

/** Rebuilt, verified, and not marked stale since. */
export function isDone(target: TargetCoverage, day: number): boolean {
	return target.doneDays.has(day) && !isStale(target, day);
}

/** Whether `target` holds the hour starting at `hourStart` completely. */
export function hourCovered(target: TargetCoverage, hourStart: number): boolean {
	if (target.liveFrom === null) return false;
	const day = dayOf(hourStart);
	if (isStale(target, day)) return false;
	if (hourStart >= target.liveFrom) return true;
	if (isDone(target, day)) return true;
	if (target.floorDay !== null && day < target.floorDay) return true;
	return target.expiredBefore !== null && day + DAY_SECONDS <= target.expiredBefore;
}

/** Whether every hour in [from, to) — both whole hours — is held completely. */
export function rangeCovered(target: TargetCoverage, from: number, to: number): boolean {
	if (target.liveFrom === null) return false;
	for (let hour = from; hour < to; hour += HOUR_SECONDS) {
		if (!hourCovered(target, hour)) return false;
	}
	return true;
}

/** The state table beside a traces table. */
export function stateTableFor(tracesTable: string): string {
	return siblingTableFor(tracesTable, ROLLUP_STATE_TABLE);
}

/** One query for every target's markers. */
export function coverageQuery(stateTable: string): string {
	return `SELECT target, kind,
		toUInt32(toUnixTimestamp(toDateTime(day, 'UTC'))) AS day_s,
		toUInt32(min(toUnixTimestamp(value))) AS min_value,
		toUInt32(argMax(toUnixTimestamp(value), updated_at)) AS last_value
	FROM ${stateTable}
	GROUP BY target, kind, day`;
}

type StateRow = { target?: unknown; kind?: unknown; day_s?: unknown; min_value?: unknown; last_value?: unknown };

/** Coverage from the state rows. `expiredBefore` comes from the raw TTL. */
export function coverageFromRows(rows: StateRow[], expiredBefore: number | null = null): RollupCoverage {
	const byTarget: Record<string, TargetCoverage> = {
		[ROLLUP_TARGETS.hourly]: { ...emptyTargetCoverage(), expiredBefore },
		[ROLLUP_TARGETS.index]: { ...emptyTargetCoverage(), expiredBefore },
		[ROLLUP_TARGETS.release]: { ...emptyTargetCoverage(), expiredBefore },
	};
	let dailyThrough: number | null = null;
	for (const row of rows) {
		const target = String(row.target ?? "");
		const kind = String(row.kind ?? "");
		const day = Number(row.day_s);
		const min = Number(row.min_value);
		const last = Number(row.last_value);
		if (target === ROLLUP_TARGETS.daily && kind === "through" && Number.isFinite(last)) {
			dailyThrough = Math.max(dailyThrough ?? 0, last);
			continue;
		}
		const cov = byTarget[target];
		if (!cov) continue;
		if (kind === "live" && Number.isFinite(min)) {
			cov.liveFrom = cov.liveFrom === null ? min : Math.min(cov.liveFrom, min);
		} else if (kind === "floor" && Number.isFinite(min)) {
			cov.floorDay = cov.floorDay === null ? dayOf(min) : Math.min(cov.floorDay, dayOf(min));
		} else if (kind === "done" && Number.isFinite(day)) {
			cov.doneDays.set(dayOf(day), Number.isFinite(last) ? last : 0);
		} else if (kind === "stale" && Number.isFinite(day)) {
			cov.staleDays.set(dayOf(day), Number.isFinite(last) ? last : 0);
		}
	}
	return {
		hourly: byTarget[ROLLUP_TARGETS.hourly],
		index: byTarget[ROLLUP_TARGETS.index],
		release: byTarget[ROLLUP_TARGETS.release],
		dailyThrough,
	};
}

/**
 * The newest day otel_traces has already dropped under its TTL, as an epoch
 * bound with an hour's margin; null when spans are kept for ever.
 */
export function expiredBeforeFor(retentionMs: number | null | undefined, nowMs = Date.now()): number | null {
	const ms = retentionMs === undefined ? DEFAULT_RAW_RETENTION_MS : retentionMs;
	if (ms === null) return null;
	return Math.floor((nowMs - ms) / 1000) - HOUR_SECONDS;
}

type Runner = (query: string) => Promise<{ data?: unknown; err?: unknown }>;

const cache = new Map<string, { at: number; coverage: Promise<RollupCoverage> }>();

async function loadCoverage(tracesTable: string, run: Runner, cacheKey?: string): Promise<RollupCoverage> {
	try {
		const { data, err } = await run(coverageQuery(stateTableFor(tracesTable)));
		if (!err && Array.isArray(data)) {
			return coverageFromRows(data as StateRow[], expiredBeforeFor(knownRawRetentionMs("traces", cacheKey)));
		}
	} catch {
		// unreadable is "no coverage"
	}
	return NO_COVERAGE;
}

/**
 * The coverage of the database `tracesTable` lives in. `cacheKey` names that
 * database (its config id); without one nothing is cached. Concurrent reads
 * of one database share a single query.
 */
export function readCoverage(
	tracesTable: string,
	run: Runner,
	cacheKey?: string,
	now = Date.now()
): Promise<RollupCoverage> {
	if (!cacheKey) return loadCoverage(tracesTable, run);
	const key = `${cacheKey}\u0000${tracesTable}`;
	const hit = cache.get(key);
	if (hit && now - hit.at < COVERAGE_CACHE_MS) return hit.coverage;
	const coverage = loadCoverage(tracesTable, run, cacheKey);
	cache.set(key, { at: now, coverage });
	return coverage;
}

/** Forget cached coverage (after a backfill step, and in tests). */
export function clearCoverageCache(cacheKey?: string): void {
	if (!cacheKey) {
		cache.clear();
		return;
	}
	for (const key of Array.from(cache.keys())) {
		if (key.startsWith(`${cacheKey}\u0000`)) cache.delete(key);
	}
}

/** A state row, as the backfill writes it. */
export function stateInsert(
	stateTable: string,
	target: RollupTarget,
	kind: "live" | "floor" | "done" | "stale" | "reconciled" | "through",
	daySeconds: number,
	valueSeconds: number
): string {
	const day = new Date(dayOf(daySeconds) * 1000).toISOString().slice(0, 10);
	return `INSERT INTO ${stateTable} (target, kind, day, value, updated_at)
	VALUES ('${escapeClickHouseString(target)}', '${kind}', toDate('${day}'), toDateTime(${Math.floor(valueSeconds)}, 'UTC'), now64(3))`;
}
