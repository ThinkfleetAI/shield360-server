/**
 * Live traffic across an organisation.
 *
 * Every project keeps its telemetry in its own ClickHouse database, and the
 * trace tables carry no organisation column, so there is no single query for
 * "everything my organisation is talking to". This module fans out over the
 * databases the viewer may already read, a handful of queries each, and merges
 * the answers into one graph. On one side are the origins of traffic:
 *
 *  - agents: services instrumented with an SDK, from `otel_traces`
 *  - computers: Windows, macOS and Linux machines running the Shield360
 *    collector — the coding agents on them (their spans carry the collector
 *    id), the AI usage the collector reads from disk, the AI sites used in a
 *    browser, and the processes seen talking to AI provider APIs
 *
 * On the other side are the models, tools, databases, hosts, AI services and
 * other agents they reached.
 *
 * Which databases: `organisationTrafficSources` is the whole boundary. A
 * database is read only when its project belongs to the viewer's current
 * organisation, the viewer is a member of that project, and the viewer holds a
 * grant on that database config — exactly the databases they could open by
 * switching project in the header. The normal read path
 * (`intelligenceDataCollector`) is pinned to the current project, which is
 * right for every other page; this one reads the listed configs directly and
 * nothing else. A config id never comes from the request. Collector tables are
 * additionally filtered by their tenant column, and are only read when the
 * caller may view computers and people.
 *
 * Only names, counts, timings, tokens, cost and ids leave here — never
 * prompts, completions, URLs or any other content.
 */

import type { DatabaseConfig } from "@prisma/client";
import { NOT_PROXY_HEARTBEAT_SQL } from "@/lib/platform/collector/proxy-setup";
import prisma from "@/lib/prisma";
import createClickhousePool from "@/lib/platform/clickhouse/clickhouse-client";
// SHIELD: these reads run on the tenant's SELECT-only login when it has one.
import { readerConfigFor } from "@/lib/tenancy/read-credentials";
import { OTEL_TRACES_TABLE_NAME } from "@/lib/platform/common";
import { computeAgentKey, normalizeDeploymentEnvironment } from "@/lib/platform/agents/agent-key";
import { agentsLogger } from "@/lib/platform/agents/logger";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { targetAggregateSql, type TargetRow } from "./agent-traffic";
import { FANOUT_LEVEL1_SQL, FANOUT_LEVEL2_SQL, SPAN_ERROR_SQL, TRAFFIC_TARGETS_SQL, trafficNodeId, type TrafficTargetKind } from "./targets";
import {
	LIVE_WINDOWS,
	PROVIDER_API_HOSTS,
	aiProviderForHost,
	liveTargetKind,
	sourceTimeoutMs,
	type LiveAgentNode,
	type LiveEdge,
	type LiveEvent,
	type LiveFanoutNode,
	type LiveTargetKind,
	type LiveTargetNode,
	type LiveViolation,
	type LiveViolationSource,
	type LiveWindow,
	type OrganisationTraffic,
} from "./live-shared";
import { INSPECTION_FINDINGS_TABLE } from "@/lib/platform/connectors/inspection/findings";

export * from "./live-shared";



export const LIVE_LIMITS = {
	/** (origin, target) rows read per database and query. */
	edgesPerSource: 800,
	/** Recent calls read per database for the activity feed. */
	eventsPerSource: 40,
	/** Calls in the merged feed. */
	events: 60,
	/** Calls read per database, and kept in total, for a replay. */
	replayEventsPerSource: 1500,
	replayEvents: 5000,
	/** Target nodes drawn per kind; the rest fold into "other". */
	targetsPerKind: 15,
	/** Databases read at once. */
	parallel: 4,
	/** How far back a computer's last heartbeat is looked up for its OS. */
	deviceLookbackHours: 24,
} as const;

export interface TrafficSource {
	id: string;
	projectId: string;
	projectName: string;
	environment: string;
	isCurrentProject: boolean;
	config: DatabaseConfig;
}

/**
 * The databases a person may read across their organisation. See the module
 * comment: this function is the security boundary for the whole page.
 */
export async function organisationTrafficSources(params: {
	userId: string;
	organisationId: string;
	currentProjectId?: string | null;
}): Promise<TrafficSource[]> {
	const links = await prisma.databaseConfigUser.findMany({
		where: {
			userId: params.userId,
			databaseConfig: {
				project: {
					organisationId: params.organisationId,
					members: { some: { userId: params.userId } },
				},
			},
		},
		select: { databaseConfig: { include: { project: { select: { id: true, name: true, organisationId: true } } } } },
	});
	const seen = new Set<string>();
	const sources: TrafficSource[] = [];
	for (const link of links) {
		const config = link.databaseConfig;
		const project = config?.project;
		// Belt and braces: the query already says so, but a row that is not in
		// this organisation must never become a source.
		if (!config || !project || project.organisationId !== params.organisationId) continue;
		if (seen.has(config.id)) continue;
		seen.add(config.id);
		const { project: _project, ...rest } = config;
		sources.push({
			id: config.id,
			projectId: project.id,
			projectName: project.name,
			environment: config.environment,
			isCurrentProject: project.id === params.currentProjectId,
			config: rest as DatabaseConfig,
		});
	}
	sources.sort((a, b) => a.projectName.localeCompare(b.projectName) || a.environment.localeCompare(b.environment));
	return sources;
}

const SPAN_ORIGIN_COLUMNS = `
			ServiceName AS service,
			ResourceAttributes['deployment.environment'] AS environment,
			ResourceAttributes['k8s.cluster.name'] AS cluster,
			ResourceAttributes['shield360.collector.id'] AS collector_id,
			ResourceAttributes['host.name'] AS host_name,`;

// SHIELD: Command — `agentsOnly` leaves computers' spans out in the query, so
// they never use up the row limit; `limit` lets a caller read one row past its
// own cap to tell that it was reached.
export function buildLiveEdgesQuery(windowSeconds: number, options: { agentsOnly?: boolean; limit?: number } = {}): string {
	const agentsOnly = options.agentsOnly ? `\n\t\t\tAND ResourceAttributes['shield360.collector.id'] = ''` : "";
	return `
		SELECT${SPAN_ORIGIN_COLUMNS}
			t.1 AS kind,
			t.2 AS target,${targetAggregateSql("t.1")}
		FROM ${OTEL_TRACES_TABLE_NAME}
		ARRAY JOIN ${TRAFFIC_TARGETS_SQL} AS t
		WHERE Timestamp >= now64() - INTERVAL ${Math.floor(windowSeconds)} SECOND
			AND ServiceName != ''${agentsOnly}
		GROUP BY service, environment, cluster, collector_id, host_name, kind, target
		ORDER BY calls DESC
		LIMIT ${Math.floor(options.limit ?? LIVE_LIMITS.edgesPerSource)}
	`;
}

export function buildLiveEventsQuery(windowSeconds: number, limit: number): string {
	return `
		SELECT
			toUnixTimestamp64Milli(Timestamp) AS ts_ms,${SPAN_ORIGIN_COLUMNS}
			t.1 AS kind,
			t.2 AS target,
			SpanName AS span_name,
			SpanId AS span_id,
			${SPAN_ERROR_SQL} AS is_error
		FROM ${OTEL_TRACES_TABLE_NAME}
		ARRAY JOIN ${TRAFFIC_TARGETS_SQL} AS t
		WHERE Timestamp >= now64() - INTERVAL ${Math.floor(windowSeconds)} SECOND
			AND ServiceName != ''
		ORDER BY Timestamp DESC
		LIMIT ${Math.floor(limit)}
	`;
}

/** AI usage the collector read from coding tools on disk: one row per response. */
export function buildComputerUsageQuery(tenantId: string, windowSeconds: number): string {
	return `
		SELECT
			collector_id,
			host_name,
			any(os_type) AS os_type,
			any(user_name) AS user_name,
			tool,
			model,
			toUInt64(count()) AS calls,
			sum(input_tokens) AS input_tokens,
			sum(output_tokens) AS output_tokens,
			toUnixTimestamp64Milli(max(timestamp)) AS last_ms
		FROM ${COLLECTOR_TABLES.usage} FINAL
		WHERE ${tenantPredicate(tenantId)}
			AND timestamp >= now64() - INTERVAL ${Math.floor(windowSeconds)} SECOND
		GROUP BY collector_id, host_name, tool, model
		ORDER BY calls DESC
		LIMIT ${LIVE_LIMITS.edgesPerSource}
	`;
}

export function buildComputerUsageEventsQuery(tenantId: string, windowSeconds: number, limit: number): string {
	return `
		SELECT
			toUnixTimestamp64Milli(timestamp) AS ts_ms,
			collector_id,
			host_name,
			os_type,
			user_name,
			tool,
			model,
			record_id
		FROM ${COLLECTOR_TABLES.usage} FINAL
		WHERE ${tenantPredicate(tenantId)}
			AND timestamp >= now64() - INTERVAL ${Math.floor(windowSeconds)} SECOND
		ORDER BY timestamp DESC
		LIMIT ${Math.floor(limit)}
	`;
}

/** Seconds spent on AI sites in a browser, per machine and service. */
export function buildComputerSitesQuery(tenantId: string, windowSeconds: number): string {
	return `
		SELECT
			collector_id,
			host_name,
			any(os_type) AS os_type,
			any(user_name) AS user_name,
			service,
			toUInt64(sum(seconds)) AS seconds,
			toUnixTimestamp64Milli(max(timestamp)) AS last_ms
		FROM ${COLLECTOR_TABLES.siteActivity} FINAL
		WHERE ${tenantPredicate(tenantId)}
			AND timestamp >= now() - INTERVAL ${Math.floor(windowSeconds)} SECOND
			AND service != ''
		GROUP BY collector_id, host_name, service
		ORDER BY seconds DESC
		LIMIT ${LIVE_LIMITS.edgesPerSource}
	`;
}

/**
 * Processes seen holding connections to an AI provider's API. An observation
 * row spans first_seen..last_seen and its `samples` count since first_seen, so
 * they are not calls in the window and are not read as such.
 */
export function buildComputerNetworkQuery(tenantId: string, windowSeconds: number): string {
	return `
		SELECT
			collector_id,
			host_name,
			any(os_type) AS os_type,
			any(user_name) AS user_name,
			provider,
			groupUniqArray(5)(process) AS processes,
			toUnixTimestamp64Milli(max(last_seen)) AS last_ms
		FROM ${COLLECTOR_TABLES.networkObservations} FINAL
		WHERE ${tenantPredicate(tenantId)}
			AND last_seen >= now() - INTERVAL ${Math.floor(windowSeconds)} SECOND
			AND provider != ''
		GROUP BY collector_id, host_name, provider
		ORDER BY last_ms DESC
		LIMIT ${LIVE_LIMITS.edgesPerSource}
	`;
}

/** Each enrolled machine's name, OS and person, from its latest heartbeat. */
export function buildComputerDevicesQuery(tenantId: string): string {
	return `
		SELECT
			collector_id,
			argMax(host_name, timestamp) AS host_name,
			argMax(os_type, timestamp) AS os_type,
			argMax(user_name, timestamp) AS user_name
		FROM ${COLLECTOR_TABLES.heartbeats}
		WHERE ${tenantPredicate(tenantId)}
			AND ${NOT_PROXY_HEARTBEAT_SQL} -- SHIELD: AI proxies are not computers
			AND timestamp >= now() - INTERVAL ${LIVE_LIMITS.deviceLookbackHours} HOUR
			AND collector_id != ''
		GROUP BY collector_id
		LIMIT 5000
	`;
}


type SpanOrigin = { service: string; environment: string; cluster: string; collector_id: string; host_name: string };
type EdgeRow = TargetRow & SpanOrigin;
type EventRow = SpanOrigin & {
	ts_ms: number | string;
	kind: TrafficTargetKind;
	target: string;
	span_name: string;
	span_id: string;
	is_error: number | string;
};
type ComputerRow = { collector_id: string; host_name: string; os_type?: string; user_name?: string };
type UsageRow = ComputerRow & {
	tool: string;
	model: string;
	calls: number | string;
	input_tokens: number | string;
	output_tokens: number | string;
	last_ms: number | string;
};
type UsageEventRow = ComputerRow & { ts_ms: number | string; tool: string; model: string; record_id: string };
type SiteRow = ComputerRow & { service: string; seconds: number | string; last_ms: number | string };
type NetworkRow = ComputerRow & { provider: string; processes: string[]; last_ms: number | string };
type FanoutRow = { kind: TrafficTargetKind; target: string; l1: string; l2: string; calls: number | string; errors: number | string };
type FindingRow = {
	ts_ms: number | string;
	span_id: string;
	category: string;
	severity: string;
	service?: string;
	environment?: string;
	cluster?: string;
	collector_id?: string;
	host_name?: string;
	targets?: Array<[string, string]>;
};
type SecurityRow = ComputerRow & {
	ts_ms: number | string;
	event_id: string;
	category: string;
	severity: string;
	action: string;
	agent_name: string;
	tool: string;
};

export const FANOUT_LIMITS = {
	rowsPerSource: 3000,
	level1PerTarget: 8,
	level2PerBranch: 5,
	total: 400,
} as const;

/** What inside each target was used, two levels deep (see FANOUT_LEVEL1_SQL). */
export function buildFanoutQuery(windowSeconds: number): string {
	return `
		SELECT
			t.1 AS kind,
			t.2 AS target,
			${FANOUT_LEVEL1_SQL} AS l1,
			${FANOUT_LEVEL2_SQL} AS l2,
			toUInt64(count()) AS calls,
			toUInt64(countIf(${SPAN_ERROR_SQL})) AS errors
		FROM ${OTEL_TRACES_TABLE_NAME}
		ARRAY JOIN ${TRAFFIC_TARGETS_SQL} AS t
		WHERE Timestamp >= now64() - INTERVAL ${Math.floor(windowSeconds)} SECOND
			AND ServiceName != ''
		GROUP BY kind, target, l1, l2
		HAVING l1 != ''
		ORDER BY calls DESC
		LIMIT ${FANOUT_LIMITS.rowsPerSource}
	`;
}

/** Violations: which kinds a caller may see, each behind its own page's permission. */
export interface ViolationAccess {
	sensitiveData: boolean;
	guard: boolean;
	injection: boolean;
	policy: boolean;
}

export const NO_VIOLATION_ACCESS: ViolationAccess = { sensitiveData: false, guard: false, injection: false, policy: false };

const VIOLATIONS_PER_SOURCE = 300;

/**
 * Sensitive-data findings, joined to the span they were found on so they can
 * be drawn on its agent or computer and connection. The span is looked up a
 * little further back than the window, since a finding carries its span's time.
 */
export function buildInspectionViolationsQuery(tenantId: string, windowSeconds: number): string {
	const since = Math.floor(windowSeconds);
	return `
		SELECT
			toUnixTimestamp64Milli(f.found_at) AS ts_ms,
			f.subject_id AS span_id,
			f.entity AS category,
			f.severity AS severity,
			s.service AS service,
			s.environment AS environment,
			s.cluster AS cluster,
			s.collector_id AS collector_id,
			s.host_name AS host_name,
			s.targets AS targets
		FROM (
			SELECT subject_id, entity, severity, found_at
			FROM ${INSPECTION_FINDINGS_TABLE} FINAL
			WHERE ${tenantPredicate(tenantId)} AND found_at >= now64() - INTERVAL ${since} SECOND
			ORDER BY found_at DESC
			LIMIT ${VIOLATIONS_PER_SOURCE}
		) AS f
		LEFT JOIN (
			SELECT
				SpanId,
				ServiceName AS service,
				ResourceAttributes['deployment.environment'] AS environment,
				ResourceAttributes['k8s.cluster.name'] AS cluster,
				ResourceAttributes['shield360.collector.id'] AS collector_id,
				ResourceAttributes['host.name'] AS host_name,
				${TRAFFIC_TARGETS_SQL} AS targets
			FROM ${OTEL_TRACES_TABLE_NAME}
			WHERE Timestamp >= now64() - INTERVAL ${since + 3600} SECOND
				AND SpanId IN (
					SELECT subject_id FROM ${INSPECTION_FINDINGS_TABLE}
					WHERE ${tenantPredicate(tenantId)} AND found_at >= now64() - INTERVAL ${since} SECOND
				)
		) AS s ON s.SpanId = f.subject_id
	`;
}

/** Guard decisions, prompt-injection detections and sequence-policy violations, from the collector tables. */
export function buildSecurityEventsQuery(
	table: "guard" | "injection" | "policy",
	tenantId: string,
	windowSeconds: number
): string {
	const columns = {
		guard: `kinds AS category, if(action IN ('block', 'deny', 'redact'), 'critical', 'warning') AS severity, action, '' AS agent_name, tool`,
		injection: `categories AS category, if(action IN ('block', 'deny'), 'critical', 'warning') AS severity, action, agent_name, tool`,
		policy: `policy_name AS category, severity, action, agent_name, trigger_tool AS tool`,
	}[table];
	const name = { guard: COLLECTOR_TABLES.guardEvents, injection: COLLECTOR_TABLES.injectionEvents, policy: COLLECTOR_TABLES.policyViolations }[table];
	return `
		SELECT
			toUnixTimestamp64Milli(occurred_at) AS ts_ms,
			event_id,
			collector_id,
			host_name,
			os_type,
			user_name,
			${columns}
		FROM ${name}
		WHERE ${tenantPredicate(tenantId)} AND occurred_at >= now64() - INTERVAL ${Math.floor(windowSeconds)} SECOND
		ORDER BY occurred_at DESC
		LIMIT ${VIOLATIONS_PER_SOURCE}
	`;
}

export interface SourceResult {
	source: TrafficSource;
	ok: boolean;
	/** Answered, but some reads beyond the map's edges failed or ran out of time. */
	partial?: boolean;
	edges: EdgeRow[];
	events: EventRow[];
	usage?: UsageRow[];
	usageEvents?: UsageEventRow[];
	sites?: SiteRow[];
	network?: NetworkRow[];
	devices?: ComputerRow[];
	findings?: FindingRow[];
	fanout?: FanoutRow[];
	security?: Array<SecurityRow & { kind: LiveViolationSource }>;
}

const num = (value: unknown) => {
	const n = Number(value);
	return Number.isFinite(n) ? n : 0;
};

function agentNodeId(sourceId: string, service: string, environment: string) {
	return `agent:${sourceId}:${environment}:${service}`;
}

function computerNodeId(sourceId: string, collectorId: string, hostName: string) {
	return `computer:${sourceId}:${collectorId || hostName}`;
}

/** The target a collector usage row reached: its model, or the tool itself. */
function usageTarget(row: { tool: string; model: string }): { kind: LiveTargetKind; target: string } {
	return row.model ? { kind: "model", target: row.model } : { kind: "service", target: row.tool || "unknown" };
}

export interface MergeOptions {
	now?: Date;
	perKind?: number;
	replay?: boolean;
	includesComputers?: boolean;
}

/**
 * Merge per-database answers into one graph. Agents and computers stay per
 * project (two projects can each run a "support-bot"); targets merge across
 * the organisation, which is what makes a model or host shared by several
 * teams show up as one busy node. A call to another agent the viewer can see
 * is drawn to that agent's own node rather than to a separate target.
 */
export function mergeOrganisationTraffic(
	results: SourceResult[],
	window: LiveWindow,
	options: MergeOptions = {}
): OrganisationTraffic {
	const now = options.now ?? new Date();
	const perKind = options.perKind ?? LIVE_LIMITS.targetsPerKind;
	const origins = new Map<string, LiveAgentNode>();
	const agentByService = new Map<string, string[]>();

	const baseNode = (source: TrafficSource) => ({
		sourceId: source.id,
		projectId: source.projectId,
		projectName: source.projectName,
		isCurrentProject: source.isCurrentProject,
		calls: 0,
		errors: 0,
		cost: 0,
		lastSeenMs: 0,
	});

	const devices = new Map<string, ComputerRow>();
	for (const { source, devices: rows } of results) {
		for (const d of rows ?? []) devices.set(`${source.id}:${d.collector_id}`, d);
	}

	const computerFor = (source: TrafficSource, row: ComputerRow) => {
		const device = row.collector_id ? devices.get(`${source.id}:${row.collector_id}`) : undefined;
		const hostName = row.host_name || device?.host_name || "";
		const id = computerNodeId(source.id, row.collector_id, hostName);
		let node = origins.get(id);
		if (!node) {
			node = {
				id,
				origin: "computer",
				service: hostName || row.collector_id,
				collectorId: row.collector_id || "",
				environment: "",
				agentKey: "",
				os: (row.os_type || device?.os_type || "").toLowerCase(),
				userName: row.user_name || device?.user_name || "",
				hostName,
				...baseNode(source),
			};
			origins.set(id, node);
		} else {
			node.os = node.os || (row.os_type || device?.os_type || "").toLowerCase();
			node.userName = node.userName || row.user_name || device?.user_name || "";
		}
		return node;
	};

	const originForSpan = (source: TrafficSource, row: SpanOrigin) => {
		// A span from a coding agent on an enrolled machine belongs to that machine.
		if (row.collector_id) return computerFor(source, { collector_id: row.collector_id, host_name: row.host_name });
		const environment = normalizeDeploymentEnvironment(row.environment);
		const id = agentNodeId(source.id, row.service, environment);
		let node = origins.get(id);
		if (!node) {
			node = {
				id,
				origin: "agent",
				service: row.service,
				collectorId: "",
				environment,
				agentKey: computeAgentKey(row.cluster || "default", environment, row.service),
				os: "",
				userName: "",
				hostName: "",
				...baseNode(source),
			};
			origins.set(id, node);
			agentByService.set(row.service, [...(agentByService.get(row.service) ?? []), id]);
		}
		return node;
	};

	for (const { source, edges } of results) for (const row of edges) originForSpan(source, row);

	// A peer agent resolves to an agent node in the same project first, then
	// anywhere the viewer can see; otherwise it stays a plain target.
	const peerAgentId = (source: TrafficSource, name: string) => {
		const ids = agentByService.get(name);
		if (!ids?.length) return null;
		return ids.find((id) => origins.get(id)!.projectId === source.projectId) ?? ids[0];
	};

	const targets = new Map<string, LiveTargetNode>();
	const rawEdges: LiveEdge[] = [];
	const addEdge = (
		origin: LiveAgentNode,
		kind: LiveTargetKind,
		targetName: string,
		provider: string,
		metrics: Omit<LiveEdge, "id" | "from" | "to" | "kind">,
		source: TrafficSource
	) => {
		origin.calls += metrics.calls;
		origin.errors += metrics.errors;
		origin.cost += metrics.cost;
		origin.lastSeenMs = Math.max(origin.lastSeenMs, metrics.lastSeenMs);
		let to = kind === "agent" ? peerAgentId(source, targetName) : null;
		if (to === origin.id) return;
		if (!to) {
			to = trafficNodeId(kind as TrafficTargetKind, targetName);
			const target = targets.get(to) ?? { id: to, kind, target: targetName, provider: "", calls: 0, errors: 0, cost: 0, lastSeenMs: 0 };
			target.provider = target.provider || provider;
			target.calls += metrics.calls;
			target.errors += metrics.errors;
			target.cost += metrics.cost;
			target.lastSeenMs = Math.max(target.lastSeenMs, metrics.lastSeenMs);
			targets.set(to, target);
		}
		rawEdges.push({ id: `${origin.id}->${to}`, from: origin.id, to, kind, ...metrics });
	};

	for (const { source, edges, usage, sites, network } of results) {
		for (const row of edges) {
			addEdge(
				originForSpan(source, row),
				// SHIELD: a call to a known AI provider's API is an AI service.
				liveTargetKind(row.kind, row.target),
				row.target,
				row.provider || aiProviderForHost(row.target),
				{
					calls: num(row.calls),
					errors: num(row.errors),
					p50Ms: num(row.p50_ms),
					inputTokens: num(row.input_tokens),
					outputTokens: num(row.output_tokens),
					cost: num(row.cost),
					seconds: 0,
					via: [],
					lastSeenMs: num(row.last_ms),
				},
				source
			);
		}
		for (const row of usage ?? []) {
			const { kind, target } = usageTarget(row);
			addEdge(
				computerFor(source, row),
				kind,
				target,
				"",
				{
					calls: num(row.calls),
					errors: 0,
					p50Ms: 0,
					inputTokens: num(row.input_tokens),
					outputTokens: num(row.output_tokens),
					cost: 0,
					seconds: 0,
					via: row.tool && row.model ? [row.tool] : [],
					lastSeenMs: num(row.last_ms),
				},
				source
			);
		}
		// SHIELD: browser time and network observations are drawn, but they are
		// not calls: the Calls counter and the activity feed count calls only.
		for (const row of sites ?? []) {
			addEdge(
				computerFor(source, row),
				"service",
				row.service,
				"",
				{ calls: 0, errors: 0, p50Ms: 0, inputTokens: 0, outputTokens: 0, cost: 0, seconds: num(row.seconds), via: [], lastSeenMs: num(row.last_ms) },
				source
			);
		}
		for (const row of network ?? []) {
			addEdge(
				computerFor(source, row),
				"service",
				PROVIDER_API_HOSTS[row.provider] ?? row.provider,
				row.provider,
				{
					calls: 0,
					errors: 0,
					p50Ms: 0,
					inputTokens: 0,
					outputTokens: 0,
					cost: 0,
					seconds: 0,
					via: (row.processes ?? []).filter(Boolean),
					lastSeenMs: num(row.last_ms),
				},
				source
			);
		}
	}

	// Fold the quiet tail of each kind into one "other" node.
	const redirect = new Map<string, string>();
	const byKind = new Map<LiveTargetKind, LiveTargetNode[]>();
	for (const t of Array.from(targets.values())) byKind.set(t.kind, [...(byKind.get(t.kind) ?? []), t]);
	const keptTargets: LiveTargetNode[] = [];
	for (const [kind, list] of Array.from(byKind.entries())) {
		list.sort((a, b) => b.calls - a.calls || a.target.localeCompare(b.target));
		if (list.length <= perKind) {
			keptTargets.push(...list);
			continue;
		}
		const keep = list.slice(0, perKind - 1);
		const rest = list.slice(keep.length);
		const otherId = trafficNodeId(kind as TrafficTargetKind, "__other__");
		for (const t of rest) redirect.set(t.id, otherId);
		keptTargets.push(...keep, {
			id: otherId,
			kind,
			target: "",
			provider: "",
			calls: rest.reduce((s, t) => s + t.calls, 0),
			errors: rest.reduce((s, t) => s + t.errors, 0),
			cost: rest.reduce((s, t) => s + t.cost, 0),
			lastSeenMs: Math.max(...rest.map((t) => t.lastSeenMs)),
			folded: rest.length,
		});
	}

	const edges = new Map<string, LiveEdge>();
	for (const edge of rawEdges) {
		const to = redirect.get(edge.to) ?? edge.to;
		const id = `${edge.from}->${to}`;
		const existing = edges.get(id);
		if (!existing) {
			edges.set(id, { ...edge, id, to, via: [...edge.via] });
			continue;
		}
		existing.p50Ms = existing.calls >= edge.calls ? existing.p50Ms : edge.p50Ms;
		existing.calls += edge.calls;
		existing.errors += edge.errors;
		existing.inputTokens += edge.inputTokens;
		existing.outputTokens += edge.outputTokens;
		existing.cost += edge.cost;
		existing.seconds += edge.seconds;
		existing.via = Array.from(new Set([...existing.via, ...edge.via])).slice(0, 8);
		existing.lastSeenMs = Math.max(existing.lastSeenMs, edge.lastSeenMs);
	}

	const events: LiveEvent[] = [];
	const resolveTo = (source: TrafficSource, fromId: string, rawKind: LiveTargetKind, target: string) => {
		const kind = liveTargetKind(rawKind, target);
		let to = kind === "agent" ? peerAgentId(source, target) : null;
		if (!to) to = trafficNodeId(kind as TrafficTargetKind, target);
		return redirect.get(to) ?? to;
	};
	for (const { source, events: rows, usageEvents } of results) {
		for (const row of rows) {
			const origin = originForSpan(source, row);
			events.push({
				id: `${source.id}:${row.span_id}:${row.kind}:${row.target}`,
				timestampMs: num(row.ts_ms),
				from: origin.id,
				to: resolveTo(source, origin.id, row.kind, row.target),
				kind: liveTargetKind(row.kind, row.target),
				target: row.target,
				service: origin.service,
				origin: origin.origin,
				projectName: source.projectName,
				spanName: row.span_name,
				error: num(row.is_error) === 1,
				isCurrentProject: source.isCurrentProject,
				spanId: row.span_id,
			});
		}
		for (const row of usageEvents ?? []) {
			const origin = computerFor(source, row);
			const { kind, target } = usageTarget(row);
			events.push({
				id: `${source.id}:${row.record_id}`,
				timestampMs: num(row.ts_ms),
				from: origin.id,
				to: resolveTo(source, origin.id, kind, target),
				kind,
				target,
				service: origin.service,
				origin: "computer",
				projectName: source.projectName,
				spanName: row.tool,
				error: false,
				isCurrentProject: source.isCurrentProject,
				spanId: "",
			});
		}
	}
	events.sort((a, b) => b.timestampMs - a.timestampMs);

	// Violations sit on the agent or computer they happened on, and on the
	// connection too when it is known. A finding on a span with no agent or
	// machine still counts; it just has nowhere on the map to sit.
	const violations: LiveViolation[] = [];
	const keptIds = new Set(keptTargets.map((t) => t.id));
	const toTarget = (source: TrafficSource, kind: string, target: string) => {
		if (!kind || !target) return "";
		const id = resolveTo(source, "", kind as LiveTargetKind, target);
		return keptIds.has(id) || origins.has(id) ? id : "";
	};
	for (const { source, findings, security } of results) {
		for (const f of findings ?? []) {
			let origin: LiveAgentNode | null = null;
			if (f.collector_id) origin = computerFor(source, { collector_id: f.collector_id, host_name: f.host_name ?? "" });
			else if (f.service) origin = originForSpan(source, { service: f.service, environment: f.environment ?? "", cluster: f.cluster ?? "", collector_id: "", host_name: "" });
			const first = (f.targets ?? [])[0];
			violations.push({
				id: `${source.id}:finding:${f.span_id}:${f.category}`,
				timestampMs: num(f.ts_ms),
				source: "sensitive_data",
				category: f.category,
				severity: f.severity,
				action: "",
				from: origin?.id ?? "",
				to: first ? toTarget(source, first[0], first[1]) : "",
				originName: origin?.service ?? f.service ?? "",
				projectName: source.projectName,
				isCurrentProject: source.isCurrentProject,
				spanId: f.span_id,
				eventId: "",
			});
		}
		for (const e of security ?? []) {
			let origin: LiveAgentNode | null = null;
			if (e.collector_id) origin = computerFor(source, e);
			else if (e.agent_name) {
				const id = peerAgentId(source, e.agent_name);
				origin = id ? origins.get(id)! : null;
			}
			violations.push({
				id: `${source.id}:${e.kind}:${e.event_id}`,
				timestampMs: num(e.ts_ms),
				source: e.kind,
				category: e.category,
				severity: e.severity,
				action: e.action,
				from: origin?.id ?? "",
				to: e.tool ? toTarget(source, "tool", e.tool) : "",
				originName: origin?.service ?? e.agent_name ?? e.host_name ?? "",
				projectName: source.projectName,
				isCurrentProject: source.isCurrentProject,
				spanId: "",
				eventId: String(e.event_id ?? ""),
			});
		}
	}
	violations.sort((a, b) => b.timestampMs - a.timestampMs);

	// Fan-out: branches of the targets that are drawn on their own (not folded
	// into "other"), busiest first, capped per target and overall.
	type Branch = { label: string; calls: number; errors: number; leaves: Map<string, { calls: number; errors: number }> };
	const branches = new Map<string, Map<string, Branch>>();
	for (const { source, fanout } of results) {
		for (const row of fanout ?? []) {
			const parentId = trafficNodeId(liveTargetKind(row.kind, row.target) as TrafficTargetKind, row.target);
			if (!keptIds.has(parentId) || redirect.has(parentId)) continue;
			const l1 = String(row.l1);
			const byLabel = branches.get(parentId) ?? new Map<string, Branch>();
			const branch = byLabel.get(l1) ?? { label: l1, calls: 0, errors: 0, leaves: new Map() };
			branch.calls += num(row.calls);
			branch.errors += num(row.errors);
			const l2 = String(row.l2 ?? "");
			if (l2 && l2 !== l1) {
				const leaf = branch.leaves.get(l2) ?? { calls: 0, errors: 0 };
				leaf.calls += num(row.calls);
				leaf.errors += num(row.errors);
				branch.leaves.set(l2, leaf);
			}
			byLabel.set(l1, branch);
			branches.set(parentId, byLabel);
		}
		void source;
	}
	const fanout: LiveFanoutNode[] = [];
	for (const [parentId, byLabel] of Array.from(branches.entries())) {
		const kind = targets.get(parentId)?.kind ?? (parentId.split(":")[0] as LiveTargetKind);
		const top = Array.from(byLabel.values()).sort((a, b) => b.calls - a.calls).slice(0, FANOUT_LIMITS.level1PerTarget);
		// A model whose every call is the same operation ("chat") gains nothing
		// from a branch that says so. A lone branch elsewhere still tells you
		// something: which sub-agent, which route.
		if (kind === "model" && top.length === 1 && top[0].leaves.size === 0) continue;
		for (const b of top) {
			const id = `${parentId}›${b.label}`;
			fanout.push({ id, parentId, level: 1, kind, label: b.label, calls: b.calls, errors: b.errors });
			const leaves = Array.from(b.leaves.entries()).sort((x, y) => y[1].calls - x[1].calls).slice(0, FANOUT_LIMITS.level2PerBranch);
			for (const [label, leaf] of leaves) {
				fanout.push({ id: `${id}›${label}`, parentId: id, level: 2, kind, label, calls: leaf.calls, errors: leaf.errors });
			}
		}
	}
	fanout.sort((a, b) => a.level - b.level || b.calls - a.calls);
	const fanoutKept = fanout.slice(0, FANOUT_LIMITS.total);
	const fanoutIds = new Set(fanoutKept.map((f) => f.id));

	const eventCap = options.replay ? LIVE_LIMITS.replayEvents : LIVE_LIMITS.events;
	const perSourceCap = options.replay ? LIVE_LIMITS.replayEventsPerSource : LIVE_LIMITS.eventsPerSource;
	const eventsTruncated =
		events.length > eventCap ||
		results.some((r) => r.events.length >= perSourceCap || (r.usageEvents?.length ?? 0) >= perSourceCap);

	return {
		generatedAt: now.toISOString(),
		window,
		replay: Boolean(options.replay),
		includesComputers: Boolean(options.includesComputers),
		sources: results.map(({ source, ok, partial }) => ({
			id: source.id,
			projectName: source.projectName,
			environment: source.environment,
			isCurrentProject: source.isCurrentProject,
			ok,
			partial: Boolean(ok && partial),
		})),
		agents: Array.from(origins.values()).sort((a, b) => b.calls - a.calls),
		targets: keptTargets,
		edges: Array.from(edges.values()).sort((a, b) => b.calls - a.calls),
		events: events.slice(0, eventCap),
		eventsTruncated,
		violations: violations.slice(0, 500),
		// A leaf whose branch was cut by the overall cap is dropped with it.
		fanout: fanoutKept.filter((f) => f.level === 1 || fanoutIds.has(f.parentId)),
	};
}

/**
 * A deadline for one read. The signal cancels the HTTP request, and
 * `max_execution_time` stops the query on the server too, so a scan the page
 * has given up on does not keep loading the database.
 */
export interface QueryDeadline {
	signal: AbortSignal;
	maxExecutionSeconds: number;
}

export async function querySource<T>(source: TrafficSource, query: string, deadline?: QueryDeadline): Promise<T[]> {
	const pool = createClickhousePool(await readerConfigFor(source.config));
	const client = await pool.acquire();
	try {
		deadline?.signal.throwIfAborted();
		const result = await client.query({
			query,
			format: "JSONEachRow",
			clickhouse_settings: deadline
				? { readonly: "1", max_execution_time: deadline.maxExecutionSeconds }
				: { readonly: "1" },
			...(deadline ? { abort_signal: deadline.signal } : {}),
		});
		return ((await result.json()) as T[]) || [];
	} finally {
		pool.release(client);
	}
}

const MISSING_TABLE = /UNKNOWN_TABLE|doesn't exist|does not exist/i;

/** A table nobody has written yet is empty, not a failure. */
export async function queryOrEmpty<T>(source: TrafficSource, query: string, deadline?: QueryDeadline): Promise<T[]> {
	try {
		return await querySource<T>(source, query, deadline);
	} catch (err) {
		if (MISSING_TABLE.test(String(err))) return [];
		throw err;
	}
}

export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	return Promise.race([
		promise,
		new Promise<T>((_, reject) => {
			timer = setTimeout(() => reject(new Error("timeout")), ms);
		}),
	]).finally(() => clearTimeout(timer));
}

export interface ReadOptions {
	replay?: boolean;
	includeComputers?: boolean;
	violations?: ViolationAccess;
}

/** The value of a settled read, or `fallback` when it failed or ran out of time. */
function settledOr<T>(result: PromiseSettledResult<T>, fallback: T): T {
	return result.status === "fulfilled" ? result.value : fallback;
}

async function readSource(source: TrafficSource, windowSeconds: number, options: ReadOptions): Promise<SourceResult> {
	const eventLimit = options.replay ? LIVE_LIMITS.replayEventsPerSource : LIVE_LIMITS.eventsPerSource;
	// A database that has not answered in time is reported, not waited on, and
	// what it was still running is cancelled.
	const timeoutMs = sourceTimeoutMs(windowSeconds);
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	const deadline: QueryDeadline = { signal: controller.signal, maxExecutionSeconds: Math.ceil(timeoutMs / 1000) };
	const run = <T,>(query: string) => withTimeout(queryOrEmpty<T>(source, query, deadline), timeoutMs);
	try {
		const edgesRead = run<EdgeRow>(buildLiveEdgesQuery(windowSeconds));
		const eventsRead = run<EventRow>(buildLiveEventsQuery(windowSeconds, eventLimit));
		const computers = options.includeComputers
			? Promise.all([
					run<UsageRow>(buildComputerUsageQuery(source.id, windowSeconds)),
					run<UsageEventRow>(buildComputerUsageEventsQuery(source.id, windowSeconds, eventLimit)),
					run<SiteRow>(buildComputerSitesQuery(source.id, windowSeconds)),
					run<NetworkRow>(buildComputerNetworkQuery(source.id, windowSeconds)),
					run<ComputerRow>(buildComputerDevicesQuery(source.id)),
				])
			: Promise.resolve(null);
		const access = options.violations ?? NO_VIOLATION_ACCESS;
		const tables = (["guard", "injection", "policy"] as const).filter((t) => (t === "guard" ? access.guard : t === "injection" ? access.injection : access.policy));
		const findingsRead = access.sensitiveData ? run<FindingRow>(buildInspectionViolationsQuery(source.id, windowSeconds)) : Promise.resolve([] as FindingRow[]);
		const securityRead = Promise.all(
			tables.map((t) =>
				run<SecurityRow>(buildSecurityEventsQuery(t, source.id, windowSeconds)).then((rows) =>
					rows.map((r) => ({ ...r, kind: (t === "guard" ? "guard" : t) as LiveViolationSource }))
				)
			)
		);
		const fanoutRead = run<FanoutRow>(buildFanoutQuery(windowSeconds));

		// Only the map's own edges are required. Over a long window the other
		// reads scan the same week of spans; one that fails or runs out of time
		// leaves its part empty and marks the database incomplete, rather than
		// blanking the whole map.
		const [edges, events, collected, findings, security, fanout] = await Promise.allSettled([
			edgesRead,
			eventsRead,
			computers,
			findingsRead,
			securityRead,
			fanoutRead,
		]);
		if (edges.status === "rejected") throw edges.reason;
		const missed = [events, collected, findings, security, fanout].filter(
			(r): r is PromiseRejectedResult => r.status === "rejected"
		);
		if (missed.length) {
			agentsLogger.warn("organisation_traffic_source_partial", {
				err: String(missed[0].reason),
				sourceId: source.id,
				missedReads: missed.length,
			});
		}
		const [usage, usageEvents, sites, network, devices] = settledOr(collected, null) ?? [];
		return {
			source,
			ok: true,
			partial: missed.length > 0,
			edges: edges.value,
			events: settledOr(events, []),
			usage,
			usageEvents,
			sites,
			network,
			devices,
			findings: settledOr(findings, []),
			fanout: settledOr(fanout, []),
			security: settledOr(security, []).flat(),
		};
	} catch (err) {
		agentsLogger.error("organisation_traffic_source_failed", { err: String(err), sourceId: source.id });
		return { source, ok: false, edges: [], events: [] };
	} finally {
		clearTimeout(timer);
	}
}

export async function getOrganisationTraffic(
	sources: TrafficSource[],
	window: LiveWindow,
	options: ReadOptions = {}
): Promise<OrganisationTraffic> {
	const results: SourceResult[] = new Array(sources.length);
	let next = 0;
	const worker = async () => {
		while (next < sources.length) {
			const index = next++;
			results[index] = await readSource(sources[index], LIVE_WINDOWS[window], options);
		}
	};
	await Promise.all(Array.from({ length: Math.min(LIVE_LIMITS.parallel, sources.length) }, worker));
	return mergeOrganisationTraffic(results, window, { replay: options.replay, includesComputers: options.includeComputers });

}
