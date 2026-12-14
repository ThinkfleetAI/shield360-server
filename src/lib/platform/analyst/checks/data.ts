import prisma from "@/lib/prisma";
import { dataCollector } from "@/lib/platform/common";
import { AI_APPS } from "@/lib/platform/collector/ai-catalog";
import { ch, num, readCollector } from "@/lib/platform/collector/queries";
import { quote } from "@/lib/platform/collector/subject";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { VENDOR_COSTS_TABLE, VENDOR_SEATS_TABLE } from "@/lib/platform/spend/table-details";
import { USAGE_BILLED_SOURCES } from "@/lib/platform/spend/types";
import type { CheckWindow } from "./types";

// What the checks read. Every collector query goes through readCollector,
// which refuses one without the tenant's predicate; the vendor tables are read
// through `readVendor`, which does the same. Windows are the caller's, made
// here from dates, never from a request; names a person chose are quoted.
// Each query is bounded by a LIMIT.

const str = (value: unknown) => (value === null || value === undefined || value === "\\N" ? "" : String(value));

/** Bounds on what one query may return. */
export const ROW_LIMITS = { daily: 20_000, groups: 5_000, collectors: 2_000, seats: 5_000 } as const;

const range = (tenantId: string, column: string, window: CheckWindow) =>
	`${tenantPredicate(tenantId)} AND ${column} >= ${ch(window.start)} AND ${column} <= ${ch(window.end)}`;

/** A query against the spend connectors' tables, refused without the tenant predicate. */
export async function readVendor<T>(query: string, tenantId: string): Promise<T[]> {
	if (!query.includes(tenantPredicate(tenantId))) throw new Error("A check query was about to run without its tenant filter.");
	const { data, err } = await dataCollector({ query }, "query", tenantId);
	if (err) {
		// A tenant without the connectors' tables has no connector: nothing to compare.
		if (/UNKNOWN_TABLE|doesn't exist|does not exist/i.test(String(err))) return [];
		throw new Error("A spend connector query failed.");
	}
	return (Array.isArray(data) ? data : []) as T[];
}

// ------------------------------------------------------------ activity time

export type DailyTime = { day: string; userName: string; hostName: string; name: string; seconds: number };

/** Time on AI websites per person, machine, service and UTC day. */
export async function siteTimeByDay(tenantId: string, window: CheckWindow): Promise<DailyTime[]> {
	const rows = await readCollector<Record<string, unknown>>(
		`SELECT toString(toDate(timestamp)) AS day, user_name, host_name, service AS name, sum(seconds) AS seconds
		FROM ${COLLECTOR_TABLES.siteActivity} FINAL
		WHERE ${range(tenantId, "timestamp", window)} AND service != ''
		GROUP BY day, user_name, host_name, name
		LIMIT ${ROW_LIMITS.daily}`,
		tenantId
	);
	return rows.map((r) => ({ day: str(r.day), userName: str(r.user_name), hostName: str(r.host_name), name: str(r.name), seconds: num(r.seconds) }));
}

/** Time in AI desktop applications per person, machine, app and UTC day. */
export async function aiAppTimeByDay(tenantId: string, window: CheckWindow): Promise<DailyTime[]> {
	const apps = Object.keys(AI_APPS).map(quote).join(", ");
	const rows = await readCollector<Record<string, unknown>>(
		`SELECT toString(toDate(timestamp)) AS day, user_name, host_name, app_name AS name, sum(seconds) AS seconds
		FROM ${COLLECTOR_TABLES.appActivity} FINAL
		WHERE ${range(tenantId, "timestamp", window)} AND app_name IN (${apps})
		GROUP BY day, user_name, host_name, name
		LIMIT ${ROW_LIMITS.daily}`,
		tenantId
	);
	return rows.map((r) => ({ day: str(r.day), userName: str(r.user_name), hostName: str(r.host_name), name: str(r.name), seconds: num(r.seconds) }));
}

export type DailyTotal = { day: string; userName: string; hostName: string; seconds: number };

/** Focused-application time per person, machine and UTC day, all applications: the machine's own active time. */
export async function activeTimeByDay(tenantId: string, window: CheckWindow): Promise<DailyTotal[]> {
	const rows = await readCollector<Record<string, unknown>>(
		`SELECT toString(toDate(timestamp)) AS day, user_name, host_name, sum(seconds) AS seconds
		FROM ${COLLECTOR_TABLES.appActivity} FINAL
		WHERE ${range(tenantId, "timestamp", window)}
		GROUP BY day, user_name, host_name
		LIMIT ${ROW_LIMITS.daily}`,
		tenantId
	);
	return rows.map((r) => ({ day: str(r.day), userName: str(r.user_name), hostName: str(r.host_name), seconds: num(r.seconds) }));
}

// ------------------------------------------------------------- the machines

export type EnrolmentGroup = {
	hostName: string;
	userName: string;
	mode: string;
	collectorIds: string[];
	/** Days on which two or more of the ids checked in. */
	overlapDays: number;
};

/** Collector ids per host, person and mode that checked in during the window, and on how many days they overlapped. */
export async function enrolmentsByMachine(tenantId: string, window: CheckWindow): Promise<EnrolmentGroup[]> {
	const rows = await readCollector<Record<string, unknown>>(
		`SELECT host_name, user_name, mode,
			arrayDistinct(arrayFlatten(groupArray(ids))) AS collector_ids,
			countIf(length(ids) >= 2) AS overlap_days
		FROM (
			SELECT host_name, user_name, mode, toDate(timestamp) AS day, groupUniqArray(20)(collector_id) AS ids
			FROM ${COLLECTOR_TABLES.heartbeats}
			WHERE ${range(tenantId, "timestamp", window)} AND host_name != ''
			GROUP BY host_name, user_name, mode, day
		)
		GROUP BY host_name, user_name, mode
		HAVING length(collector_ids) >= 2
		LIMIT ${ROW_LIMITS.collectors}`,
		tenantId
	);
	return rows.map((r) => ({
		hostName: str(r.host_name),
		userName: str(r.user_name),
		mode: str(r.mode),
		collectorIds: Array.isArray(r.collector_ids) ? r.collector_ids.map(str).filter(Boolean) : [],
		overlapDays: num(r.overlap_days),
	}));
}

export type EnrolledDevice = { hostname: string; username: string; kind: string; lastSeenAt: Date | null; enrolledAt: Date };

/** Enrolled, unrevoked devices seen in the window. */
export async function activeDevices(tenantId: string, window: CheckWindow): Promise<EnrolledDevice[]> {
	const rows = await prisma.collectorDevice.findMany({
		where: { databaseConfigId: tenantId, revokedAt: null, lastSeenAt: { gte: window.start } },
		select: { hostname: true, username: true, kind: true, lastSeenAt: true, enrolledAt: true },
		take: ROW_LIMITS.seats,
	});
	return rows.map((d) => ({ hostname: d.hostname, username: d.username, kind: d.kind, lastSeenAt: d.lastSeenAt, enrolledAt: d.enrolledAt }));
}

export type ClockSkew = { collectorId: string; hostName: string; userName: string; aheadSeconds: number; behindSeconds: number; heartbeats: number };

/** How far each collector's own clock was from the platform's, from heartbeats received in the window. */
export async function clockSkewByCollector(tenantId: string, window: CheckWindow): Promise<ClockSkew[]> {
	const rows = await readCollector<Record<string, unknown>>(
		`SELECT collector_id, any(host_name) AS host_name, any(user_name) AS user_name,
			max(dateDiff('second', ingested_at, timestamp)) AS ahead,
			max(dateDiff('second', timestamp, ingested_at)) AS behind,
			count() AS heartbeats
		FROM ${COLLECTOR_TABLES.heartbeats}
		WHERE ${range(tenantId, "ingested_at", window)} AND collector_id != ''
		GROUP BY collector_id
		LIMIT ${ROW_LIMITS.collectors}`,
		tenantId
	);
	return rows.map((r) => ({
		collectorId: str(r.collector_id),
		hostName: str(r.host_name),
		userName: str(r.user_name),
		aheadSeconds: num(r.ahead),
		behindSeconds: num(r.behind),
		heartbeats: num(r.heartbeats),
	}));
}

export type CollectorFeed = { collectorId: string; hostName: string; userName: string; heartbeatDays: number; lastHeartbeat: string; dataRows: number };

/** For each collector (the endpoint agent, not the proxy) that checked in: on how many days, and how many data rows it sent. */
export async function collectorFeeds(tenantId: string, window: CheckWindow): Promise<CollectorFeed[]> {
	const data = (table: string, column: string) =>
		`SELECT collector_id, count() AS n FROM ${table} WHERE ${range(tenantId, column, window)} GROUP BY collector_id`;
	const rows = await readCollector<Record<string, unknown>>(
		`SELECT h.collector_id AS collector_id, h.host_name AS host_name, h.user_name AS user_name,
			h.days AS heartbeat_days, h.last AS last_heartbeat, ifNull(d.n, 0) AS data_rows
		FROM (
			SELECT collector_id, any(host_name) AS host_name, any(user_name) AS user_name,
				uniqExact(toDate(timestamp)) AS days, toString(max(timestamp)) AS last
			FROM ${COLLECTOR_TABLES.heartbeats}
			WHERE ${range(tenantId, "timestamp", window)} AND collector_id != '' AND mode IN ('watch', 'run', '')
			GROUP BY collector_id
		) AS h
		LEFT JOIN (
			SELECT collector_id, sum(n) AS n FROM (
				${data(COLLECTOR_TABLES.usage, "timestamp")}
				UNION ALL ${data(COLLECTOR_TABLES.appActivity, "timestamp")}
				UNION ALL ${data(COLLECTOR_TABLES.siteActivity, "timestamp")}
				UNION ALL ${data(COLLECTOR_TABLES.machineStates, "started_at")}
			) GROUP BY collector_id
		) AS d ON d.collector_id = h.collector_id
		LIMIT ${ROW_LIMITS.collectors}`,
		tenantId
	);
	return rows.map((r) => ({
		collectorId: str(r.collector_id),
		hostName: str(r.host_name),
		userName: str(r.user_name),
		heartbeatDays: num(r.heartbeat_days),
		lastHeartbeat: str(r.last_heartbeat),
		dataRows: num(r.data_rows),
	}));
}

// ------------------------------------------------------------------ usage

export type UsageSplit = {
	tool: string;
	model: string;
	userName: string;
	authType: string;
	plan: string;
	overageEnabled: boolean;
	responses: number;
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	/** Requests small enough for a lighter model: few tokens in, few out. */
	small: { responses: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };
};

/** A "small" request: at most this many tokens in (cached or not) and out. */
export const SMALL_REQUEST = { input: 4_000, output: 500 } as const;

/** Usage per tool, model, person, auth and plan — what decides price and who pays — with the small requests counted apart. */
export async function usageSplit(tenantId: string, window: CheckWindow): Promise<UsageSplit[]> {
	const small = `(input_tokens + cache_read_tokens + cache_write_tokens) <= ${SMALL_REQUEST.input} AND output_tokens <= ${SMALL_REQUEST.output}`;
	// The sums are not aliased to their columns' names: ClickHouse resolves a
	// column in `small` to a SELECT alias of the same name, which would put
	// sum() inside sumIf() and fail the query (ILLEGAL_AGGREGATION).
	const rows = await readCollector<Record<string, unknown>>(
		`SELECT tool, model, user_name, auth_type, plan, max(overage_enabled) AS overage,
			count() AS responses, sum(input_tokens) AS total_input, sum(output_tokens) AS total_output,
			sum(cache_read_tokens) AS total_cache_read, sum(cache_write_tokens) AS total_cache_write,
			countIf(${small}) AS small_responses, sumIf(input_tokens, ${small}) AS small_input,
			sumIf(output_tokens, ${small}) AS small_output, sumIf(cache_read_tokens, ${small}) AS small_cache_read,
			sumIf(cache_write_tokens, ${small}) AS small_cache_write
		FROM ${COLLECTOR_TABLES.usage} FINAL
		WHERE ${range(tenantId, "timestamp", window)}
		GROUP BY tool, model, user_name, auth_type, plan
		LIMIT ${ROW_LIMITS.groups}`,
		tenantId
	);
	return rows.map((r) => ({
		tool: str(r.tool),
		model: str(r.model),
		userName: str(r.user_name),
		authType: str(r.auth_type),
		plan: str(r.plan),
		overageEnabled: num(r.overage) > 0,
		responses: num(r.responses),
		inputTokens: num(r.total_input),
		outputTokens: num(r.total_output),
		cacheReadTokens: num(r.total_cache_read),
		cacheWriteTokens: num(r.total_cache_write),
		small: {
			responses: num(r.small_responses),
			inputTokens: num(r.small_input),
			outputTokens: num(r.small_output),
			cacheReadTokens: num(r.small_cache_read),
			cacheWriteTokens: num(r.small_cache_write),
		},
	}));
}

export type RepeatedUsage = {
	tool: string;
	model: string;
	userName: string;
	authType: string;
	plan: string;
	/** Requests beyond the first of each identical set. */
	repeats: number;
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
};

/**
 * Requests repeated within the same minute on the same machine with exactly
 * the same token counts in and out: retries and agent loops. Every repeat
 * beyond the first is counted, with its tokens.
 */
export async function repeatedUsage(tenantId: string, window: CheckWindow): Promise<RepeatedUsage[]> {
	const rows = await readCollector<Record<string, unknown>>(
		`SELECT tool, model, user_name, auth_type, plan, sum(c - 1) AS repeats,
			sum((c - 1) * input_tokens) AS input_tokens, sum((c - 1) * output_tokens) AS output_tokens,
			sum((c - 1) * cache_read_tokens) AS cache_read_tokens, sum((c - 1) * cache_write_tokens) AS cache_write_tokens
		FROM (
			SELECT tool, model, user_name, auth_type, plan, collector_id, input_tokens, output_tokens,
				cache_read_tokens, cache_write_tokens, toStartOfMinute(timestamp) AS minute, count() AS c
			FROM ${COLLECTOR_TABLES.usage} FINAL
			WHERE ${range(tenantId, "timestamp", window)} AND input_tokens > 0
			GROUP BY tool, model, user_name, auth_type, plan, collector_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, minute
			HAVING c > 1
		)
		GROUP BY tool, model, user_name, auth_type, plan
		LIMIT ${ROW_LIMITS.groups}`,
		tenantId
	);
	return rows.map((r) => ({
		tool: str(r.tool),
		model: str(r.model),
		userName: str(r.user_name),
		authType: str(r.auth_type),
		plan: str(r.plan),
		repeats: num(r.repeats),
		inputTokens: num(r.input_tokens),
		outputTokens: num(r.output_tokens),
		cacheReadTokens: num(r.cache_read_tokens),
		cacheWriteTokens: num(r.cache_write_tokens),
	}));
}

export type ActivityDays = { userName: string; source: "usage" | "site" | "app"; name: string; days: string[] };

/** The UTC days each person used each tool, AI website and AI app in the window. */
export async function activityDays(tenantId: string, window: CheckWindow): Promise<ActivityDays[]> {
	const apps = Object.keys(AI_APPS).map(quote).join(", ");
	const select = (table: string, name: string, extra = "") =>
		`SELECT user_name, ${name} AS name, groupUniqArray(62)(toString(toDate(timestamp))) AS days
		FROM ${table} FINAL
		WHERE ${range(tenantId, "timestamp", window)} AND user_name != '' AND ${name} != '' ${extra}
		GROUP BY user_name, name
		LIMIT ${ROW_LIMITS.groups}`;
	const [usage, site, app] = await Promise.all([
		readCollector<Record<string, unknown>>(select(COLLECTOR_TABLES.usage, "tool"), tenantId),
		readCollector<Record<string, unknown>>(select(COLLECTOR_TABLES.siteActivity, "service"), tenantId),
		readCollector<Record<string, unknown>>(select(COLLECTOR_TABLES.appActivity, "app_name", `AND app_name IN (${apps})`), tenantId),
	]);
	const map = (rows: Record<string, unknown>[], source: ActivityDays["source"]) =>
		rows.map((r) => ({ userName: str(r.user_name), source, name: str(r.name), days: Array.isArray(r.days) ? r.days.map(str) : [] }));
	return [...map(usage, "usage"), ...map(site, "site"), ...map(app, "app")];
}

// ------------------------------------------------------- spend connectors

/** What the vendors billed for API use by the token over the window, per connector source. */
export async function vendorApiBills(tenantId: string, window: CheckWindow): Promise<{ source: string; amount: number; currency: string }[]> {
	const day = (d: Date) => d.toISOString().slice(0, 10);
	const rows = await readVendor<Record<string, unknown>>(
		`SELECT source, any(currency) AS currency, sum(amount) AS amount
		FROM ${VENDOR_COSTS_TABLE} FINAL
		WHERE ${tenantPredicate(tenantId)} AND ${USAGE_BILLED_SOURCES} AND day >= '${day(window.start)}' AND day <= '${day(window.end)}'
		GROUP BY source
		LIMIT 100`,
		tenantId
	);
	return rows.map((r) => ({ source: str(r.source), amount: num(r.amount), currency: str(r.currency) || "USD" }));
}

/**
 * The vendor a billing connector's rows belong to: the same reading as the
 * reconciliation (spend/reconcile.ts), kept here so the checks need not load
 * the reconciliation and everything it reads.
 */
export function vendorOfBillSource(source: string): string {
	const s = source.toLowerCase();
	if (s.startsWith("openai")) return "openai";
	if (s.startsWith("anthropic")) return "anthropic";
	if (s.startsWith("azure")) return "azure";
	if (s.startsWith("aws")) return "aws";
	if (s.includes("google") || s.includes("gemini") || s.includes("vertex")) return "google";
	return "other";
}

export type VendorSeat = { product: string; user: string; lastActiveAt: string | null };

/** Seats the spend connectors know about, with the vendor's own last-active time. */
export async function vendorSeats(tenantId: string): Promise<VendorSeat[]> {
	const rows = await readVendor<Record<string, unknown>>(
		`SELECT product, user, toString(last_active_at) AS last_active
		FROM ${VENDOR_SEATS_TABLE} FINAL
		WHERE ${tenantPredicate(tenantId)}
		LIMIT ${ROW_LIMITS.seats}`,
		tenantId
	);
	return rows.map((r) => ({ product: str(r.product), user: str(r.user), lastActiveAt: str(r.last_active) || null }));
}

/** The vendor a connector's seat product belongs to, in the subscription catalog's terms. */
export function vendorOfSeatProduct(product: string): string {
	const p = product.toLowerCase();
	if (p.startsWith("copilot") || p.includes("github")) return "github";
	if (p.startsWith("cursor")) return "cursor";
	if (p.startsWith("chatgpt") || p.startsWith("openai")) return "openai";
	if (p.startsWith("claude") || p.startsWith("anthropic")) return "anthropic";
	if (p.includes("gemini") || p.includes("google")) return "google";
	if (p.includes("windsurf") || p.includes("codeium")) return "codeium";
	return "other";
}

// ------------------------------------------------------------- subscriptions

export type HeldSubscription = {
	id: string;
	name: string;
	vendor: string;
	plan: string;
	currency: string;
	seatCostMonthly: number;
	seatsPurchased: number;
	managedBy: string | null;
	matchTools: string[];
	matchPlans: string[];
	seats: { userName: string; assignedAt: Date }[];
};

const csv = (value: string) =>
	(value || "")
		.split(",")
		.map((v) => v.trim().toLowerCase())
		.filter(Boolean);

/** The tenant's subscriptions and their held seats, with when each seat was assigned. */
export async function heldSubscriptions(tenantId: string): Promise<HeldSubscription[]> {
	const rows = await prisma.subscription.findMany({
		where: { databaseConfigId: tenantId },
		include: { seats: { where: { releasedAt: null }, select: { userName: true, assignedAt: true } } },
		take: 500,
	});
	return rows.map((row) => ({
		id: row.id,
		name: row.name,
		vendor: row.vendor,
		plan: row.plan,
		currency: row.currency,
		seatCostMonthly: row.seatCostMonthly,
		seatsPurchased: row.seatsPurchased,
		managedBy: row.managedBy ?? null,
		matchTools: csv(row.matchTools),
		matchPlans: csv(row.matchPlans),
		seats: row.seats.map((s) => ({ userName: s.userName, assignedAt: s.assignedAt })),
	}));
}
