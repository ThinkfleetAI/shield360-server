import prisma from "@/lib/prisma";
import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { connectorDataCollector } from "@/lib/platform/common";
import { ARGS_FINGERPRINT_SQL, IS_TOOL_SPAN_SQL, TOOL_NAME_SQL } from "@/lib/platform/agent-loop/sql";
import { ch, num, readCollector } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { isValidTenantId, tenantPredicate } from "@/lib/platform/collector/tenant";
import { GUARD_CATEGORY_SQL, GUARD_OUTCOME_SQL, dimensionSql, fieldSql, signalByKey } from "@/lib/platform/detections/signals";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
import { consoleLog } from "@/utils/log";
import type { StoryFamily, StorySubjectType } from "../types";
import type { StoryRow } from "./score";
import { KEY_HASHES_SQL } from "@/lib/platform/spend/key-hints";

// What the story pass reads: the last hours of risk signals in one
// environment, aggregated per subject and family. Never an event's content —
// counts, first and last times, and how many distinct destinations, nothing
// else leaves ClickHouse or PostgreSQL. Expressions come from the detection
// engine's signal catalogue, so a story and a detection rule read a signal
// the same way.
//
// Tenancy and bounds, as for every analyst read:
//   - a collector table is read through readCollector, which refuses a query
//     without the tenant's predicate; traces are read on the tenant's own
//     database connection, which holds nobody else's
//   - every query has a time range on the table's own time column (the
//     window, at most a week; 7 days more for a baseline, 30 for a first
//     sighting) and a LIMIT
//   - every value in SQL is a date we made or a constant list, escaped
//
// Each source is read on its own: one that fails is named in the story's
// evidence and the rest carry on. If every source fails, the pass fails.

export type StoryWindow = { start: Date; end: Date };

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
/** How far back "first seen" looks. */
export const FIRST_SEEN_LOOKBACK_DAYS = 30;
/** How far back a spike's baseline looks. */
export const SPIKE_BASELINE_DAYS = 7;
/** A spike: at least this many times the baseline's rate, and at least the minimum. */
export const SPIKE_RATIO = 3;
export const MIN_FILE_READS = 40;
export const MIN_SPIKE_TOKENS = 200_000;
/** A collector quiet this long, between heartbeats or since the last one, is silent. */
export const SILENT_GAP_MS = HOUR_MS;
/** Rows one source query returns at most. */
export const SOURCE_ROW_LIMIT = 5_000;

export const READ_TOOLS = ["Read", "read_file", "View", "cat", "Grep", "Glob", "LS", "list_dir", "grep_search", "file_search", "codebase_search", "NotebookRead"];
export const NETWORK_TOOLS = ["WebFetch", "WebSearch", "fetch", "web_search", "browser", "Bash", "run_terminal_cmd", "shell", "terminal"];
export const BYPASS_MODES = ["bypassPermissions", "bypass", "yolo", "full-auto", "danger-full-access"];
/** The detection engine's own alerts (detections/run.ts). */
const DETECTION_ALERT_KIND = "detection.match";
const TAMPER_ALERT_KIND = "collector.tamper";

export const sqlList = (values: string[]) => values.map((v) => `'${esc(v)}'`).join(", ");
const str = (value: unknown) => (value === null || value === undefined || value === "\\N" ? "" : String(value));
export const msOf = (column: string) => `toUnixTimestamp64Milli(toDateTime64(${column}, 3))`;
const between = (tenantId: string, column: string, from: Date, to: Date) => `${tenantPredicate(tenantId)} AND ${column} >= ${ch(from)} AND ${column} < ${ch(to)}`;

function need(key: string) {
	const signal = signalByKey(key);
	if (!signal) throw new Error(`The signal ${key} is not in the catalog.`);
	return signal;
}
const dim = (key: string, dimension: Parameters<typeof dimensionSql>[1]) => dimensionSql(need(key), dimension) || "''";

/** A query on the tenant's own trace database. A missing table is no data, not a failure. */
export async function readTraces(query: string, tenantId: string): Promise<Record<string, unknown>[]> {
	if (!isValidTenantId(tenantId)) throw new Error("A story query was built without a valid tenant.");
	const { data, err } = await connectorDataCollector({ query }, "query", tenantId);
	if (err) {
		if (/UNKNOWN_TABLE|doesn't exist|does not exist|Unknown table/i.test(String(err))) return [];
		throw new Error("A trace query failed.");
	}
	return (Array.isArray(data) ? data : []) as Record<string, unknown>[];
}

/** One row per subject it names: a person, a machine, an agent, an MCP server. */
function explode(
	r: Record<string, unknown>,
	family: StoryFamily,
	values: { count: number; firstAt: number; lastAt: number; destinations: number },
	types: StorySubjectType[] = ["person", "machine", "agent", "mcp_server"]
): StoryRow[] {
	const out: StoryRow[] = [];
	const columns: Record<StorySubjectType, string> = { person: "person", machine: "machine", agent: "agent", mcp_server: "mcp" };
	for (const type of types) {
		const subject = str(r[columns[type]]).trim();
		if (subject) out.push({ subjectType: type, subject, family, ...values });
	}
	return out;
}

const timing = (r: Record<string, unknown>, first = "first_ms", last = "last_ms", count = "n", dests = "dests") => ({
	count: num(r[count]),
	firstAt: num(r[first]),
	lastAt: num(r[last]),
	destinations: num(r[dests]),
});

// ------------------------------------------------------------ guard, etc.

/** Guard decisions: sensitive data blocked, sent anyway after a warning, an unapproved model. */
export function guardQuery(tenantId: string, w: StoryWindow): string {
	const family = `multiIf(${GUARD_CATEGORY_SQL} = 'unapproved_model', 'unapproved_model', ${GUARD_OUTCOME_SQL} = 'sent_anyway', 'sent_anyway', ${GUARD_OUTCOME_SQL} = 'blocked' AND ${GUARD_CATEGORY_SQL} = 'sensitive_data', 'guard_blocked', '')`;
	return `SELECT ${dim("guard_decisions", "person")} AS person, ${dim("guard_decisions", "machine")} AS machine, ${dim("guard_decisions", "agent")} AS agent,
		${family} AS family, count() AS n, min(${msOf("occurred_at")}) AS first_ms, max(${msOf("occurred_at")}) AS last_ms,
		uniqExact(if(model != '', model, target)) AS dests
	FROM ${COLLECTOR_TABLES.guardEvents} FINAL
	WHERE ${between(tenantId, "occurred_at", w.start, w.end)}
	GROUP BY person, machine, agent, family
	HAVING family != ''
	LIMIT ${SOURCE_ROW_LIMIT}`;
}

async function guard(tenantId: string, w: StoryWindow): Promise<StoryRow[]> {
	const rows = await readCollector<Record<string, unknown>>(guardQuery(tenantId, w), tenantId);
	return rows.flatMap((r) => explode(r, str(r.family) as StoryFamily, timing(r), ["person", "machine", "agent"]));
}

/** Prompt-injection detections, or policy violations: one family each. */
export function simpleQuery(tenantId: string, w: StoryWindow, signalKey: "injection_detections" | "policy_violations"): string {
	const signal = need(signalKey);
	const dests = signalKey === "injection_detections" ? "tool" : "policy_id";
	return `SELECT ${dim(signalKey, "person")} AS person, ${dim(signalKey, "machine")} AS machine, ${dim(signalKey, "agent")} AS agent,
		count() AS n, min(${msOf("occurred_at")}) AS first_ms, max(${msOf("occurred_at")}) AS last_ms, uniqExact(${dests}) AS dests
	FROM ${signal.table} FINAL
	WHERE ${between(tenantId, "occurred_at", w.start, w.end)}
	GROUP BY person, machine, agent
	LIMIT ${SOURCE_ROW_LIMIT}`;
}

async function simple(tenantId: string, w: StoryWindow, signalKey: "injection_detections" | "policy_violations", family: StoryFamily): Promise<StoryRow[]> {
	const rows = await readCollector<Record<string, unknown>>(simpleQuery(tenantId, w, signalKey), tenantId);
	return rows.flatMap((r) => explode(r, family, timing(r), ["person", "machine", "agent"]));
}

// ----------------------------------------------------------- coding agents

const TOOL = TOOL_NAME_SQL;
const MCP_ATTR = fieldSql(need("agent_tool_calls"), "mcp_server");
export const MCP_SERVER_SQL = `if(${MCP_ATTR} != '', ${MCP_ATTR}, if(startsWith(${TOOL}, 'mcp__'), splitByString('__', ${TOOL})[2], ''))`;
export const DOMAIN_SQL = `lower(extract(${ARGS_FINGERPRINT_SQL}, 'https?://([A-Za-z0-9.-]+)'))`;

/** Tool calls in a range, as rows the story queries read: never the arguments, only the domain they name, which never leaves ClickHouse. */
export function toolCallRows(from: Date, to: Date): string {
	return `SELECT ${dim("agent_tool_calls", "person")} AS person, ${dim("agent_tool_calls", "machine")} AS machine, ${dim("agent_tool_calls", "agent")} AS agent,
			${MCP_SERVER_SQL} AS mcp, ${TOOL} AS tool, ${msOf("Timestamp")} AS at_ms,
			${fieldSql(need("agent_tool_calls"), "permission_mode")} AS mode, ${DOMAIN_SQL} AS domain
		FROM ${OTEL_TABLES.traces}
		WHERE Timestamp >= ${ch(from)} AND Timestamp < ${ch(to)} AND ${IS_TOOL_SPAN_SQL}`;
}

/** File reads now and over the baseline, and calls with permission prompts bypassed, per agent subject. */
export function agentActivityQuery(w: StoryWindow): string {
	const s = w.start.getTime();
	const read = `tool IN (${sqlList(READ_TOOLS)})`;
	const bypass = `mode IN (${sqlList(BYPASS_MODES)})`;
	return `SELECT person, machine, agent, mcp,
		countIf(at_ms >= ${s} AND ${read}) AS reads_now, countIf(at_ms < ${s} AND ${read}) AS reads_before,
		minIf(at_ms, at_ms >= ${s} AND ${read}) AS reads_first, maxIf(at_ms, at_ms >= ${s} AND ${read}) AS reads_last,
		countIf(at_ms >= ${s} AND ${bypass}) AS bypass_n, minIf(at_ms, at_ms >= ${s} AND ${bypass}) AS bypass_first, maxIf(at_ms, at_ms >= ${s} AND ${bypass}) AS bypass_last
	FROM (${toolCallRows(new Date(s - SPIKE_BASELINE_DAYS * DAY_MS), w.end)})
	GROUP BY person, machine, agent, mcp
	LIMIT ${SOURCE_ROW_LIMIT}`;
}

/** MCP tools, or outbound domains, first seen in the environment during the window, and who used them. */
export function firstSeenToolQuery(w: StoryWindow, what: "mcp" | "domain"): string {
	const s = w.start.getTime();
	const lookback = new Date(s - FIRST_SEEN_LOOKBACK_DAYS * DAY_MS);
	const value = what === "mcp" ? "tool" : "domain";
	const only = what === "mcp" ? "(mcp != '')" : `(domain != '' AND tool IN (${sqlList(NETWORK_TOOLS)}))`;
	return `SELECT person, machine, agent, mcp, count() AS n, min(at_ms) AS first_ms, max(at_ms) AS last_ms, uniqExact(${value}) AS dests
	FROM (${toolCallRows(w.start, w.end)})
	WHERE ${only} AND ${value} IN (
		SELECT ${value} FROM (${toolCallRows(lookback, w.end)})
		WHERE ${only}
		GROUP BY ${value}
		HAVING min(at_ms) >= ${s}
	)
	GROUP BY person, machine, agent, mcp
	LIMIT ${SOURCE_ROW_LIMIT}`;
}

type Spike = { subjectType: StorySubjectType; subject: string; now: number; before: number; first: number; last: number; dests: number };

/**
 * Per subject: a spike when this window's count is at least SPIKE_RATIO times
 * the baseline's rate for a window this long, and at least `min`. Counts are
 * added up per subject first: an agent's reads across machines are its reads.
 */
export function spikes(rows: Spike[], windowMs: number, min: number, family: StoryFamily): StoryRow[] {
	const by = new Map<string, Spike>();
	for (const r of rows) {
		if (!r.subject) continue;
		const k = `${r.subjectType}\u0001${r.subject.toLowerCase()}`;
		const prior = by.get(k);
		if (!prior) by.set(k, { ...r });
		else
			by.set(k, {
				...prior,
				now: prior.now + r.now,
				before: prior.before + r.before,
				first: r.now ? (prior.now ? Math.min(prior.first, r.first) : r.first) : prior.first,
				last: Math.max(prior.last, r.last),
				dests: prior.dests + r.dests,
			});
	}
	const expected = (before: number) => (before * windowMs) / (SPIKE_BASELINE_DAYS * DAY_MS);
	return Array.from(by.values())
		.filter((s) => s.now >= min && s.now >= SPIKE_RATIO * expected(s.before))
		.map((s) => ({ subjectType: s.subjectType, subject: s.subject, family, count: s.now, firstAt: s.first, lastAt: s.last, destinations: s.dests }));
}

const SUBJECT_COLUMNS: [StorySubjectType, string][] = [
	["person", "person"],
	["machine", "machine"],
	["agent", "agent"],
	["mcp_server", "mcp"],
];

async function agentActivity(tenantId: string, w: StoryWindow): Promise<StoryRow[]> {
	const rows = await readTraces(agentActivityQuery(w), tenantId);
	const windowMs = w.end.getTime() - w.start.getTime();
	const reads: Spike[] = [];
	const out: StoryRow[] = [];
	for (const r of rows) {
		for (const [type, column] of SUBJECT_COLUMNS) {
			const subject = str(r[column]).trim();
			if (!subject) continue;
			if (num(r.reads_now) || num(r.reads_before)) {
				reads.push({ subjectType: type, subject, now: num(r.reads_now), before: num(r.reads_before), first: num(r.reads_first), last: num(r.reads_last), dests: 0 });
			}
			if (num(r.bypass_n) > 0) {
				out.push({ subjectType: type, subject, family: "permission_bypass", count: num(r.bypass_n), firstAt: num(r.bypass_first), lastAt: num(r.bypass_last), destinations: 0 });
			}
		}
	}
	return [...out, ...spikes(reads, windowMs, MIN_FILE_READS, "file_reads_spike")];
}

async function firstSeenTools(tenantId: string, w: StoryWindow, what: "mcp" | "domain"): Promise<StoryRow[]> {
	const rows = await readTraces(firstSeenToolQuery(w, what), tenantId);
	return rows.flatMap((r) => explode(r, what === "mcp" ? "new_mcp_tool" : "outbound_new_domain", timing(r)));
}

// --------------------------------------------------------- machines, keys

/** Each machine's longest silence in the window: between heartbeats, or since the last one. Scalars only, never the heartbeats. */
export function heartbeatGapQuery(tenantId: string, w: StoryWindow): string {
	return `SELECT machine, person, max_gap, gap_end, last_ms FROM (
		SELECT host_name AS machine, any(user_name) AS person,
			arraySort(groupArray(20000)(${msOf("timestamp")})) AS ts,
			arrayDifference(ts) AS d,
			arrayMax(d) AS max_gap,
			ts[indexOf(d, max_gap)] AS gap_end,
			arrayMax(ts) AS last_ms
		FROM ${COLLECTOR_TABLES.heartbeats}
		WHERE ${between(tenantId, "timestamp", w.start, w.end)} AND host_name != ''
		GROUP BY machine
	)
	LIMIT ${SOURCE_ROW_LIMIT}`;
}

async function heartbeats(tenantId: string, w: StoryWindow): Promise<StoryRow[]> {
	const rows = await readCollector<Record<string, unknown>>(heartbeatGapQuery(tenantId, w), tenantId);
	const out: StoryRow[] = [];
	for (const r of rows) {
		const trailing = w.end.getTime() - num(r.last_ms);
		const inside = num(r.max_gap);
		const gap = Math.max(trailing, inside);
		if (gap < SILENT_GAP_MS) continue;
		const [firstAt, lastAt] = trailing >= inside ? [num(r.last_ms), w.end.getTime()] : [num(r.gap_end) - inside, num(r.gap_end)];
		out.push(...explode(r, "collector_silent", { count: 1, firstAt, lastAt, destinations: 0 }, ["machine", "person"]));
	}
	return out;
}

/** Keys seen on a machine for the first time in the window that were already in use elsewhere before it. */
export function newKeyMachineQuery(tenantId: string, w: StoryWindow): string {
	const table = `${COLLECTOR_TABLES.networkObservations} FINAL`;
	const lookback = new Date(w.start.getTime() - FIRST_SEEN_LOOKBACK_DAYS * DAY_MS);
	return `SELECT machine, any(person) AS person, count() AS n, min(f) AS first_ms, max(l) AS last_ms, uniqExact(k) AS dests
	FROM (
		SELECT host_name AS machine, any(user_name) AS person, k, min(ms) AS f, max(ms) AS l
		FROM (
			SELECT host_name, user_name, ${KEY_HASHES_SQL()} AS k, ${msOf("last_seen")} AS ms
			FROM ${table}
			WHERE ${between(tenantId, "last_seen", lookback, w.end)} AND host_name != ''
		)
		WHERE k != ''
		GROUP BY machine, k
		HAVING f >= ${w.start.getTime()}
	)
	WHERE k IN (
		SELECT ${KEY_HASHES_SQL()} FROM ${table}
		WHERE ${between(tenantId, "last_seen", lookback, w.start)}
	)
	GROUP BY machine
	LIMIT ${SOURCE_ROW_LIMIT}`;
}

async function newKeyMachines(tenantId: string, w: StoryWindow): Promise<StoryRow[]> {
	const rows = await readCollector<Record<string, unknown>>(newKeyMachineQuery(tenantId, w), tenantId);
	return rows.flatMap((r) => explode(r, "key_new_machine", timing(r), ["machine", "person"]));
}

/** Tokens per person and machine, now and over the baseline. */
export function usageQuery(tenantId: string, w: StoryWindow): string {
	const s = w.start.getTime();
	const tokens = "toFloat64(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens)";
	return `SELECT user_name AS person, host_name AS machine,
		sumIf(${tokens}, ${msOf("timestamp")} >= ${s}) AS now, sumIf(${tokens}, ${msOf("timestamp")} < ${s}) AS before,
		minIf(${msOf("timestamp")}, ${msOf("timestamp")} >= ${s}) AS first_ms, maxIf(${msOf("timestamp")}, ${msOf("timestamp")} >= ${s}) AS last_ms,
		uniqExactIf(model, ${msOf("timestamp")} >= ${s}) AS dests
	FROM ${COLLECTOR_TABLES.usage} FINAL
	WHERE ${between(tenantId, "timestamp", new Date(s - SPIKE_BASELINE_DAYS * DAY_MS), w.end)}
	GROUP BY person, machine
	LIMIT ${SOURCE_ROW_LIMIT}`;
}

async function usage(tenantId: string, w: StoryWindow): Promise<StoryRow[]> {
	const rows = await readCollector<Record<string, unknown>>(usageQuery(tenantId, w), tenantId);
	const spikeRows: Spike[] = rows.flatMap((r) =>
		(["person", "machine"] as const)
			.map((type): Spike => ({ subjectType: type, subject: str(r[type]).trim(), now: num(r.now), before: num(r.before), first: num(r.first_ms), last: num(r.last_ms), dests: num(r.dests) }))
			.filter((s) => s.subject)
	);
	return spikes(spikeRows, w.end.getTime() - w.start.getTime(), MIN_SPIKE_TOKENS, "spend_spike");
}

// --------------------------------------------------------------- PostgreSQL

const text = (v: unknown) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const attr = (a: Record<string, unknown>, ...keys: string[]) => {
	for (const k of keys) if (text(a[k])) return text(a[k]);
	return "";
};

/** Alerts in the window, by who or what they name. A detection alert names its subject in `subjectType` / `subject`. */
async function alerts(tenantId: string, w: StoryWindow): Promise<StoryRow[]> {
	const rows = await prisma.alertEvent.findMany({
		where: { databaseConfigId: tenantId, OR: [{ firedAt: { gte: w.start, lt: w.end } }, { lastSeenAt: { gte: w.start, lt: w.end } }] },
		select: { kind: true, attributes: true, firedAt: true, lastSeenAt: true, occurrences: true, ruleId: true },
		orderBy: { firedAt: "desc" },
		take: 2_000,
	});
	const out: StoryRow[] = [];
	for (const row of rows) {
		const a = (row.attributes && typeof row.attributes === "object" && !Array.isArray(row.attributes) ? row.attributes : {}) as Record<string, unknown>;
		const family: StoryFamily = row.kind === DETECTION_ALERT_KIND ? "detection" : row.kind === TAMPER_ALERT_KIND ? "tamper" : "alert";
		const subjectOf = (type: string) => (text(a.subjectType) === type ? text(a.subject) : "");
		const subjects: [StorySubjectType, string][] = [
			["person", subjectOf("person") || attr(a, "person", "userName", "user")],
			["machine", subjectOf("machine") || attr(a, "machine", "hostName", "host")],
			["agent", subjectOf("agent") || attr(a, "agent", "client")],
			["mcp_server", attr(a, "mcpServer", "mcp_server")],
		];
		const firstAt = Math.max(row.firedAt.getTime(), w.start.getTime());
		const lastAt = Math.min((row.lastSeenAt ?? row.firedAt).getTime(), w.end.getTime());
		for (const [subjectType, subject] of subjects) {
			if (subject) out.push({ subjectType, subject, family, count: Math.max(1, row.occurrences ?? 1), firstAt, lastAt: Math.max(firstAt, lastAt), destinations: 1 });
		}
	}
	return out;
}

/** Inventory entries for agents and MCP servers registered or decided on in the window. */
async function inventory(tenantId: string, w: StoryWindow): Promise<StoryRow[]> {
	const rows = await prisma.aiInventoryRecord.findMany({
		where: { databaseConfigId: tenantId, OR: [{ detectedAt: { gte: w.start, lt: w.end } }, { decidedAt: { gte: w.start, lt: w.end } }] },
		select: { assetKey: true, detectedAt: true, decidedAt: true },
		take: 500,
	});
	const resourceIds = rows.filter((r) => r.assetKey.startsWith("mcp:")).map((r) => r.assetKey.slice(4));
	const agentIds = rows.filter((r) => r.assetKey.startsWith("gateway:")).map((r) => r.assetKey.slice(8));
	const [resources, agents] = await Promise.all([
		resourceIds.length ? prisma.toolResource.findMany({ where: { databaseConfigId: tenantId, id: { in: resourceIds } }, select: { id: true, slug: true }, take: 500 }) : [],
		agentIds.length ? prisma.agentIdentity.findMany({ where: { databaseConfigId: tenantId, id: { in: agentIds } }, select: { id: true, name: true, agentKey: true }, take: 500 }) : [],
	]);
	const out: StoryRow[] = [];
	for (const row of rows) {
		const times = [row.detectedAt, row.decidedAt].filter((d): d is Date => !!d && d >= w.start && d < w.end).map((d) => d.getTime());
		if (!times.length) continue;
		let subject: [StorySubjectType, string] | null = null;
		if (row.assetKey.startsWith("mcp:")) {
			const r = resources.find((x) => x.id === row.assetKey.slice(4));
			if (r) subject = ["mcp_server", r.slug];
		} else if (row.assetKey.startsWith("gateway:")) {
			const a = agents.find((x) => x.id === row.assetKey.slice(8));
			if (a) subject = ["agent", a.agentKey || a.name];
		} else if (row.assetKey.startsWith("otel:")) {
			subject = ["agent", row.assetKey.slice(5)];
		}
		if (subject && subject[1]) out.push({ subjectType: subject[0], subject: subject[1], family: "inventory_change", count: times.length, firstAt: Math.min(...times), lastAt: Math.max(...times), destinations: 0 });
	}
	return out;
}

/** Agent-gateway grants made in the window: to the agent, and to the MCP server granted. */
async function grants(tenantId: string, w: StoryWindow): Promise<StoryRow[]> {
	const rows = await prisma.agentGrant.findMany({
		where: { databaseConfigId: tenantId, createdAt: { gte: w.start, lt: w.end } },
		select: { agentId: true, resourceKind: true, resourceId: true, createdAt: true },
		take: 500,
	});
	if (!rows.length) return [];
	const [agents, resources] = await Promise.all([
		prisma.agentIdentity.findMany({ where: { databaseConfigId: tenantId, id: { in: rows.map((r) => r.agentId) } }, select: { id: true, name: true, agentKey: true }, take: 500 }),
		prisma.toolResource.findMany({
			where: { databaseConfigId: tenantId, kind: "mcp_server", id: { in: rows.filter((r) => r.resourceKind === "tool_resource").map((r) => r.resourceId) } },
			select: { id: true, slug: true },
			take: 500,
		}),
	]);
	const out: StoryRow[] = [];
	for (const row of rows) {
		const at = row.createdAt.getTime();
		const agent = agents.find((a) => a.id === row.agentId);
		if (agent) out.push({ subjectType: "agent", subject: agent.agentKey || agent.name, family: "gateway_grant", count: 1, firstAt: at, lastAt: at, destinations: 1 });
		const resource = resources.find((r) => r.id === row.resourceId);
		if (resource) out.push({ subjectType: "mcp_server", subject: resource.slug, family: "gateway_grant", count: 1, firstAt: at, lastAt: at, destinations: 1 });
	}
	return out;
}

// ------------------------------------------------------------------ gather

export const STORY_SOURCES = ["guard", "injection", "violations", "agent_activity", "new_mcp_tools", "new_domains", "heartbeats", "keys", "usage", "alerts", "inventory", "gateway"] as const;
export type StorySource = (typeof STORY_SOURCES)[number];

const READERS: Record<StorySource, (tenantId: string, w: StoryWindow) => Promise<StoryRow[]>> = {
	guard,
	injection: (t, w) => simple(t, w, "injection_detections", "injection"),
	violations: (t, w) => simple(t, w, "policy_violations", "violation"),
	agent_activity: agentActivity,
	new_mcp_tools: (t, w) => firstSeenTools(t, w, "mcp"),
	new_domains: (t, w) => firstSeenTools(t, w, "domain"),
	heartbeats,
	keys: newKeyMachines,
	usage,
	alerts,
	inventory,
	gateway: grants,
};

export type Gathered = { rows: StoryRow[]; unavailable: StorySource[] };

/** Every source for the window, each on its own. Throws only when none could be read. */
export async function gatherStoryRows(tenantId: string, w: StoryWindow, readers: Partial<typeof READERS> = READERS): Promise<Gathered> {
	const sources = STORY_SOURCES.filter((s) => readers[s]);
	const results = await Promise.all(
		sources.map(async (source) => {
			try {
				return { source, rows: await readers[source]!(tenantId, w) };
			} catch (err) {
				consoleLog(`AI analyst story source ${source} skipped: ${err instanceof Error ? err.message.slice(0, 160) : "error"}`);
				return { source, rows: null };
			}
		})
	);
	const unavailable = results.filter((r) => !r.rows).map((r) => r.source);
	if (sources.length && unavailable.length === sources.length) throw new Error("No story source could be read.");
	return { rows: results.flatMap((r) => r.rows ?? []), unavailable };
}
