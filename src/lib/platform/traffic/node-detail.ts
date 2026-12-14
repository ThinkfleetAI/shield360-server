/**
 * Everything about one node of the live map, opened.
 *
 * The map itself carries totals; this answers "what exactly is this agent,
 * computer or target doing?" over the page's window: calls, failures, latency,
 * tokens and cost, a timeline, what it talked to (or who talked to it), calls
 * by operation, the latest individual calls, the coding sessions behind an
 * agent or computer, and for computers what the collector saw — coding-tool
 * usage by model, AI sites, processes calling AI APIs.
 *
 * Reads go through the same boundary as the map: only the databases
 * `organisationTrafficSources` returned for the caller, a node's own database
 * when it names one, and collector tables only for a caller who may view
 * computers and people. Sessions are read only for a caller who may view
 * coding agents, and name the person behind a session only for one who may
 * also view computers and people. Only names, counts, timings, tokens, cost
 * and ids leave here — never prompts, completions, URLs or payloads.
 */

import { OTEL_TRACES_TABLE_NAME } from "@/lib/platform/common";
import { escapeClickHouseString } from "@/lib/clickhouse-escape";
import { deploymentEnvironmentSqlPredicate } from "@/lib/platform/agents/agent-key";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { isValidTenantId, tenantPredicate } from "@/lib/platform/collector/tenant";
import { codingSessionsWithinSql } from "@/lib/platform/coding-agents/queries";
import getMessage from "@/constants/messages";
import {
	SPAN_ERROR_SQL,
	TRAFFIC_COST_SQL,
	TRAFFIC_INPUT_TOKENS_SQL,
	TRAFFIC_OUTPUT_TOKENS_SQL,
	TRAFFIC_TARGETS_SQL,
	trafficTargetPredicate,
	// SHIELD: live drill-down.
	SPAN_SUBJECT_SQL,
	isTrafficTargetKind,
} from "./targets";
import {
	LIVE_TARGET_KINDS,
	LIVE_WINDOWS,
	aiProviderForHost,
	sourceTimeoutMs,
	type LiveNodeDetail,
	type LiveNodeRef,
	type LiveNodeVia,
	type LiveTargetKind,
	type LiveWindow,
} from "./live-shared";
import { LIVE_LIMITS, PROVIDER_API_HOSTS, queryOrEmpty, withTimeout, type TrafficSource } from "./organisation";

const escape = escapeClickHouseString;

export const NODE_DETAIL_LIMITS = {
	maxNameLength: 512,
	counterparts: 40,
	operations: 15,
	recent: 40,
	sessions: 20,
	collectorRows: 50,
	timelineBuckets: 30,
} as const;

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;

function validName(value: string | null): value is string {
	return !!value && value.length <= NODE_DETAIL_LIMITS.maxNameLength && !CONTROL_CHARS.test(value);
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * `GET /api/traffic/live/node` query string: the node to open, named by its
 * parts rather than by the map's id so nothing has to be split apart again.
 */
export function parseLiveNodeRef(params: URLSearchParams): ParseResult<LiveNodeRef> {
	const m = getMessage();
	const bad = { ok: false as const, error: m.TRAFFIC_ERROR_INVALID_NODE };
	const type = params.get("type");
	// SHIELD: live drill-down — `via_kind` and `via_name` narrow an agent's or
	// computer's calls to one counterpart. Both or neither.
	const viaKind = params.get("via_kind");
	const viaName = params.get("via_name");
	if ((viaKind || viaName) && (type === "target" || !isTrafficTargetKind(viaKind) || !validName(viaName))) return bad;
	const via = viaKind && viaName ? { via: { kind: viaKind as LiveNodeVia["kind"], name: viaName } } : {};
	if (type === "agent") {
		const sourceId = params.get("source");
		const environment = params.get("env") ?? "";
		const service = params.get("service");
		if (!isValidTenantId(sourceId) || !validName(service) || environment.length > 128 || CONTROL_CHARS.test(environment)) return bad;
		return { ok: true, value: { type, sourceId, environment, service, ...via } };
	}
	if (type === "computer") {
		const sourceId = params.get("source");
		const collectorId = params.get("collector") ?? "";
		const hostName = params.get("host") ?? "";
		if (!isValidTenantId(sourceId)) return bad;
		if (collectorId && !isValidTenantId(collectorId)) return bad;
		if (!collectorId && !validName(hostName)) return bad;
		if (hostName && !validName(hostName)) return bad;
		return { ok: true, value: { type, sourceId, collectorId, hostName, ...via } };
	}
	if (type === "target") {
		const kind = params.get("kind");
		const target = params.get("target");
		if (!LIVE_TARGET_KINDS.includes(kind as LiveTargetKind) || !validName(target)) return bad;
		return { ok: true, value: { type, kind: kind as LiveTargetKind, target } };
	}
	return bad;
}

const num = (value: unknown) => {
	const n = Number(value);
	return Number.isFinite(n) ? n : 0;
};

/** A ClickHouse UTC timestamp (`2026-09-29T10:00:00Z`) in milliseconds, or 0. */
const parseTimestamp = (value: unknown) => {
	const ms = Date.parse(String(value ?? ""));
	return Number.isFinite(ms) ? ms : 0;
};

export function nodeBucketSeconds(windowSeconds: number): number {
	const raw = windowSeconds / NODE_DETAIL_LIMITS.timelineBuckets;
	return [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 21600].find((s) => s >= raw) ?? 21600;
}

/** The spans a node stands for, in one database. */
export function nodeSpanPredicate(ref: LiveNodeRef, windowSeconds: number): string | null {
	const clauses = [`Timestamp >= now64() - INTERVAL ${Math.floor(windowSeconds)} SECOND`];
	if (ref.type === "agent") {
		clauses.push(
			`ServiceName = '${escape(ref.service)}'`,
			deploymentEnvironmentSqlPredicate(ref.environment, escape),
			`ResourceAttributes['shield360.collector.id'] = ''`
		);
	} else if (ref.type === "computer") {
		clauses.push(
			ref.collectorId
				? `ResourceAttributes['shield360.collector.id'] = '${escape(ref.collectorId)}'`
				: `ResourceAttributes['host.name'] = '${escape(ref.hostName)}'`
		);
	} else {
		// An AI app or site is only ever seen by the collector, never on a span.
		// SHIELD: an AI provider's API is drawn as a service too, and spans that
		// called it name it as their host.
		if (ref.kind === "service") {
			if (!aiProviderForHost(ref.target)) return null;
			clauses.push(trafficTargetPredicate("host", ref.target, escape));
			return clauses.join("\n\t\t\tAND ");
		}
		clauses.push(trafficTargetPredicate(ref.kind, ref.target, escape));
	}
	// SHIELD: live drill-down — only an agent's or computer's calls to one counterpart.
	if (ref.type !== "target" && ref.via) clauses.push(trafficTargetPredicate(ref.via.kind, ref.via.name, escape));
	return clauses.join("\n\t\t\tAND ");
}

/** The origin of a span, as the map names it: an agent's service, or a machine. */
const ORIGIN_NAME_SQL = `if(ResourceAttributes['shield360.collector.id'] != '', if(ResourceAttributes['host.name'] != '', ResourceAttributes['host.name'], ResourceAttributes['shield360.collector.id']), ServiceName)`;
const ORIGIN_KIND_SQL = `if(ResourceAttributes['shield360.collector.id'] != '', 'computer', 'agent')`;

export function buildNodeSpanQueries(ref: LiveNodeRef, where: string, bucketSeconds: number) {
	const target = ref.type === "target";
	return {
		summary: `
		SELECT
			toUInt64(count()) AS calls,
			toUInt64(countIf(${SPAN_ERROR_SQL})) AS errors,
			toUInt64(uniq(TraceId)) AS traces,
			quantile(0.5)(toFloat64(Duration) / 1e6) AS p50_ms,
			quantile(0.95)(toFloat64(Duration) / 1e6) AS p95_ms,
			sum(${TRAFFIC_INPUT_TOKENS_SQL}) AS input_tokens,
			sum(${TRAFFIC_OUTPUT_TOKENS_SQL}) AS output_tokens,
			sum(${TRAFFIC_COST_SQL}) AS cost,
			toUnixTimestamp64Milli(min(Timestamp)) AS first_ms,
			toUnixTimestamp64Milli(max(Timestamp)) AS last_ms
		FROM ${OTEL_TRACES_TABLE_NAME}
		WHERE ${where}`,
		timeline: `
		SELECT
			toUnixTimestamp(toStartOfInterval(toDateTime(Timestamp), INTERVAL ${bucketSeconds} SECOND)) * 1000 AS t,
			toUInt64(count()) AS calls,
			toUInt64(countIf(${SPAN_ERROR_SQL})) AS errors
		FROM ${OTEL_TRACES_TABLE_NAME}
		WHERE ${where}
		GROUP BY t
		ORDER BY t`,
		counterparts: target
			? `
		SELECT ${ORIGIN_KIND_SQL} AS kind, ${ORIGIN_NAME_SQL} AS name,
			toUInt64(count()) AS calls, toUInt64(countIf(${SPAN_ERROR_SQL})) AS errors
		FROM ${OTEL_TRACES_TABLE_NAME}
		WHERE ${where}
		GROUP BY kind, name
		ORDER BY calls DESC
		LIMIT ${NODE_DETAIL_LIMITS.counterparts}`
			: `
		SELECT t.1 AS kind, t.2 AS name,
			toUInt64(count()) AS calls, toUInt64(countIf(${SPAN_ERROR_SQL})) AS errors
		FROM ${OTEL_TRACES_TABLE_NAME}
		ARRAY JOIN ${TRAFFIC_TARGETS_SQL} AS t
		WHERE ${where}
		GROUP BY kind, name
		ORDER BY calls DESC
		LIMIT ${NODE_DETAIL_LIMITS.counterparts}`,
		operations: `
		SELECT SpanName AS name, toUInt64(count()) AS calls, toUInt64(countIf(${SPAN_ERROR_SQL})) AS errors,
			quantile(0.5)(toFloat64(Duration) / 1e6) AS p50_ms
		FROM ${OTEL_TRACES_TABLE_NAME}
		WHERE ${where}
		GROUP BY name
		ORDER BY calls DESC
		LIMIT ${NODE_DETAIL_LIMITS.operations}`,
		recent: `
		SELECT
			toUnixTimestamp64Milli(Timestamp) AS ts_ms,
			SpanName AS name,
			${target ? ORIGIN_NAME_SQL : `arrayStringConcat(arrayMap(x -> x.2, ${TRAFFIC_TARGETS_SQL}), ', ')`} AS counterpart,
			${SPAN_SUBJECT_SQL} AS subject,
			toFloat64(Duration) / 1e6 AS duration_ms,
			${SPAN_ERROR_SQL} AS is_error,
			SpanId AS span_id,
			TraceId AS trace_id
		FROM ${OTEL_TRACES_TABLE_NAME}
		WHERE ${where}
		ORDER BY Timestamp DESC
		LIMIT ${NODE_DETAIL_LIMITS.recent}`,
	};
}

/**
 * The coding sessions behind an agent or computer in the window, as the
 * Sessions tab counts them. A target is reached by many; it has none.
 */
export function buildNodeSessionsQuery(ref: LiveNodeRef, where: string | null): string | null {
	if (ref.type === "target" || !where) return null;
	return codingSessionsWithinSql(where, NODE_DETAIL_LIMITS.sessions);
}

/** Collector reads for a node, each scoped to the source's own tenant. */
export function buildNodeCollectorQueries(ref: LiveNodeRef, tenantId: string, windowSeconds: number) {
	const tenant = tenantPredicate(tenantId);
	const since = (column: string) => `${column} >= now() - INTERVAL ${Math.floor(windowSeconds)} SECOND`;
	let usageFilter: string | null = null;
	let sitesFilter: string | null = null;
	let networkFilter: string | null = null;
	if (ref.type === "computer") {
		const machine = ref.collectorId ? `collector_id = '${escape(ref.collectorId)}'` : `host_name = '${escape(ref.hostName)}'`;
		usageFilter = sitesFilter = networkFilter = machine;
	} else if (ref.type === "target") {
		if (ref.kind === "model") usageFilter = `model = '${escape(ref.target)}'`;
		if (ref.kind === "service" && !aiProviderForHost(ref.target)) {
			usageFilter = `model = '' AND tool = '${escape(ref.target)}'`;
			sitesFilter = `service = '${escape(ref.target)}'`;
		}
		// SHIELD: an AI provider's API is a service on the map; older links name it a host.
		if (ref.kind === "host" || ref.kind === "service") {
			const providers = Object.entries(PROVIDER_API_HOSTS)
				.filter(([provider, host]) => host === ref.target || provider === ref.target)
				.map(([provider]) => `'${escape(provider)}'`);
			if (providers.length) networkFilter = `provider IN (${providers.join(", ")})`;
		}
	}
	const limit = NODE_DETAIL_LIMITS.collectorRows;
	return {
		device:
			ref.type === "computer"
				? `
		SELECT argMax(host_name, timestamp) AS host_name, argMax(os_type, timestamp) AS os_type,
			argMax(user_name, timestamp) AS user_name, argMax(collector_version, timestamp) AS collector_version,
			toUnixTimestamp64Milli(max(timestamp)) AS last_ms
		FROM ${COLLECTOR_TABLES.heartbeats}
		WHERE ${tenant} AND ${usageFilter} AND timestamp >= now() - INTERVAL ${LIVE_LIMITS.deviceLookbackHours} HOUR`
				: null,
		usage: usageFilter
			? `
		SELECT host_name AS host, tool, model, toUInt64(count()) AS calls,
			sum(input_tokens) AS input_tokens, sum(output_tokens) AS output_tokens
		FROM ${COLLECTOR_TABLES.usage} FINAL
		WHERE ${tenant} AND ${usageFilter} AND ${since("timestamp")}
		GROUP BY host, tool, model
		ORDER BY calls DESC
		LIMIT ${limit}`
			: null,
		sites: sitesFilter
			? `
		SELECT host_name AS host, service, toUInt64(sum(seconds)) AS seconds
		FROM ${COLLECTOR_TABLES.siteActivity} FINAL
		WHERE ${tenant} AND ${sitesFilter} AND ${since("timestamp")} AND service != ''
		GROUP BY host, service
		ORDER BY seconds DESC
		LIMIT ${limit}`
			: null,
		network: networkFilter
			? `
		SELECT host_name AS host, provider, groupUniqArray(8)(process) AS processes, toUInt64(sum(samples)) AS samples
		FROM ${COLLECTOR_TABLES.networkObservations} FINAL
		WHERE ${tenant} AND ${networkFilter} AND ${since("last_seen")} AND provider != ''
		GROUP BY host, provider
		ORDER BY samples DESC
		LIMIT ${limit}`
			: null,
	};
}

type Row = Record<string, unknown>;

interface SourceDetail {
	source: TrafficSource;
	ok: boolean;
	summary?: Row;
	timeline: Row[];
	counterparts: Row[];
	operations: Row[];
	recent: Row[];
	sessions: Row[];
	/** False when the sessions read failed; the rest of the answer still stands. */
	sessionsOk: boolean;
	device?: Row;
	usage: Row[];
	sites: Row[];
	network: Row[];
}

async function readNodeSource(
	source: TrafficSource,
	ref: LiveNodeRef,
	windowSeconds: number,
	bucketSeconds: number,
	includeCollector: boolean,
	includeSessions = false
): Promise<SourceDetail> {
	const empty: SourceDetail = {
		source,
		ok: true,
		timeline: [],
		counterparts: [],
		operations: [],
		recent: [],
		sessions: [],
		sessionsOk: true,
		usage: [],
		sites: [],
		network: [],
	};
	try {
		const where = nodeSpanPredicate(ref, windowSeconds);
		const spans = where ? buildNodeSpanQueries(ref, where, bucketSeconds) : null;
		const collector = includeCollector ? buildNodeCollectorQueries(ref, source.id, windowSeconds) : null;
		const sessionsQuery = includeSessions ? buildNodeSessionsQuery(ref, where) : null;
		const run = (query: string | null | undefined) => (query ? queryOrEmpty<Row>(source, query) : Promise.resolve([] as Row[]));
		let sessionsOk = true;
		// Sessions are a heavier read; one that fails or runs long leaves the
		// rest of the node standing, so it gives up just before the source does.
		const sessionsRead = withTimeout(run(sessionsQuery), Math.max(1_000, sourceTimeoutMs(windowSeconds) - 500)).catch(() => {
			sessionsOk = false;
			return [] as Row[];
		});
		const [summary, timeline, counterparts, operations, recent, device, usage, sites, network, sessions] = await withTimeout(
			Promise.all([
				run(spans?.summary),
				run(spans?.timeline),
				run(spans?.counterparts),
				run(spans?.operations),
				run(spans?.recent),
				run(collector?.device),
				run(collector?.usage),
				run(collector?.sites),
				run(collector?.network),
				sessionsRead,
			]),
			sourceTimeoutMs(windowSeconds)
		);
		return {
			...empty,
			summary: summary[0],
			timeline,
			counterparts,
			operations,
			recent,
			sessions,
			sessionsOk,
			device: device[0] && num(device[0].last_ms) > 0 ? device[0] : undefined,
			usage,
			sites,
			network,
		};
	} catch {
		return { ...empty, ok: false };
	}
}

/** Merge per-database answers. A target can be reached from every project; an agent or computer lives in one. */
export function mergeNodeDetail(
	ref: LiveNodeRef,
	window: LiveWindow,
	bucketSeconds: number,
	parts: SourceDetail[],
	includeCollector: boolean,
	options: { includeSessions?: boolean; includePeople?: boolean } = {}
): LiveNodeDetail {
	const summary = { calls: 0, errors: 0, traces: 0, p50Ms: 0, p95Ms: 0, inputTokens: 0, outputTokens: 0, cost: 0, firstSeenMs: 0, lastSeenMs: 0 };
	let busiest = -1;
	for (const p of parts) {
		const s = p.summary;
		if (!s || num(s.calls) === 0) continue;
		summary.calls += num(s.calls);
		summary.errors += num(s.errors);
		summary.traces += num(s.traces);
		summary.inputTokens += num(s.input_tokens);
		summary.outputTokens += num(s.output_tokens);
		summary.cost += num(s.cost);
		summary.firstSeenMs = summary.firstSeenMs ? Math.min(summary.firstSeenMs, num(s.first_ms)) : num(s.first_ms);
		summary.lastSeenMs = Math.max(summary.lastSeenMs, num(s.last_ms));
		// Percentiles do not add up across databases; the busiest one speaks for them.
		if (num(s.calls) > busiest) {
			busiest = num(s.calls);
			summary.p50Ms = num(s.p50_ms);
			summary.p95Ms = num(s.p95_ms);
		}
	}

	const buckets = new Map<number, { t: number; calls: number; errors: number }>();
	for (const p of parts) {
		for (const r of p.timeline) {
			const t = num(r.t);
			const b = buckets.get(t) ?? { t, calls: 0, errors: 0 };
			b.calls += num(r.calls);
			b.errors += num(r.errors);
			buckets.set(t, b);
		}
	}
	const step = bucketSeconds * 1000;
	const end = Math.floor(Date.now() / step) * step;
	const start = end - (LIVE_WINDOWS[window] * 1000 - step);
	const timeline: LiveNodeDetail["timeline"] = [];
	for (let t = Math.floor(start / step) * step; t <= end; t += step) timeline.push(buckets.get(t) ?? { t, calls: 0, errors: 0 });

	const counterparts = parts
		.flatMap((p) =>
			p.counterparts.map((r) => ({
				kind: String(r.kind),
				name: String(r.name),
				calls: num(r.calls),
				errors: num(r.errors),
				projectName: p.source.projectName,
			}))
		)
		.sort((a, b) => b.calls - a.calls)
		.slice(0, NODE_DETAIL_LIMITS.counterparts);

	const ops = new Map<string, { name: string; calls: number; errors: number; p50Ms: number }>();
	for (const p of parts) {
		for (const r of p.operations) {
			const name = String(r.name);
			const o = ops.get(name);
			if (!o) ops.set(name, { name, calls: num(r.calls), errors: num(r.errors), p50Ms: num(r.p50_ms) });
			else {
				if (num(r.calls) > o.calls) o.p50Ms = num(r.p50_ms);
				o.calls += num(r.calls);
				o.errors += num(r.errors);
			}
		}
	}
	const operations = Array.from(ops.values())
		.sort((a, b) => b.calls - a.calls)
		.slice(0, NODE_DETAIL_LIMITS.operations);

	const recent = parts
		.flatMap((p) =>
			p.recent.map((r) => ({
				timestampMs: num(r.ts_ms),
				name: String(r.name),
				counterpart: String(r.counterpart ?? ""),
				subject: String(r.subject ?? ""),
				durationMs: num(r.duration_ms),
				error: num(r.is_error) === 1,
				spanId: String(r.span_id),
				traceId: String(r.trace_id ?? ""),
				projectName: p.source.projectName,
				isCurrentProject: p.source.isCurrentProject,
			}))
		)
		.sort((a, b) => b.timestampMs - a.timestampMs)
		.slice(0, NODE_DETAIL_LIMITS.recent);

	let sessions: LiveNodeDetail["sessions"];
	let sessionsFailed = false;
	if (options.includeSessions && ref.type !== "target") {
		sessionsFailed = parts.some((p) => p.ok && !p.sessionsOk);
		sessions = parts
			.flatMap((p) =>
				p.sessions.map((r) => {
					const user = String(r.user ?? "");
					return {
						sessionId: String(r.session_id ?? ""),
						vendor: String(r.vendor ?? ""),
						// The person behind a session is shown only to a role that may view people.
						user: options.includePeople && user !== "unknown" ? user : "",
						model: String(r.model ?? ""),
						startedMs: parseTimestamp(r.started_at),
						lastSeenMs: parseTimestamp(r.ended_at),
						durationMs: num(r.duration_ms),
						outcome: String(r.outcome ?? ""),
						cost: num(r.cost_usd),
						totalTokens: num(r.total_tokens),
						spanId: String(r.session_root_span_id ?? ""),
						traceId: String(r.trace_id ?? ""),
						projectName: p.source.projectName,
						isCurrentProject: p.source.isCurrentProject,
					};
				})
			)
			.filter((s) => s.sessionId)
			.sort((a, b) => b.lastSeenMs - a.lastSeenMs)
			.slice(0, NODE_DETAIL_LIMITS.sessions);
	}

	let collector: LiveNodeDetail["collector"];
	if (includeCollector) {
		const device = parts.find((p) => p.device)?.device;
		collector = {
			device: device
				? {
						hostName: String(device.host_name ?? ""),
						os: String(device.os_type ?? ""),
						userName: String(device.user_name ?? ""),
						collectorVersion: String(device.collector_version ?? ""),
						lastSeenMs: num(device.last_ms),
					}
				: undefined,
			usage: parts.flatMap((p) =>
				p.usage.map((r) => ({
					host: String(r.host ?? ""),
					tool: String(r.tool ?? ""),
					model: String(r.model ?? ""),
					calls: num(r.calls),
					inputTokens: num(r.input_tokens),
					outputTokens: num(r.output_tokens),
				}))
			),
			sites: parts.flatMap((p) => p.sites.map((r) => ({ host: String(r.host ?? ""), service: String(r.service ?? ""), seconds: num(r.seconds) }))),
			processes: parts.flatMap((p) =>
				p.network.map((r) => ({
					host: String(r.host ?? ""),
					provider: String(r.provider ?? ""),
					processes: Array.isArray(r.processes) ? (r.processes as unknown[]).map(String).filter(Boolean) : [],
					samples: num(r.samples),
				}))
			),
		};
		const usageCalls = collector.usage.reduce((s, u) => s + u.calls, 0);
		// Coding-tool usage the collector read counts as calls too, when there are no spans for it.
		if (summary.calls === 0 && usageCalls > 0) {
			summary.calls = usageCalls;
			summary.inputTokens = collector.usage.reduce((s, u) => s + u.inputTokens, 0);
			summary.outputTokens = collector.usage.reduce((s, u) => s + u.outputTokens, 0);
		}
	}

	return {
		ref,
		window,
		bucketSeconds,
		summary,
		timeline,
		counterparts,
		operations,
		recent,
		sessions,
		...(sessionsFailed ? { sessionsFailed } : {}),
		collector,
		sources: parts.map((p) => ({ projectName: p.source.projectName, ok: p.ok })),
	};
}

export interface LiveNodeDetailOptions {
	/** The caller may view coding agents: list the sessions behind an agent or computer. */
	includeSessions?: boolean;
}

/**
 * Open one node. `sources` must be the caller's own list from
 * `organisationTrafficSources`; an agent or computer naming a database outside
 * it is refused rather than read.
 */
export async function getLiveNodeDetail(
	ref: LiveNodeRef,
	window: LiveWindow,
	sources: TrafficSource[],
	includeCollector: boolean,
	options: LiveNodeDetailOptions = {}
): Promise<LiveNodeDetail | null> {
	const includeSessions = Boolean(options.includeSessions) && ref.type !== "target";
	const windowSeconds = LIVE_WINDOWS[window];
	const bucketSeconds = nodeBucketSeconds(windowSeconds);
	let targets = sources;
	if (ref.type !== "target") {
		const own = sources.find((s) => s.id === ref.sourceId);
		if (!own) return null;
		targets = [own];
	}
	const parts: SourceDetail[] = [];
	let next = 0;
	const worker = async () => {
		while (next < targets.length) {
			const i = next++;
			parts[i] = await readNodeSource(targets[i], ref, windowSeconds, bucketSeconds, includeCollector, includeSessions);
		}
	};
	await Promise.all(Array.from({ length: Math.min(LIVE_LIMITS.parallel, targets.length) }, worker));
	return mergeNodeDetail(ref, window, bucketSeconds, parts, includeCollector, {
		includeSessions,
		includePeople: includeCollector,
	});
}
