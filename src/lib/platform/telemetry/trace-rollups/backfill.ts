// SHIELD: filling the rollups and the trace index from the spans already kept,
// and keeping them honest.
//
// The views fill every new span; the spans written before them — up to 730
// hours — are rebuilt here by a scheduled job, a little at a time. Off unless
// SHIELD360_TRACE_ROLLUP_BACKFILL=on, and only on databases the platform
// manages (install.ts platformManagedKind).
//
// - One UTC day partition per statement, newest day first, so the range a
//   person is most likely to look at is ready first, and no statement reads
//   more than one day of otel_traces.
// - Each rebuild uses a staging table of its own (`<table>_stg_<time>_<rand>`),
//   swapped in with `REPLACE PARTITION` (atomic, metadata only) and dropped.
//   A day with no spans leaves the staging table empty; ClickHouse refuses
//   to replace from an empty source (allow_replace_partition_from_empty_source
//   is off by default on recent servers), so that day's partition is dropped
//   instead (`emptySwap`), which leaves the same result.
//   A statement an earlier run left running on the server can only ever
//   write into its own, abandoned staging table — never into the one a later
//   run swaps in — and abandoned ones are dropped once they are old enough
//   that nothing can still be writing to them.
// - After the swap the day must hold exactly as many spans as otel_traces
//   (dayIsWhole). Anything else — a span that arrived between the rebuild and
//   the swap, a double write — and the day is rebuilt; it is never marked done
//   while it differs.
// - The day the view was created is rebuilt only once it has ended. A day
//   whose partition is about to leave otel_traces under its TTL (within two
//   hours) is not rebuilt; once gone it counts as held (coverage.ts
//   expiredBefore).
// - Hourly, every held day still in otel_traces is counted against it in one
//   cheap query (reconcile). A day that no longer matches — a view that failed
//   on an insert, a restore from backup, a partition dropped by hand — is
//   marked stale, so reads stop trusting it at once, and is rebuilt.
// - Bounded: a few days per database per run, a time budget per run, and one
//   run at a time across the fleet (a lease). Statements run on the tenant's
//   background login (its own two-thread profile and its own quota,
//   tenancy/background-credentials.ts), on a client whose request timeout is
//   longer than the statement's own time cap, each with a query id
//   (`s360_rollup_…`) an operator can find and kill.
//
// The daily table is rebuilt from the hourly one, a month partition at a
// time, for days that have ended; its `through` marker says how far.

import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { randomBytes } from "crypto";
import prisma from "@/lib/prisma";
import { withLease } from "@/lib/scheduler/lease";
import { resolveTracesTableRef } from "@/lib/platform/connectors/datasource/clickhouse/direct-read";
import { rawRetentionMs } from "@/lib/platform/otlp/retention";
import { backgroundConfigFor } from "@/lib/tenancy/background-credentials";
import { openDatabaseConfigPassword } from "@/lib/tenancy/db-config-password";
import { constructURL, parseQueryStringToObject } from "@/utils/parser";
import { consoleLog } from "@/utils/log";
import {
	clearCoverageCache,
	coverageFromRows,
	coverageQuery,
	dayOf,
	DAY_SECONDS,
	expiredBeforeFor,
	isDone,
	isStale,
	stateInsert,
	type TargetCoverage,
} from "./coverage";
import { platformManagedKind, type ManagedConfig } from "./managed";
import { rollupTablesFor } from "./plan";
import {
	dailyFromHourlySelect,
	hourlyFromSpansSelect,
	indexFromSpansSelect,
	ROLLUP_DAILY_TABLE,
	ROLLUP_HOURLY_TABLE,
	ROLLUP_STATE_TABLE,
	ROLLUP_TARGETS,
	STAGING_INFIX,
	stagingStartedAt,
	stagingTable,
	TRACE_INDEX_TABLE,
} from "./schema";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
// SHIELD: release tracking — the per-release hourly table is rebuilt here too, as its own target.
import { RELEASE_BACKFILL_DAYS, RELEASE_ROLLUP_TABLE, RELEASE_ROLLUP_WHERE, releaseFromSpansSelect } from "./release-rollup";

/** The day targets the job rebuilds. */
type DayTarget = "hourly" | "index" | "release";
const DAY_TABLE: Record<DayTarget, string> = { hourly: ROLLUP_HOURLY_TABLE, index: TRACE_INDEX_TABLE, release: RELEASE_ROLLUP_TABLE };

export const BACKFILL_LEASE = "telemetry-trace-rollups-backfill";
const LEASE_TTL_MS = 5 * 60_000;
const HOUR_SECONDS = 3600;

type Env = Record<string, string | undefined>;

/** SHIELD360_TRACE_ROLLUP_BACKFILL=on runs the job; anything else leaves it idle. */
export function rollupBackfillEnabled(env: Env = process.env): boolean {
	return (env.SHIELD360_TRACE_ROLLUP_BACKFILL || "").trim().toLowerCase() === "on";
}

function positive(value: string | undefined, fallback: number): number {
	const parsed = Number(value);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export type BackfillLimits = {
	/** Days rebuilt per database per target per run. */
	daysPerRun: number;
	/** Stop starting new work after this long. */
	budgetMs: number;
	/** Per statement. */
	maxThreads: number;
	maxMemoryBytes: number;
	maxExecutionSeconds: number;
	/** How long after a day ends before the view's first day is rebuilt. */
	graceSeconds: number;
	/** Daily-table months rebuilt per database per run. */
	monthsPerRun: number;
	/** How often a database's held days are counted against otel_traces. */
	reconcileEverySeconds: number;
	/** Days this close to leaving otel_traces under its TTL are not rebuilt. */
	ttlMarginSeconds: number;
};

export function backfillLimits(env: Env = process.env): BackfillLimits {
	return {
		daysPerRun: positive(env.SHIELD360_ROLLUP_BACKFILL_DAYS_PER_RUN, 2),
		budgetMs: positive(env.SHIELD360_ROLLUP_BACKFILL_BUDGET_MS, 4 * 60_000),
		maxThreads: positive(env.SHIELD360_ROLLUP_BACKFILL_MAX_THREADS, 2),
		maxMemoryBytes: positive(env.SHIELD360_ROLLUP_BACKFILL_MAX_MEMORY_BYTES, 1_500_000_000),
		maxExecutionSeconds: positive(env.SHIELD360_ROLLUP_BACKFILL_MAX_EXECUTION_SECONDS, 1200),
		graceSeconds: positive(env.SHIELD360_ROLLUP_BACKFILL_GRACE_SECONDS, 3600),
		monthsPerRun: 3,
		reconcileEverySeconds: positive(env.SHIELD360_ROLLUP_RECONCILE_EVERY_SECONDS, 3600),
		ttlMarginSeconds: 2 * HOUR_SECONDS,
	};
}

/** SETTINGS for a rebuild statement: few threads, a memory cap with spill, a time cap. */
export function rebuildSettings(limits: BackfillLimits): string {
	const spill = Math.floor(limits.maxMemoryBytes / 2);
	return `SETTINGS max_threads = ${limits.maxThreads}, max_insert_threads = 1, max_memory_usage = ${limits.maxMemoryBytes}, max_bytes_before_external_group_by = ${spill}, max_execution_time = ${limits.maxExecutionSeconds}`;
}

/** `20261001` for the UTC day starting at `daySeconds`. */
export function dayPartitionId(daySeconds: number): string {
	return new Date(dayOf(daySeconds) * 1000).toISOString().slice(0, 10).replace(/-/g, "");
}

/** `202610` for the month holding `daySeconds`. */
export function monthPartitionId(daySeconds: number): string {
	return new Date(daySeconds * 1000).toISOString().slice(0, 7).replace("-", "");
}

const dayWhere = (column: string, day: number) =>
	`${column} >= toDateTime(${day}, 'UTC') AND ${column} < toDateTime(${day + DAY_SECONDS}, 'UTC')`;

export type Rebuild = {
	staging: string;
	/** Create the staging table, fill it, swap it in, drop it. */
	statements: string[];
	/** Run in place of the swap when the staging table came out empty. */
	emptySwap: string;
};

/** The statements that rebuild one day of one target, in a staging table of its own. */
export function rebuildDayStatements(
	target: DayTarget,
	day: number,
	limits: BackfillLimits,
	staging: { startedAt: number; nonce: string }
): Rebuild {
	const table = DAY_TABLE[target];
	const name = stagingTable(table, staging.startedAt, staging.nonce);
	const select =
		target === "hourly"
			? hourlyFromSpansSelect(OTEL_TABLES.traces, dayWhere("Timestamp", day))
			: target === "release"
				? releaseFromSpansSelect(OTEL_TABLES.traces, dayWhere("Timestamp", day))
				: indexFromSpansSelect(OTEL_TABLES.traces, dayWhere("Timestamp", day));
	return {
		staging: name,
		statements: [
			`CREATE TABLE ${name} AS ${table}`,
			`INSERT INTO ${name} ${select} ${rebuildSettings(limits)}`,
			`ALTER TABLE ${table} REPLACE PARTITION ID '${dayPartitionId(day)}' FROM ${name}`,
			`DROP TABLE IF EXISTS ${name} SYNC`,
		],
		emptySwap: `ALTER TABLE ${table} DROP PARTITION ID '${dayPartitionId(day)}'`,
	};
}

/** Spans in otel_traces and in the target for one day: equal when the rebuild is whole. */
export function verifyDayQuery(target: DayTarget, day: number): string {
	if (target === "release") {
		// The release table holds AI calls only: count those.
		return `SELECT toUInt64((SELECT count() FROM ${OTEL_TABLES.traces} WHERE ${dayWhere("Timestamp", day)} AND ${RELEASE_ROLLUP_WHERE})) AS raw, toUInt64((SELECT sum(calls) FROM ${RELEASE_ROLLUP_TABLE} WHERE ${dayWhere("hour", day)})) AS kept`;
	}
	const kept =
		target === "hourly"
			? `(SELECT sum(span_count) FROM ${ROLLUP_HOURLY_TABLE} WHERE ${dayWhere("hour", day)})`
			: `(SELECT count() FROM ${TRACE_INDEX_TABLE} WHERE ${dayWhere("Timestamp", day)})`;
	return `SELECT toUInt64((SELECT count() FROM ${OTEL_TABLES.traces} WHERE ${dayWhere("Timestamp", day)})) AS raw, toUInt64(${kept}) AS kept`;
}

/** The statements that rebuild one month of the daily table, days before `today`. */
export function rebuildMonthStatements(
	monthStart: number,
	today: number,
	limits: BackfillLimits,
	staging: { startedAt: number; nonce: string }
): Rebuild {
	const name = stagingTable(ROLLUP_DAILY_TABLE, staging.startedAt, staging.nonce);
	const where = `toYYYYMM(hour) = ${monthPartitionId(monthStart)} AND hour < toDateTime(${today}, 'UTC')`;
	return {
		staging: name,
		statements: [
			`CREATE TABLE ${name} AS ${ROLLUP_DAILY_TABLE}`,
			`INSERT INTO ${name} ${dailyFromHourlySelect(ROLLUP_HOURLY_TABLE, where)} ${rebuildSettings(limits)}`,
			`ALTER TABLE ${ROLLUP_DAILY_TABLE} REPLACE PARTITION ID '${monthPartitionId(monthStart)}' FROM ${name}`,
			`DROP TABLE IF EXISTS ${name} SYNC`,
		],
		emptySwap: `ALTER TABLE ${ROLLUP_DAILY_TABLE} DROP PARTITION ID '${monthPartitionId(monthStart)}'`,
	};
}

/** Months whose daily rows no longer add up to the hourly ones (days before `today`). */
export function staleMonthsQuery(today: number): string {
	return `SELECT toUInt32(toUnixTimestamp(toDateTime(toStartOfMonth(m_day), 'UTC'))) AS month_s FROM (
		SELECT toStartOfMonth(toDate(hour)) AS m_day, sum(span_count) AS c FROM ${ROLLUP_HOURLY_TABLE}
		WHERE hour < toDateTime(${today}, 'UTC') GROUP BY m_day
	) AS h
	FULL OUTER JOIN (
		SELECT toStartOfMonth(day) AS m_day, sum(span_count) AS c FROM ${ROLLUP_DAILY_TABLE} GROUP BY m_day
	) AS d USING m_day
	WHERE h.c != d.c
	ORDER BY m_day DESC`;
}

/** Staging tables left behind by earlier runs. */
export const leftoverStagingQuery = `SELECT name FROM system.tables WHERE database = currentDatabase() AND name LIKE '%${STAGING_INFIX}%' AND startsWith(name, 'shield360_trace_')`;

/**
 * Leftover staging tables old enough that no statement can still be writing
 * to them (older than the statement time cap and a margin).
 */
export function abandonedStaging(names: string[], nowSeconds: number, limits: BackfillLimits): string[] {
	return names.filter((name) => {
		const startedAt = stagingStartedAt(name);
		return startedAt !== null && nowSeconds - startedAt > limits.maxExecutionSeconds + 900;
	});
}

/**
 * Per day, spans in otel_traces and in the target, for [from, to): one pass
 * over the Timestamp column and the (small) target. Days missing on either
 * side come back with 0 there.
 */
export function reconcileQuery(target: "hourly" | "index", from: number, to: number): string {
	const kept =
		target === "hourly"
			? `SELECT toDate(hour) AS d, sum(span_count) AS kept FROM ${ROLLUP_HOURLY_TABLE} WHERE ${rangeWhere("hour", from, to)} GROUP BY d`
			: `SELECT toDate(Timestamp, 'UTC') AS d, count() AS kept FROM ${TRACE_INDEX_TABLE} WHERE ${rangeWhere("Timestamp", from, to)} GROUP BY d`;
	return `SELECT toUInt32(toUnixTimestamp(toDateTime(d, 'UTC'))) AS day_s, toUInt64(raw) AS raw, toUInt64(kept) AS kept FROM (
		SELECT toDate(Timestamp, 'UTC') AS d, count() AS raw FROM ${OTEL_TABLES.traces} WHERE ${rangeWhere("Timestamp", from, to)} GROUP BY d
	) AS r
	FULL OUTER JOIN (${kept}) AS k USING d`;
}

const rangeWhere = (column: string, from: number, to: number) =>
	`${column} >= toDateTime(${from}, 'UTC') AND ${column} < toDateTime(${to}, 'UTC')`;

/**
 * Whether a rebuilt day holds exactly the spans otel_traces has for it. More
 * or fewer is never accepted: fewer means spans arrived during the swap, more
 * means something wrote twice.
 */
export function dayIsWhole(raw: unknown, kept: unknown): boolean {
	const r = Number(raw);
	const k = Number(kept);
	return Number.isFinite(r) && Number.isFinite(k) && k === r;
}

/**
 * Whether a day's partition is about to leave otel_traces. Its parts are
 * dropped whole (ttl_only_drop_parts) once their newest span is older than
 * the TTL, so until the day's end passes the TTL raw still holds the whole
 * day; within the margin before that it may be going part by part, and the
 * day is not rebuilt (a rebuild that races a drop is caught anyway: the
 * counts no longer match).
 */
export function nearExpiry(day: number, nowSeconds: number, retentionSeconds: number | null, limits: Pick<BackfillLimits, "ttlMarginSeconds">): boolean {
	if (retentionSeconds === null) return false;
	return day + DAY_SECONDS + retentionSeconds - limits.ttlMarginSeconds <= nowSeconds;
}

/**
 * Days still to rebuild for one target, newest first: days marked stale, then
 * from the day the view started in (once it has ended) back to the oldest raw
 * day — never one about to leave otel_traces.
 */
export function pendingDays(
	cov: TargetCoverage,
	nowSeconds: number,
	limits: Pick<BackfillLimits, "graceSeconds" | "ttlMarginSeconds">,
	retentionSeconds: number | null = null
): number[] {
	if (cov.liveFrom === null || cov.floorDay === null) return [];
	const ended = (day: number) => day + DAY_SECONDS + limits.graceSeconds <= nowSeconds;
	const eligible = (day: number) => ended(day) && !nearExpiry(day, nowSeconds, retentionSeconds, limits);
	const days = new Set<number>();
	for (const day of Array.from(cov.staleDays.keys())) {
		if (isStale(cov, day) && eligible(day)) days.add(day);
	}
	const firstDay = dayOf(cov.liveFrom - 1);
	for (let day = firstDay; day >= cov.floorDay; day -= DAY_SECONDS) {
		if (isDone(cov, day) || !eligible(day)) continue;
		days.add(day);
	}
	return Array.from(days).sort((a, b) => b - a);
}

/** Whether `target` currently trusts a day (rebuilt, or wholly filled by its view). */
function trusted(cov: TargetCoverage, day: number): boolean {
	if (cov.liveFrom === null) return false;
	return isDone(cov, day) || day >= cov.liveFrom || (cov.floorDay !== null && day < cov.floorDay);
}

export type Run = (query: string, type: "query" | "exec", queryId?: string) => Promise<{ data?: unknown; err?: unknown }>;

export type TenantBackfillResult = {
	databaseConfigId: string;
	skipped?: string;
	days: number;
	months: number;
	mismatched: number;
	/** Held days found not to match otel_traces, marked stale. */
	stale: number;
	error?: string;
};

async function must(run: Run, query: string, type: "query" | "exec" = "exec", queryId?: string) {
	const { data, err } = await run(query, type, queryId);
	if (err) throw new Error(String(err).slice(0, 500));
	return data;
}

const nonce = () => randomBytes(5).toString("hex");

/**
 * Runs a rebuild's statements in order. Before the swap it counts the staging
 * rows: when there are none, the destination partition is dropped instead,
 * since an empty REPLACE PARTITION is refused by recent ClickHouse servers.
 */
export async function runRebuild(run: Run, rebuild: Rebuild, queryId: string): Promise<void> {
	const [create, insert, swap, drop] = rebuild.statements;
	await must(run, create, "exec", queryId);
	await must(run, insert, "exec", queryId);
	const rows = (await must(run, `SELECT count() AS n FROM ${rebuild.staging}`, "query")) as { n?: unknown }[] | undefined;
	await must(run, Number(rows?.[0]?.n) > 0 ? swap : rebuild.emptySwap, "exec", queryId);
	await must(run, drop, "exec", queryId);
}

/** One database's share of a run. */
export async function backfillTenant(
	databaseConfigId: string,
	run: Run,
	opts: { limits: BackfillLimits; now: number; deadline: number; retentionSeconds?: number | null }
): Promise<TenantBackfillResult> {
	const result: TenantBackfillResult = { databaseConfigId, days: 0, months: 0, mismatched: 0, stale: 0 };
	const { limits } = opts;
	const nowSeconds = Math.floor(opts.now / 1000);
	const today = dayOf(nowSeconds);
	const retentionSeconds = opts.retentionSeconds === undefined ? 730 * HOUR_SECONDS : opts.retentionSeconds;

	const stateRows = await run(coverageQuery(ROLLUP_STATE_TABLE), "query");
	if (stateRows.err || !Array.isArray(stateRows.data)) return { ...result, skipped: "not-installed" };
	const coverage = coverageFromRows(
		stateRows.data as never[],
		expiredBeforeFor(retentionSeconds === null ? null : retentionSeconds * 1000, opts.now)
	);
	if (coverage.hourly.liveFrom === null && coverage.index.liveFrom === null && coverage.release.liveFrom === null) return { ...result, skipped: "not-installed" };

	// Staging tables an earlier run abandoned.
	const leftovers = ((await must(run, leftoverStagingQuery, "query")) as { name?: string }[]).map((r) => String(r.name || ""));
	for (const name of abandonedStaging(leftovers, nowSeconds, limits)) await must(run, `DROP TABLE IF EXISTS ${name} SYNC`);

	// The oldest raw day, once: everything before it has nothing to rebuild.
	for (const [key, target] of [
		["hourly", ROLLUP_TARGETS.hourly],
		["index", ROLLUP_TARGETS.index],
		["release", ROLLUP_TARGETS.release],
	] as const) {
		if (coverage[key].liveFrom === null || coverage[key].floorDay !== null) continue;
		const rows = (await must(
			run,
			`SELECT toUInt32(toUnixTimestamp(min(Timestamp))) AS first, count() AS n FROM ${OTEL_TABLES.traces}`,
			"query"
		)) as { first?: unknown; n?: unknown }[];
		const any = Number(rows?.[0]?.n || 0) > 0;
		let floor = any ? dayOf(Number(rows[0].first)) : dayOf(coverage[key].liveFrom!);
		// SHIELD: the release table is rebuilt for the Releases page's look-back only.
		if (key === "release") floor = Math.max(floor, today - RELEASE_BACKFILL_DAYS * DAY_SECONDS);
		await must(run, stateInsert(ROLLUP_STATE_TABLE, target, "floor", 0, floor));
		coverage[key].floorDay = floor;
	}

	// Hourly: count every trusted day still in otel_traces against it; mark the
	// ones that differ stale, so reads stop trusting them now.
	const reconciled = (stateRows.data as { target?: unknown; kind?: unknown; last_value?: unknown }[]).find(
		(r) => r.target === ROLLUP_TARGETS.hourly && r.kind === "reconciled"
	);
	if (!reconciled || nowSeconds - Number(reconciled.last_value) >= limits.reconcileEverySeconds) {
		const lastEnded = dayOf(nowSeconds - limits.graceSeconds) - DAY_SECONDS;
		for (const [key, target] of [
			["hourly", ROLLUP_TARGETS.hourly],
			["index", ROLLUP_TARGETS.index],
		] as const) {
			const cov = coverage[key];
			if (cov.liveFrom === null) continue;
			let from = cov.floorDay ?? lastEnded;
			while (nearExpiry(from, nowSeconds, retentionSeconds, limits)) from += DAY_SECONDS;
			if (from > lastEnded) continue;
			const rows = (await must(run, reconcileQuery(key, from, lastEnded + DAY_SECONDS), "query")) as { day_s?: unknown; raw?: unknown; kept?: unknown }[];
			for (const row of rows || []) {
				const day = Number(row.day_s);
				if (!Number.isFinite(day) || day < from || day > lastEnded) continue;
				if (dayIsWhole(row.raw, row.kept) || !trusted(cov, day)) continue;
				await must(run, stateInsert(ROLLUP_STATE_TABLE, target, "stale", day, nowSeconds));
				cov.staleDays.set(day, nowSeconds);
				result.stale += 1;
			}
		}
		await must(run, stateInsert(ROLLUP_STATE_TABLE, ROLLUP_TARGETS.hourly, "reconciled", 0, nowSeconds));
		if (result.stale) clearCoverageCache(databaseConfigId);
	}

	// Rebuild a day, check it, bring the daily table along, and only then say
	// the day is held — so no read sees one without the other.
	const rebuildDay = async (key: DayTarget, day: number): Promise<boolean> => {
		let matched = false;
		for (let attempt = 0; attempt < 2 && !matched; attempt += 1) {
			const rebuild = rebuildDayStatements(key, day, limits, { startedAt: Math.floor(Date.now() / 1000), nonce: nonce() });
			const queryId = `s360_rollup_${key}_${dayPartitionId(day)}_${nonce()}`;
			try {
				await runRebuild(run, rebuild, queryId);
			} finally {
				await run(`DROP TABLE IF EXISTS ${rebuild.staging} SYNC`, "exec");
			}
			const counts = (await must(run, verifyDayQuery(key, day), "query")) as { raw?: unknown; kept?: unknown }[];
			matched = dayIsWhole(counts?.[0]?.raw, counts?.[0]?.kept);
		}
		if (!matched) return false;
		if (key === "hourly" && day < today) await rebuildMonth(day);
		return true;
	};
	const rebuildMonth = async (month: number) => {
		const rebuild = rebuildMonthStatements(month, today, limits, { startedAt: Math.floor(Date.now() / 1000), nonce: nonce() });
		try {
			await runRebuild(run, rebuild, `s360_rollup_daily_${monthPartitionId(month)}_${nonce()}`);
		} finally {
			await run(`DROP TABLE IF EXISTS ${rebuild.staging} SYNC`, "exec");
		}
	};

	// SHIELD: release last, so the shared rollups keep their place in the budget.
	for (const key of ["hourly", "index", "release"] as const) {
		const target = ROLLUP_TARGETS[key];
		const days = pendingDays(coverage[key], nowSeconds, limits, retentionSeconds).slice(0, limits.daysPerRun);
		for (const day of days) {
			if (Date.now() > opts.deadline) return result;
			if (!(await rebuildDay(key, day))) {
				result.mismatched += 1;
				continue;
			}
			await must(run, stateInsert(ROLLUP_STATE_TABLE, target, "done", day, Math.floor(Date.now() / 1000)));
			coverage[key].doneDays.set(day, nowSeconds);
			result.days += 1;
		}
	}

	// The daily table: months that no longer add up, then how far it holds.
	if (Date.now() <= opts.deadline) {
		const stale = (await must(run, staleMonthsQuery(today), "query")) as { month_s?: unknown }[];
		const months = (stale || []).map((row) => Number(row.month_s)).filter(Number.isFinite);
		for (const month of months.slice(0, limits.monthsPerRun)) {
			if (Date.now() > opts.deadline) return result;
			await rebuildMonth(month);
			result.months += 1;
		}
		if (months.length <= limits.monthsPerRun) {
			await must(run, stateInsert(ROLLUP_STATE_TABLE, ROLLUP_TARGETS.daily, "through", 0, today));
		}
	}
	return result;
}

/**
 * A client for background statements: the tenant's background login (or, for
 * the platform's own database, its own login), with a request timeout longer
 * than any statement's time cap, so the client never gives up on a statement
 * the server is still running.
 */
export function backgroundClientOptions(config: ManagedConfig & { password?: string | null; query?: string | null }, limits: BackfillLimits) {
	return {
		url: constructURL(config.host, String(config.port)),
		username: config.username,
		password: openDatabaseConfigPassword(config.password ?? ""),
		database: config.database,
		http_headers: parseQueryStringToObject(config.query || ""),
		// Longer than any statement may run, so the client never abandons one
		// the server is still working on.
		request_timeout: (limits.maxExecutionSeconds + 120) * 1000,
	};
}

async function backgroundRun(config: ManagedConfig & { password?: string | null; query?: string | null }, limits: BackfillLimits): Promise<{ run: Run; close: () => Promise<void> }> {
	const client: ClickHouseClient = createClient(backgroundClientOptions(config, limits));
	const run: Run = async (query, type, queryId) => {
		try {
			if (type === "exec") {
				await client.command({ query, ...(queryId ? { query_id: `${queryId}_${nonce()}` } : {}), clickhouse_settings: { wait_end_of_query: 1 } });
				return { err: null, data: {} };
			}
			const result = await client.query({ query, format: "JSONEachRow" });
			return { err: null, data: await result.json() };
		} catch (err) {
			return { err: err instanceof Error ? err.message : String(err), data: [] };
		}
	};
	return { run, close: () => client.close() };
}

export type BackfillSummary = {
	ran: boolean;
	reason?: string;
	heldBy?: string | null;
	tenants: TenantBackfillResult[];
};

/** The scheduled job: every managed database, a bounded share each, once across the fleet. */
export async function runTraceRollupBackfill(now = Date.now(), limits = backfillLimits()): Promise<BackfillSummary> {
	if (!rollupBackfillEnabled()) return { ran: false, reason: "disabled", tenants: [] };
	const outcome = await withLease(BACKFILL_LEASE, LEASE_TTL_MS, async () => {
		const deadline = now + limits.budgetMs;
		const configs = await prisma.databaseConfig.findMany({ orderBy: { createdAt: "asc" } });
		// Start somewhere different each run, so a budget spent on the first
		// databases does not leave the last ones waiting for ever.
		const offset = configs.length ? Math.floor(now / LEASE_TTL_MS) % configs.length : 0;
		const ordered = [...configs.slice(offset), ...configs.slice(0, offset)];
		const tenants: TenantBackfillResult[] = [];
		const skip = (id: string, skipped: string) => tenants.push({ databaseConfigId: id, skipped, days: 0, months: 0, mismatched: 0, stale: 0 });
		for (const config of ordered) {
			if (Date.now() > deadline) break;
			const kind = platformManagedKind(config as ManagedConfig);
			if (!kind) {
				skip(config.id, "customer-owned");
				continue;
			}
			// Only databases whose traces table is the one the views watch.
			const tracesTable = await resolveTracesTableRef(config.id).catch(() => "");
			if (!tracesTable || !rollupTablesFor(tracesTable)) {
				skip(config.id, "custom-traces-table");
				continue;
			}
			// A provisioned tenant's work runs on its background login, never on
			// the login (and quota) ingest uses.
			const login = kind === "tenant" ? await backgroundConfigFor(config) : config;
			if (!login) {
				skip(config.id, "no-background-login");
				continue;
			}
			const retention = (await rawRetentionMs(config.id).catch(() => null))?.traces;
			const { run, close } = await backgroundRun(login as ManagedConfig, limits);
			try {
				const result = await backfillTenant(config.id, run, {
					limits,
					now,
					deadline,
					retentionSeconds: retention === undefined ? undefined : retention === null ? null : Math.floor(retention / 1000),
				});
				tenants.push(result);
				if (result.days || result.months || result.stale) clearCoverageCache(config.id);
			} catch (err) {
				const error = (err instanceof Error ? err.message : String(err)).slice(0, 500);
				consoleLog(`Trace rollup backfill failed for ${config.id}: ${error}`);
				tenants.push({ databaseConfigId: config.id, days: 0, months: 0, mismatched: 0, stale: 0, error });
			} finally {
				await close().catch(() => undefined);
			}
		}
		return tenants;
	});
	if (!outcome.ran) return { ran: false, heldBy: outcome.heldBy, tenants: [] };
	return { ran: true, tenants: outcome.result };
}

/**
 * Forget what a database's rollups and index are trusted to hold and start
 * again from now: for after a restore from backup, or whenever an operator
 * doubts them. Reads fall back to otel_traces at once; the views keep
 * filling; the backfill rebuilds every day still in otel_traces.
 */
export async function resetTraceRollupCoverage(run: Run, nowSeconds = Math.floor(Date.now() / 1000)): Promise<void> {
	await must(run, `DELETE FROM ${ROLLUP_STATE_TABLE} WHERE 1 = 1`);
	const liveFrom = Math.ceil((nowSeconds + 1) / HOUR_SECONDS) * HOUR_SECONDS;
	for (const target of [ROLLUP_TARGETS.hourly, ROLLUP_TARGETS.index]) {
		await must(run, stateInsert(ROLLUP_STATE_TABLE, target, "live", liveFrom, liveFrom));
	}
	// SHIELD: the release table only where it was installed (its view may be switched off).
	const exists = (await run(`EXISTS TABLE ${RELEASE_ROLLUP_TABLE}`, "query")) as { data?: unknown };
	if (Number((exists.data as { result?: unknown }[] | undefined)?.[0]?.result ?? 0) === 1) {
		await must(run, stateInsert(ROLLUP_STATE_TABLE, ROLLUP_TARGETS.release, "live", liveFrom, liveFrom));
	}
}

/** resetTraceRollupCoverage for one managed database, on its own login. */
export async function resetTraceRollupCoverageFor(databaseConfigId: string): Promise<{ ok: boolean; reason?: string }> {
	const config = await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId } });
	if (!config) return { ok: false, reason: "not-found" };
	if (!platformManagedKind(config as ManagedConfig)) return { ok: false, reason: "customer-owned" };
	const { run, close } = await backgroundRun(config as ManagedConfig, backfillLimits());
	try {
		await resetTraceRollupCoverage(run);
		clearCoverageCache(databaseConfigId);
		return { ok: true };
	} finally {
		await close().catch(() => undefined);
	}
}
