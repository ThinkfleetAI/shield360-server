import { intelligenceDataCollector } from "@/lib/platform/common";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { Subject, subjectWhere } from "@/lib/platform/collector/subject";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { isValidTimeZone } from "@/lib/timezone";

// Reads over the endpoint-collector tables.
//
// Every table is a ReplacingMergeTree the collector may write to more than
// once, so reads use FINAL. Timestamps are formatted here and never taken from
// the request as SQL, so nothing user-supplied reaches a query.
//
// Every query is scoped to one tenant, and that is checked rather than
// trusted: `read` refuses a query whose text does not carry the tenant's
// predicate. A new query that forgets it fails immediately and loudly instead
// of quietly returning every tenant that shares the table.

export type Window = { start: Date; end: Date };

const MAX_WINDOW_DAYS = 400;
const DEFAULT_WINDOW_DAYS = 7;

function asDate(value: unknown): Date | null {
	if (value === undefined || value === null || value === "") return null;
	const date = new Date(value as string | number | Date);
	return Number.isNaN(date.getTime()) ? null : date;
}

/** Resolves the requested window, defaulting to the last seven days. */
export function parseWindow(body: unknown): [string | null, Window | null] {
	const limit = (body as { timeLimit?: { start?: unknown; end?: unknown } })?.timeLimit;
	const end = asDate(limit?.end) ?? new Date();
	const start = asDate(limit?.start) ?? new Date(end.getTime() - DEFAULT_WINDOW_DAYS * 86400000);
	if (start >= end) return ["The time range starts after it ends.", null];
	if (end.getTime() - start.getTime() > MAX_WINDOW_DAYS * 86400000) {
		return [`The time range cannot be longer than ${MAX_WINDOW_DAYS} days.`, null];
	}
	return [null, { start, end }];
}

/** ClickHouse literal for a date we produced ourselves. */
export function ch(date: Date) {
	return `parseDateTimeBestEffort('${date.toISOString().slice(0, 19).replace("T", " ")}')`;
}

/** The window immediately before this one, for period-over-period deltas. */
function previous({ start, end }: Window): Window {
	const span = end.getTime() - start.getTime();
	return { start: new Date(start.getTime() - span), end: start };
}

/**
 * A time column grouped into buckets and labelled, both in `zone`, so a daily
 * bar is the reader's day. The zone is checked here as well as at the edge
 * because it is written into the query.
 */
export function bucketExpression(column: string, interval: string, label: string, zone = "UTC") {
	if (!isValidTimeZone(zone)) throw new Error("A collector query was given an unknown timezone.");
	return `formatDateTime(toStartOfInterval(${column}, INTERVAL ${interval}, '${zone}'), '${label}', '${zone}')`;
}

export function bucketOf({ start, end }: Window) {
	const hours = (end.getTime() - start.getTime()) / 3600000;
	if (hours <= 49) return { interval: "1 hour", label: "%m/%d %H:00" };
	if (hours <= 24 * 60) return { interval: "1 day", label: "%Y/%m/%d" };
	return { interval: "1 week", label: "%Y/%m/%d" };
}

/**
 * Runs a collector query, refusing one that is not scoped to a tenant.
 *
 * Exported so that everything reading these tables — spend, breakdowns,
 * drill-downs — goes through the same check rather than each remembering to
 * add the predicate.
 */
export async function readCollector<T>(query: string, tenantId: string): Promise<T[]> {
	if (!query.includes(tenantPredicate(tenantId))) {
		throw new Error(
			"A collector query was about to run without its tenant filter."
		);
	}
	const { data, err } = await intelligenceDataCollector({ query }, "query", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse query failed");
	return (data || []) as T[];
}

const read = readCollector;

export function num(value: unknown): number {
	const n = Number(value);
	return Number.isFinite(n) ? n : 0;
}

export type VisibilitySummary = {
	machines: number;
	previous_machines: number;
	developers: number;
	previous_developers: number;
	responses: number;
	previous_responses: number;
	output_tokens: number;
	previous_output_tokens: number;
	cache_read_tokens: number;
	previous_cache_read_tokens: number;
	lines_added: number;
	previous_lines_added: number;
	app_hours: number;
	previous_app_hours: number;
};

/** Headline numbers for the window, each with the previous period beside it. */
export async function getVisibilitySummary(
	window: Window,
	tenantId: string,
	subject: Subject = {}
): Promise<VisibilitySummary> {
	const prev = previous(window);
	const scope = `${tenantPredicate(tenantId)} ${subjectWhere(subject)}`;
	// Aliases are prefixed. An alias that repeats the column name it reads is
	// resolved inside the aggregate by ClickHouse, which then rejects the query
	// as an aggregate within an aggregate.
	const inWindow = (column: string) => `${column} >= ${ch(window.start)}`;
	const inPrevious = (column: string) =>
		`${column} >= ${ch(prev.start)} AND ${column} < ${ch(window.start)}`;

	const usage = `
		SELECT
			countIf(${inWindow("timestamp")}) AS cur_responses,
			countIf(${inPrevious("timestamp")}) AS prev_responses,
			sumIf(output_tokens, ${inWindow("timestamp")}) AS cur_output_tokens,
			sumIf(output_tokens, ${inPrevious("timestamp")}) AS prev_output_tokens,
			sumIf(cache_read_tokens, ${inWindow("timestamp")}) AS cur_cache_read_tokens,
			sumIf(cache_read_tokens, ${inPrevious("timestamp")}) AS prev_cache_read_tokens,
			uniqExactIf(collector_id, ${inWindow("timestamp")}) AS cur_machines,
			uniqExactIf(collector_id, ${inPrevious("timestamp")}) AS prev_machines,
			uniqExactIf(user_name, ${inWindow("timestamp")}) AS cur_developers,
			uniqExactIf(user_name, ${inPrevious("timestamp")}) AS prev_developers
		FROM ${COLLECTOR_TABLES.usage} FINAL
		WHERE ${scope}
			AND timestamp >= ${ch(prev.start)} AND timestamp <= ${ch(window.end)}`;
	const output = `
		SELECT
			sumIf(lines_added, ${inWindow("updated_at")}) AS cur_lines_added,
			sumIf(lines_added, ${inPrevious("updated_at")}) AS prev_lines_added
		FROM ${COLLECTOR_TABLES.outputSessions} FINAL
		WHERE ${scope}
			AND updated_at >= ${ch(prev.start)} AND updated_at <= ${ch(window.end)}`;
	const app = `
		SELECT
			sumIf(seconds, ${inWindow("timestamp")}) / 3600 AS cur_app_hours,
			sumIf(seconds, ${inPrevious("timestamp")}) / 3600 AS prev_app_hours
		FROM ${COLLECTOR_TABLES.appActivity} FINAL
		WHERE ${scope}
			AND timestamp >= ${ch(prev.start)} AND timestamp <= ${ch(window.end)}`;

	const [usageRows, outputRows, appRows] = await Promise.all([
		read<Record<string, unknown>>(usage, tenantId),
		read<Record<string, unknown>>(output, tenantId),
		read<Record<string, unknown>>(app, tenantId),
	]);
	const row = { ...(usageRows[0] || {}), ...(outputRows[0] || {}), ...(appRows[0] || {}) };
	const metrics = [
		"machines", "developers", "responses", "output_tokens",
		"cache_read_tokens", "lines_added", "app_hours",
	] as const;
	const summary = {} as VisibilitySummary;
	for (const metric of metrics) {
		summary[metric] = num(row[`cur_${metric}`]);
		summary[`previous_${metric}`] = num(row[`prev_${metric}`]);
	}
	return summary;
}

export type UsageOverTime = {
	bucket: string;
	tools: string[];
	series: Record<string, string | number>[];
};

/** Responses per bucket, one column per tool, ready for a stacked chart. */
export async function getUsageOverTime(
	window: Window,
	tenantId: string,
	subject: Subject = {},
	zone = "UTC"
): Promise<UsageOverTime> {
	const scope = `${tenantPredicate(tenantId)} ${subjectWhere(subject)}`;
	const { interval, label } = bucketOf(window);
	const rows = await read<{ bucket: string; tool: string; responses: unknown; output_tokens: unknown }>(
		`
		SELECT
			${bucketExpression("timestamp", interval, label, zone)} AS bucket,
			tool,
			count() AS responses,
			sum(output_tokens) AS output_tokens
		FROM ${COLLECTOR_TABLES.usage} FINAL
		WHERE ${scope}
			AND timestamp >= ${ch(window.start)} AND timestamp <= ${ch(window.end)}
		GROUP BY bucket, tool
		ORDER BY bucket ASC`,
		tenantId
	);

	const tools = Array.from(new Set(rows.map((r) => r.tool).filter(Boolean)));
	const byBucket = new Map<string, Record<string, string | number>>();
	for (const row of rows) {
		const point = byBucket.get(row.bucket) || { bucket: row.bucket };
		point[row.tool || "unknown"] = num(row.responses);
		byBucket.set(row.bucket, point);
	}
	for (const point of Array.from(byBucket.values())) {
		for (const tool of tools) if (point[tool] === undefined) point[tool] = 0;
	}
	return { bucket: interval, tools, series: Array.from(byBucket.values()) };
}

export type VisibilityBreakdown = {
	models: { tool: string; model: string; responses: number; output_tokens: number }[];
	projects: { project: string; repository: string; responses: number; output_tokens: number; machines: number }[];
	apps: { app_name: string; hours: number; machines: number }[];
	services: { service: string; hours: number; machines: number }[];
};

const TOP_N = 10;

export async function getVisibilityBreakdown(
	window: Window,
	tenantId: string,
	subject: Subject = {}
): Promise<VisibilityBreakdown> {
	const scope = `${tenantPredicate(tenantId)} ${subjectWhere(subject)}`;
	// Every query below filters through this, so none of them can be written
	// without the tenant.
	const range = (column: string) =>
		`${scope} AND ${column} >= ${ch(window.start)} AND ${column} <= ${ch(window.end)}`;

	const [models, projects, apps, services] = await Promise.all([
		read<VisibilityBreakdown["models"][number]>(
			`SELECT tool, model, count() AS responses, sum(output_tokens) AS output_tokens
			 FROM ${COLLECTOR_TABLES.usage} FINAL WHERE ${range("timestamp")}
			 GROUP BY tool, model ORDER BY output_tokens DESC LIMIT ${TOP_N}`,
			tenantId
		),
		read<VisibilityBreakdown["projects"][number]>(
			`SELECT project, any(repository) AS repository, count() AS responses,
			        sum(output_tokens) AS output_tokens, uniqExact(collector_id) AS machines
			 FROM ${COLLECTOR_TABLES.usage} FINAL WHERE ${range("timestamp")} AND project != ''
			 GROUP BY project ORDER BY output_tokens DESC LIMIT ${TOP_N}`,
			tenantId
		),
		read<VisibilityBreakdown["apps"][number]>(
			`SELECT app_name, sum(seconds) / 3600 AS hours, uniqExact(collector_id) AS machines
			 FROM ${COLLECTOR_TABLES.appActivity} FINAL WHERE ${range("timestamp")} AND app_name != ''
			 GROUP BY app_name ORDER BY hours DESC LIMIT ${TOP_N}`,
			tenantId
		),
		read<VisibilityBreakdown["services"][number]>(
			`SELECT service, sum(seconds) / 3600 AS hours, uniqExact(collector_id) AS machines
			 FROM ${COLLECTOR_TABLES.siteActivity} FINAL WHERE ${range("timestamp")} AND service != ''
			 GROUP BY service ORDER BY hours DESC LIMIT ${TOP_N}`,
			tenantId
		),
	]);

	return {
		models: models.map((r) => ({ ...r, responses: num(r.responses), output_tokens: num(r.output_tokens) })),
		projects: projects.map((r) => ({
			...r,
			responses: num(r.responses),
			output_tokens: num(r.output_tokens),
			machines: num(r.machines),
		})),
		apps: apps.map((r) => ({ ...r, hours: num(r.hours), machines: num(r.machines) })),
		services: services.map((r) => ({ ...r, hours: num(r.hours), machines: num(r.machines) })),
	};
}

export type CollectorActivity = {
	collector_id: string;
	host_name: string;
	user_name: string;
	os_type: string;
	collector_version: string;
	last_report: string | null;
	responses: number;
	output_tokens: number;
};

/** What each collector reported in the window, keyed by collector id. */
export async function getCollectorActivity(
	window: Window,
	tenantId: string
): Promise<CollectorActivity[]> {
	const scope = tenantPredicate(tenantId);
	const rows = await read<Record<string, unknown>>(
		`SELECT
			collector_id,
			argMax(host_name, timestamp) AS host_name,
			argMax(user_name, timestamp) AS user_name,
			argMax(os_type, timestamp) AS os_type,
			argMax(collector_version, timestamp) AS collector_version,
			max(timestamp) AS last_report,
			count() AS responses,
			sum(output_tokens) AS output_tokens
		 FROM ${COLLECTOR_TABLES.usage} FINAL
		 WHERE ${scope}
		   AND timestamp >= ${ch(window.start)} AND timestamp <= ${ch(window.end)}
		 GROUP BY collector_id
		 ORDER BY output_tokens DESC
		 LIMIT 500`,
		tenantId
	);
	return rows.map((r) => ({
		collector_id: String(r.collector_id ?? ""),
		host_name: String(r.host_name ?? ""),
		user_name: String(r.user_name ?? ""),
		os_type: String(r.os_type ?? ""),
		collector_version: String(r.collector_version ?? ""),
		last_report: r.last_report ? String(r.last_report) : null,
		responses: num(r.responses),
		output_tokens: num(r.output_tokens),
	}));
}

export type VisibilityOptions = {
	people: string[];
	machines: string[];
	/** Which person was seen on which computer, so choosing one narrows the other. */
	pairs: { userName: string; hostName: string }[];
};

/**
 * Everyone and every computer that reported anything in the window.
 *
 * Deliberately ignores the person and computer being filtered to: this is the
 * list those filters are chosen from.
 */
export async function getVisibilityOptions(
	window: Window,
	tenantId: string
): Promise<VisibilityOptions> {
	const scope = tenantPredicate(tenantId);
	const from = (table: string, column: string) => `
		SELECT user_name, host_name FROM ${table}
		WHERE ${scope} AND ${column} >= ${ch(window.start)} AND ${column} <= ${ch(window.end)}`;
	const rows = await read<{ user_name: string; host_name: string }>(
		`SELECT DISTINCT user_name, host_name FROM (
			${from(COLLECTOR_TABLES.usage, "timestamp")}
			UNION ALL ${from(COLLECTOR_TABLES.appActivity, "timestamp")}
			UNION ALL ${from(COLLECTOR_TABLES.siteActivity, "timestamp")}
			UNION ALL ${from(COLLECTOR_TABLES.browsingVisits, "visited_at")}
		)
		ORDER BY user_name, host_name
		LIMIT 5000`,
		tenantId
	);
	const pairs = rows.map((r) => ({
		userName: String(r.user_name ?? ""),
		hostName: String(r.host_name ?? ""),
	}));
	const sorted = (values: string[]) =>
		Array.from(new Set(values.filter(Boolean))).sort((a, b) => a.localeCompare(b));
	return {
		people: sorted(pairs.map((p) => p.userName)),
		machines: sorted(pairs.map((p) => p.hostName)),
		pairs,
	};
}
