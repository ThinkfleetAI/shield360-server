import getMessage from "@/constants/messages";
import type { AlertScope } from "@/lib/alerts/scope";
import { Params } from "@/lib/infrastructure/sql";
import { LOG_SEVERITY_LEVELS, type LogSeverityLevel } from "@/lib/platform/logs/severity";
import { MAX_LOG_SEARCH_LENGTH } from "@/lib/platform/logs/filters";
import { PROBLEM_ID } from "@/lib/problems/shared";
import { isSloId } from "@/lib/slo/shared";
import { ToolError, clip, firstOf, flag, isoOf, listOf, oneOf, round, text, time, whole, type Args } from "./args";

// SHIELD: Shield360 MCP server — the tools an AI assistant (Claude Code,
// Cursor, Claude Desktop) can call to read Shield360's own data about the
// project and environment its API key belongs to.
//
// Each tool names the permission and the API path of the screen whose data it
// reads (`access`, `path`). Before it runs, the server asks the same question
// that screen's route asks (requireRouteAccess on that path: the permission,
// the product module and the role's view), as the key's creator in the key's
// project. A tool then reads through the same library function the screen's
// route uses, in the key's own scope. So nothing becomes reachable here that
// the screens do not already show that person.
//
// Every read is bounded by time and by count, and every answer is cut to a
// size an assistant can hold. Data minimization: no request or response
// bodies, prompts, completions, SQL statements, exception messages or
// credentials. A log line's body is included only where the environment's
// data retention setting already allows content (as in Rex), and cut short.
// Read only: no tool changes anything a person configured.

export type ToolContext = {
	/** The MCP request, carrying the verified API key's headers. */
	request: Request;
	/** The key's organisation, project and database config (alertScope), never ids from the arguments. */
	scope: AlertScope;
	now: Date;
};

export type AssistantTool = {
	name: string;
	title: string;
	description: string;
	inputSchema: Record<string, unknown>;
	/** The permission the screen's route asks for. */
	access: string;
	/** The screen's API path, for the module and role-view checks. */
	path: string;
	organisationWide?: boolean;
	run: (ctx: ToolContext, args: Args) => Promise<unknown>;
};

const SERVICE = /^[^\u0000-\u001f\u007f]{1,200}$/;
const SERVICE_HINT = "a service name as list_services shows it";
const TRACE_ID = /^[0-9a-fA-F]{32}$/;
const DAY_MS = 86_400_000;

const statusOf = (err: unknown) => (err && typeof err === "object" && "status" in err ? Number((err as { status?: unknown }).status) : 0);

/** A store's 404 as "not found"; anything else is passed up as a read failure (its text never is). */
function notFoundOr(err: unknown, what: string): never {
	if (statusOf(err) === 404) throw new ToolError(getMessage().ASSISTANT_MCP_NOT_FOUND(what));
	throw err;
}

const schema = (properties: Record<string, unknown>, required: string[] = []) => ({
	type: "object",
	properties,
	...(required.length ? { required } : {}),
	additionalProperties: false,
});

// ------------------------------------------------------------------ services

const LIST_RANGES = ["15m", "1h", "6h", "24h"] as const;
const DETAIL_RANGES = ["15m", "1h", "6h", "24h", "7d"] as const;

const listServices: AssistantTool = {
	name: "list_services",
	title: "List services with their health",
	description:
		"Every service sending traces in this environment with its RED health over the range: requests, requests per second, error rate (0-1), latency p50/p95/p99 in ms and Apdex. Use it first to see what is unhealthy.",
	inputSchema: schema({
		range: { type: "string", enum: LIST_RANGES, description: "How far back to look (default 1h)." },
		sort: { type: "string", enum: ["requests", "errors", "latency"], description: "Busiest, most failing or slowest (p95) first (default requests)." },
		limit: { type: "integer", minimum: 1, maximum: 100, description: "How many services (default 30)." },
	}),
	access: "observability.read",
	path: "/api/telemetry/services",
	async run(ctx, args) {
		const range = oneOf(args, "range", LIST_RANGES, "1h");
		const sort = oneOf(args, "sort", ["requests", "errors", "latency"] as const, "requests");
		const limit = whole(args, "limit", 1, 100, 30);
		const { servicesOverview } = await import("@/lib/apm/read");
		const overview = await servicesOverview(ctx.scope.databaseConfigId, range, ctx.now);
		const key = { requests: (s: { requests: number }) => s.requests, errors: (s: { errorRate: number }) => s.errorRate, latency: (s: { p95: number | null }) => s.p95 ?? -1 }[sort] as (s: unknown) => number;
		const sorted = [...overview.services].sort((a, b) => key(b) - key(a));
		const { items, more } = firstOf(sorted, limit);
		return {
			range,
			services: items.map((s) => ({
				service: s.service,
				environment: s.environment,
				requests: s.requests,
				perSecond: round(s.perSecond, 3),
				errorRate: round(s.errorRate),
				p50Ms: round(s.p50, 1),
				p95Ms: round(s.p95, 1),
				p99Ms: round(s.p99, 1),
				apdex: round(s.apdex, 3),
				lastSeen: isoOf(s.lastSeen),
				telemetrySource: s.telemetrySource,
			})),
			moreServices: more,
		};
	},
};

/** A service's series in at most `max` points: requests and errors summed, the worst p95 kept. */
function coarse(series: { at: number; requests: number; errorRate: number; p95: number | null }[], max: number) {
	const size = Math.max(1, Math.ceil(series.length / max));
	const out = [];
	for (let i = 0; i < series.length; i += size) {
		const group = series.slice(i, i + size);
		const requests = group.reduce((n, p) => n + p.requests, 0);
		const errors = group.reduce((n, p) => n + p.requests * p.errorRate, 0);
		const p95s = group.map((p) => p.p95).filter((v): v is number => typeof v === "number");
		out.push({ at: isoOf(group[0].at), requests, errorRate: round(requests ? errors / requests : 0), p95Ms: p95s.length ? round(Math.max(...p95s), 1) : null });
	}
	return out;
}

const getService: AssistantTool = {
	name: "get_service",
	title: "One service in detail",
	description:
		"One service over the range: requests, errors and p95 over time, its busiest operations, the databases and external hosts it calls, its error groups (operation, error type, count and an example trace id, no messages) and deploys seen.",
	inputSchema: schema(
		{
			service: { type: "string", description: "The service name, as list_services shows it." },
			range: { type: "string", enum: DETAIL_RANGES, description: "How far back to look (default 1h)." },
		},
		["service"]
	),
	access: "observability.read",
	path: "/api/telemetry/services/detail",
	async run(ctx, args) {
		const service = text(args, "service", SERVICE, SERVICE_HINT, true)!;
		const range = oneOf(args, "range", DETAIL_RANGES, "1h");
		const { serviceDetail } = await import("@/lib/apm/read");
		const d = await serviceDetail(ctx.scope.databaseConfigId, service, range, ctx.now);
		const requests = d.series.reduce((n, p) => n + p.requests, 0);
		const errors = d.series.reduce((n, p) => n + p.requests * p.errorRate, 0);
		const dep = (r: (typeof d.databases)[number]) => ({ target: clip(r.target, 120), operation: clip(r.operation, 120), calls: r.calls, errorRate: round(r.errorRate), p95Ms: round(r.p95, 1), timeShare: round(r.timeShare, 3) });
		return {
			service: d.service,
			range: d.range,
			requests,
			errorRate: round(requests ? errors / requests : 0),
			series: coarse(d.series, 24),
			operations: firstOf(
				[...d.operations].sort((a, b) => b.timeShare - a.timeShare),
				15
			).items.map((o) => ({ operation: clip(o.operation, 160), requests: o.requests, errorRate: round(o.errorRate), p50Ms: round(o.p50, 1), p95Ms: round(o.p95, 1), p99Ms: round(o.p99, 1), timeShare: round(o.timeShare, 3) })),
			databases: firstOf(d.databases, 10).items.map(dep),
			externals: firstOf(d.externals, 10).items.map(dep),
			errorGroups: firstOf(d.errors, 10).items.map((e) => ({ operation: clip(e.operation, 160), type: clip(e.type, 120), count: e.count, lastSeen: isoOf(e.lastSeen), exampleTraceId: e.traceId || null })),
			deploys: firstOf(d.deploys, 10).items.map((x) => ({ version: clip(x.version, 80), at: isoOf(x.at) })),
			...(d.partial?.length ? { partial: d.partial } : {}),
		};
	},
};

// ------------------------------------------------------------------ problems

const listProblems: AssistantTool = {
	name: "list_problems",
	title: "List problems",
	description:
		"Problems: the signals of one underlying fault (alerts, anomalies, error jumps, SLO burn, uptime) joined over the service map, each with the root-cause node a fixed rule chose. Open ones first. Filter by a service to ask what is wrong with it.",
	inputSchema: schema({
		status: { type: "string", enum: ["open", "closed", "all"], description: "Default open." },
		service: { type: "string", description: "Only problems whose root or affected nodes include this service." },
		limit: { type: "integer", minimum: 1, maximum: 50, description: "Default 20." },
	}),
	access: "observability.read",
	path: "/api/telemetry/problems",
	async run(ctx, args) {
		const status = oneOf(args, "status", ["open", "closed", "all"] as const, "open");
		const service = text(args, "service", SERVICE, SERVICE_HINT);
		const limit = whole(args, "limit", 1, 50, 20);
		const { listProblems: list } = await import("@/lib/problems/store");
		const result = await list(ctx.scope, status);
		const node = service ? `service:${service}` : null;
		const matching = node ? result.items.filter((p) => p.rootNode === node || p.affectedNodes.includes(node)) : result.items;
		const { items, more } = firstOf(matching, limit);
		return {
			counts: result.counts,
			problems: items.map((p) => ({
				id: p.id,
				status: p.status,
				severity: p.severity,
				title: clip(p.title, 200),
				rootCause: p.rootLabel,
				rootNode: p.rootNode,
				affectedServices: p.affectedServices,
				failedRequests: p.failedRequests,
				signals: p.signalCount,
				startedAt: p.startedAt,
				lastSignalAt: p.lastSignalAt,
				closedAt: p.closedAt,
				acknowledged: Boolean(p.acknowledgedAt),
			})),
			moreProblems: more,
		};
	},
};

const getProblem: AssistantTool = {
	name: "get_problem",
	title: "One problem with its root cause",
	description:
		"One problem by id: its root cause (the node, the rule that chose it, its metrics, the error types seen there and a change shortly before, if any), the nodes not chosen and why, the blast radius (callers affected, failed calls) and its signals.",
	inputSchema: schema({ problem_id: { type: "string", description: "The id list_problems returned." } }, ["problem_id"]),
	access: "observability.read",
	path: "/api/telemetry/problems",
	async run(ctx, args) {
		const id = text(args, "problem_id", PROBLEM_ID, "an id from list_problems", true)!;
		const [{ problemDetail }, { problemBrief }] = await Promise.all([import("@/lib/problems/store"), import("@/lib/problems/rex")]);
		const view = await problemDetail(ctx.scope, id).catch((err) => notFoundOr(err, "problem"));
		return {
			id: view.id,
			title: clip(view.title, 200),
			...problemBrief(view),
			...(view.summary ? { rexSummary: clip(view.summary.text, 1_500) } : {}),
		};
	},
};

// ------------------------------------------------------------------ traces

/** The most spans read for one trace (one more than shown, to say there are more). */
export const TRACE_MAX_SPANS = 500;
const TRACE_LIST_SPANS = 120;
const TRACE_AROUND_MS = 60 * 60_000;
const TRACE_DEFAULT_LOOKBACK_MS = DAY_MS;
const TRACE_MAX_AGE_MS = 30 * DAY_MS;

/**
 * One trace's spans in a bounded window, by its id (bloom-filter indexed),
 * with only the names, timings, status and a few low-risk attributes: never a
 * statement, a URL, a prompt or a message.
 */
export function buildTraceQuery(traceId: string, w: { since: Date; until: Date }): { sql: string; params: Record<string, unknown> } {
	const p = new Params();
	const sql = [
		"SELECT SpanId AS spanId, ParentSpanId AS parentSpanId, SpanName AS name, ServiceName AS service, SpanKind AS kind,",
		"  toUnixTimestamp64Milli(Timestamp) AS start, Duration / 1000000 AS ms, StatusCode AS status,",
		"  SpanAttributes['http.route'] AS route,",
		"  if(SpanAttributes['http.response.status_code'] != '', SpanAttributes['http.response.status_code'], SpanAttributes['http.status_code']) AS httpStatus,",
		"  if(SpanAttributes['db.system'] != '', SpanAttributes['db.system'], SpanAttributes['db.system.name']) AS db,",
		"  SpanAttributes['rpc.method'] AS rpc, SpanAttributes['gen_ai.request.model'] AS model",
		"FROM __TRACES__",
		`WHERE Timestamp >= fromUnixTimestamp64Milli(${p.add("Int64", w.since.getTime())})`,
		`  AND Timestamp <= fromUnixTimestamp64Milli(${p.add("Int64", w.until.getTime())})`,
		`  AND TraceId = ${p.add("String", traceId)}`,
		"ORDER BY Timestamp",
		`LIMIT ${TRACE_MAX_SPANS + 1}`,
	].join("\n");
	return { sql, params: p.values };
}

const isError = (status: unknown) => status === "Error" || status === "STATUS_CODE_ERROR";
const shortKind = (kind: unknown) => String(kind ?? "").replace(/^SPAN_KIND_/, "").toLowerCase() || null;

export function summarizeTrace(traceId: string, rows: Record<string, unknown>[]) {
	const capped = rows.length > TRACE_MAX_SPANS;
	const spans = rows.slice(0, TRACE_MAX_SPANS).map((r) => ({
		spanId: String(r.spanId ?? ""),
		parentSpanId: String(r.parentSpanId ?? "") || null,
		name: clip(r.name, 160),
		service: clip(r.service, 120),
		kind: shortKind(r.kind),
		start: Number(r.start) || 0,
		ms: round(Number(r.ms) || 0, 2) ?? 0,
		error: isError(r.status),
		...(r.route ? { route: clip(r.route, 160) } : {}),
		...(r.httpStatus ? { httpStatus: clip(r.httpStatus, 8) } : {}),
		...(r.db ? { db: clip(r.db, 40) } : {}),
		...(r.rpc ? { rpc: clip(r.rpc, 120) } : {}),
		...(r.model ? { model: clip(r.model, 80) } : {}),
	}));
	const first = Math.min(...spans.map((s) => s.start));
	const last = Math.max(...spans.map((s) => s.start + s.ms));
	const ids = new Set(spans.map((s) => s.spanId));
	const root = spans.find((s) => !s.parentSpanId) || spans.find((s) => !ids.has(s.parentSpanId || "")) || spans[0];
	const services = new Map<string, { spans: number; errors: number; ms: number }>();
	for (const s of spans) {
		const entry = services.get(s.service) || { spans: 0, errors: 0, ms: 0 };
		entry.spans += 1;
		entry.errors += s.error ? 1 : 0;
		entry.ms += s.ms;
		services.set(s.service, entry);
	}
	const view = ({ start, ...s }: (typeof spans)[number]) => ({ ...s, offsetMs: round(start - first, 1) });
	return {
		traceId,
		root: root ? { name: root.name, service: root.service, ms: root.ms, error: root.error } : null,
		startedAt: isoOf(first),
		durationMs: round(last - first, 1),
		spanCount: spans.length,
		moreSpans: capped,
		errorCount: spans.filter((s) => s.error).length,
		services: Array.from(services.entries())
			.map(([service, v]) => ({ service, spans: v.spans, errors: v.errors, totalMs: round(v.ms, 1) }))
			.sort((a, b) => b.totalMs! - a.totalMs!)
			.slice(0, 30),
		errorSpans: spans.filter((s) => s.error).slice(0, 15).map(view),
		slowestSpans: [...spans].sort((a, b) => b.ms - a.ms).slice(0, 15).map(view),
		spans: spans.slice(0, TRACE_LIST_SPANS).map(view),
		moreSpansListed: Math.max(0, spans.length - TRACE_LIST_SPANS),
	};
}

const getTrace: AssistantTool = {
	name: "get_trace",
	title: "One trace, summarized",
	description:
		"One trace by its 32-hex-character id, summarized: the root span, total duration, services with their span and error counts, the error spans, the slowest spans and the first spans in time order (names, timings, status, route, HTTP status, database system, model). Span contents are never included. Give `at` (any time near the trace) for traces older than a day.",
	inputSchema: schema(
		{
			trace_id: { type: "string", description: "32 hex characters." },
			at: { type: "string", description: "ISO 8601 time near the trace (searched one hour either side); default: the last 24 hours." },
		},
		["trace_id"]
	),
	access: "traces.read",
	path: "/api/telemetry/trace",
	async run(ctx, args) {
		const traceId = text(args, "trace_id", TRACE_ID, "32 hex characters", true)!.toLowerCase();
		const at = time(args, "at", ctx.now, TRACE_MAX_AGE_MS);
		const w = at
			? { since: new Date(at.getTime() - TRACE_AROUND_MS), until: new Date(Math.min(ctx.now.getTime(), at.getTime() + TRACE_AROUND_MS)) }
			: { since: new Date(ctx.now.getTime() - TRACE_DEFAULT_LOOKBACK_MS), until: ctx.now };
		const { query } = await import("@/lib/apm/read");
		const rows = await query(ctx.scope.databaseConfigId, buildTraceQuery(traceId, w));
		if (!rows.length) throw new ToolError(getMessage().ASSISTANT_MCP_NOT_FOUND("trace"));
		return { window: { since: w.since.toISOString(), until: w.until.toISOString() }, ...summarizeTrace(traceId, rows) };
	},
};

// ------------------------------------------------------------------ logs

/** The SeverityText values each level reads, for the list filter (lower(SeverityText) IN …). */
const SEVERITY_TEXTS: Record<LogSeverityLevel, string[]> = {
	trace: ["trace"],
	debug: ["debug"],
	info: ["info", "information", "notice"],
	warn: ["warn", "warning"],
	error: ["error", "err"],
	fatal: ["fatal", "critical", "crit", "alert", "emergency", "emerg", "panic"],
};
const LOG_MAX_WINDOW_MS = DAY_MS;
const LOG_BODY_CHARS = 500;
const LOG_ATTRIBUTE_KEYS = 30;

function trimAttributes(value: unknown): Record<string, string> {
	if (!value || typeof value !== "object") return {};
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, LOG_ATTRIBUTE_KEYS)) out[clip(k, 100)] = clip(typeof v === "string" ? v : JSON.stringify(v), 200);
	return out;
}

const searchLogs: AssistantTool = {
	name: "search_logs",
	title: "Search logs",
	description:
		"Log lines, newest first, in a window of at most 24 hours: time, severity, service, trace and span ids. Filter by service, severity, a trace id or text in the message. A line's message and attributes are included only where this environment's data retention setting allows content; otherwise only their size and attribute names.",
	inputSchema: schema({
		service: { type: "string" },
		severities: { type: "array", items: { type: "string", enum: LOG_SEVERITY_LEVELS }, description: "e.g. [\"error\", \"fatal\"]." },
		search: { type: "string", description: `Text the message contains (at most ${MAX_LOG_SEARCH_LENGTH} characters).` },
		trace_id: { type: "string", description: "Only this trace's lines." },
		minutes: { type: "integer", minimum: 1, maximum: 1440, description: "How far back from `until` (default 60)." },
		until: { type: "string", description: "ISO 8601 end of the window (default now; within the last 30 days)." },
		limit: { type: "integer", minimum: 1, maximum: 50, description: "Default 20." },
	}),
	access: "logs.read",
	path: "/api/telemetry/logs",
	async run(ctx, args) {
		const service = text(args, "service", SERVICE, SERVICE_HINT);
		const severities = listOf(args, "severities", LOG_SEVERITY_LEVELS, LOG_SEVERITY_LEVELS.length);
		const search = text(args, "search", new RegExp(`^[^\\u0000-\\u001f\\u007f]{1,${MAX_LOG_SEARCH_LENGTH}}$`), `text of at most ${MAX_LOG_SEARCH_LENGTH} characters on one line`);
		const traceId = text(args, "trace_id", TRACE_ID, "32 hex characters")?.toLowerCase();
		const minutes = whole(args, "minutes", 1, LOG_MAX_WINDOW_MS / 60_000, 60);
		const until = time(args, "until", ctx.now, 30 * DAY_MS) ?? ctx.now;
		const limit = whole(args, "limit", 1, 50, 20);
		const start = new Date(until.getTime() - minutes * 60_000);

		const [{ getLogs }, { validateMetricsRequest, validateMetricsRequestType }, { logLineView }, { rexContentAllowed }] = await Promise.all([
			import("@/lib/platform/logs/read"),
			import("@/helpers/server/platform"),
			import("@/lib/platform/chat/context-tools"),
			import("@/lib/platform/chat/rex-panel-gate"),
		]);
		const params: Record<string, unknown> = {
			timeLimit: { start: start.toISOString(), end: until.toISOString(), type: "CUSTOM" },
			limit,
			offset: 0,
			sorting: {},
			selectedConfig: {
				...(service ? { services: [service] } : {}),
				...(severities.length ? { severities: severities.flatMap((s) => SEVERITY_TEXTS[s]) } : {}),
				...(search ? { search } : {}),
				...(traceId ? { traceIds: [traceId] } : {}),
			},
			// The key's own database config; the facade also resolves it from the verified key.
			dbConfigId: ctx.scope.databaseConfigId,
		};
		const validation = validateMetricsRequest(params, validateMetricsRequestType.GET_ALL);
		if (!validation.success) throw new ToolError(getMessage().ASSISTANT_MCP_INVALID_ARGUMENT("minutes", String(validation.err || "")));
		const [result, contentAllowed] = await Promise.all([getLogs(params as never), rexContentAllowed(ctx.scope.databaseConfigId)]);
		if (result.err) throw new Error("log read failed");
		const records = (result.records || []).slice(0, limit) as Record<string, unknown>[];
		return {
			window: { since: start.toISOString(), until: until.toISOString() },
			contentShown: contentAllowed,
			lines: records.map((r) => {
				const line = logLineView(r, contentAllowed) as Record<string, unknown>;
				if (contentAllowed) {
					return { ...line, body: clip(line.body, LOG_BODY_CHARS), attributes: trimAttributes(line.attributes), resource: trimAttributes(line.resource) };
				}
				return {
					...line,
					attributeKeys: (line.attributeKeys as string[] | undefined)?.slice(0, LOG_ATTRIBUTE_KEYS),
					resourceKeys: (line.resourceKeys as string[] | undefined)?.slice(0, LOG_ATTRIBUTE_KEYS),
				};
			}),
			matched: result.total,
		};
	},
};

// ------------------------------------------------------------------ SLOs

const listSlos: AssistantTool = {
	name: "list_slos",
	title: "List SLOs with their status",
	description:
		"The service level objectives of this environment: target, window, current SLI, the share of the error budget left (below 0 once overspent), the last hour's burn rate (1 spends the budget exactly by the window's end) and status.",
	inputSchema: schema({ service: { type: "string", description: "Only this service's SLOs." } }),
	access: "observability.read",
	path: "/api/telemetry/slos",
	async run(ctx, args) {
		const service = text(args, "service", SERVICE, SERVICE_HINT);
		const { listSlos: list } = await import("@/lib/slo/store");
		const result = await list(ctx.scope, { service: service ?? null });
		const { items, more } = firstOf(result.items, 50);
		return {
			slos: items.map((s) => ({
				id: s.id,
				name: clip(s.name, 160),
				service: s.service,
				indicator: s.indicator,
				target: s.target,
				windowDays: s.windowDays,
				status: s.snapshot?.status ?? null,
				sli: round(s.snapshot?.sli ?? null, 5),
				budgetRemaining: round(s.snapshot?.budgetRemaining ?? null),
				burnRate: round(s.snapshot?.burnRate ?? null, 3),
				complete: s.snapshot?.complete ?? false,
				refreshedAt: s.refreshedAt,
				readFailed: Boolean(s.lastError),
			})),
			moreSlos: more,
		};
	},
};

const getSlo: AssistantTool = {
	name: "get_slo",
	title: "One SLO with its burn",
	description: "One SLO by id: its target and window, SLI, error budget, burn rates per alerting tier, its last 24 hourly points and the burn-rate alerts that fired.",
	inputSchema: schema({ slo_id: { type: "string", description: "The id list_slos returned." } }, ["slo_id"]),
	access: "observability.read",
	path: "/api/telemetry/slos",
	async run(ctx, args) {
		const raw = args.slo_id;
		if (!isSloId(raw)) throw new ToolError(getMessage().ASSISTANT_MCP_INVALID_ARGUMENT("slo_id", "an id from list_slos"));
		const { sloDetail } = await import("@/lib/slo/store");
		const view = await sloDetail(ctx.scope, raw).catch((err) => notFoundOr(err, "SLO"));
		return {
			id: view.id,
			name: clip(view.name, 160),
			service: view.service,
			indicator: view.indicator,
			latencyThresholdMs: view.latencyThresholdMs,
			target: view.target,
			windowDays: view.windowDays,
			snapshot: view.snapshot,
			refreshedAt: view.refreshedAt,
			recentPoints: view.points.slice(-24),
			alerts: view.alerts.slice(0, 20).map((a) => ({ id: a.id, severity: a.severity, status: a.status, firedAt: a.firedAt, resolvedAt: a.resolvedAt })),
			burnRateRules: view.rules.slice(0, 20).map((r) => ({ id: r.id, enabled: r.enabled, alertOn: r.alertOn })),
		};
	},
};

// ------------------------------------------------------------------ security

const COMMAND_WINDOW_VALUES = ["1h", "24h", "7d"] as const;

const securityEvents: AssistantTool = {
	name: "security_events",
	title: "Recent security events",
	description:
		"Security in this environment over the window: runtime protection (RASP) attacks by type, AI app security findings by check, data protection (guard) decisions, open AI analyst findings, the apps involved, and the latest events (type, app, time, severity, label). Labels and counts only: never an input, a snippet, a prompt or a person. Each part only where your role allows its page.",
	inputSchema: schema({
		window: { type: "string", enum: COMMAND_WINDOW_VALUES, description: "Default 24h." },
		limit: { type: "integer", minimum: 1, maximum: 50, description: "How many latest events (default 20)." },
	}),
	access: "command.read",
	path: "/api/command/security",
	organisationWide: true,
	async run(ctx, args) {
		const window = oneOf(args, "window", COMMAND_WINDOW_VALUES, "24h");
		const limit = whole(args, "limit", 1, 50, 20);
		const [{ commandProjects }, { getCommandSecurity }] = await Promise.all([import("@/lib/command/projects"), import("@/lib/command/security")]);
		// The organisation-wide summary narrowed to the key's own project and
		// environment: commandProjects only lists configs the key's creator holds
		// a grant on, with the grants they hold in that project.
		const projects = (await commandProjects(ctx.scope.userId, ctx.scope.organisationId))
			.filter((p) => p.projectId === ctx.scope.projectId)
			.map((p) => ({ ...p, sources: p.sources.filter((s) => s.id === ctx.scope.databaseConfigId) }))
			.filter((p) => p.sources.length);
		if (!projects.length) return { window, note: getMessage().ASSISTANT_MCP_NOT_ALLOWED, feed: [] };
		const s = await getCommandSecurity({ projects, window, now: ctx.now });
		const apps = <T extends { app: string }>(list: T[] | undefined) => (list || []).slice(0, 10).map(({ app, ...rest }) => ({ app, ...strip(rest) }));
		return {
			window: s.window,
			generatedAt: s.generatedAt,
			runtimeProtection: s.rasp && { events: s.rasp.events, blocked: s.rasp.blocked, monitored: s.rasp.monitored, byAttack: s.rasp.byAttack.slice(0, 15), topApps: apps(s.rasp.topApps), topRoutes: s.rasp.topRoutes.slice(0, 10).map((r) => ({ app: r.app, method: r.method, route: clip(r.route, 160), events: r.events, blocked: r.blocked })) },
			aiSecurity: s.aiSecurity && { events: s.aiSecurity.events, enforced: s.aiSecurity.enforced, byCheck: s.aiSecurity.byCheck, topApps: apps(s.aiSecurity.topApps) },
			dataProtection: s.guard && { events: s.guard.events, byOutcome: s.guard.byOutcome, topApps: apps(s.guard.topApps) },
			analystFindings: s.analyst,
			latest: s.feed.slice(0, limit).map((f) => ({ id: f.id, type: f.type, app: f.app, at: f.at, severity: f.severity, title: clip(f.title, 200) })),
			restricted: s.projects.flatMap((p) => p.restricted),
			unavailable: s.projects.some((p) => p.status !== "ok"),
		};
	},
};

/** A command row without the project fields (the key's own project, always). */
function strip<T extends Record<string, unknown>>(row: T): Record<string, unknown> {
	const { projectId: _p, projectName: _n, databaseConfigId: _d, environment: _e, ...rest } = row as Record<string, unknown>;
	return rest;
}

// ------------------------------------------------------------------ spend

const aiSpend: AssistantTool = {
	name: "ai_spend",
	title: "AI spend by app and model",
	description:
		"What instrumented apps' AI calls cost in this environment over the last days, by app and model: priced usage (tokens at the model's prices, an estimate), calls and tokens. Bills from connected AI vendors and seats are on the Costs page and are not in these numbers.",
	inputSchema: schema({
		days: { type: "integer", minimum: 1, maximum: 30, description: "Default 7." },
		app: { type: "string", description: "Only this app (service)." },
		group_by: { type: "string", enum: ["app", "model", "app_model"], description: "Default app_model." },
		limit: { type: "integer", minimum: 1, maximum: 100, description: "Default 30." },
	}),
	access: "costs.read",
	path: "/api/costs/applications",
	async run(ctx, args) {
		const days = whole(args, "days", 1, 30, 7);
		const app = text(args, "app", SERVICE, SERVICE_HINT);
		const groupBy = oneOf(args, "group_by", ["app", "model", "app_model"] as const, "app_model");
		const limit = whole(args, "limit", 1, 100, 30);
		const window = { start: new Date(ctx.now.getTime() - days * DAY_MS), end: ctx.now };
		const { readAppUsage } = await import("@/lib/platform/spend/app-cost");
		const rows = await readAppUsage(ctx.scope.databaseConfigId, window, app ? { app } : {});
		const groups = new Map<string, { app?: string; provider?: string; model?: string; amountUsd: number; calls: number; tokens: number }>();
		for (const r of rows) {
			const key = groupBy === "app" ? r.app : groupBy === "model" ? `${r.provider}\u0000${r.model}` : `${r.app}\u0000${r.provider}\u0000${r.model}`;
			const g = groups.get(key) || {
				...(groupBy !== "model" ? { app: r.app } : {}),
				...(groupBy !== "app" ? { provider: r.provider, model: r.model } : {}),
				amountUsd: 0,
				calls: 0,
				tokens: 0,
			};
			g.amountUsd += r.amount;
			g.calls += r.calls;
			g.tokens += r.tokens;
			groups.set(key, g);
		}
		const sorted = Array.from(groups.values()).sort((a, b) => b.amountUsd - a.amountUsd);
		const { items, more } = firstOf(sorted, limit);
		return {
			measure: "priced usage (estimate, USD)",
			window: { since: window.start.toISOString(), until: window.end.toISOString() },
			totalUsd: round(rows.reduce((n, r) => n + r.amount, 0), 4),
			calls: rows.reduce((n, r) => n + r.calls, 0),
			tokens: rows.reduce((n, r) => n + r.tokens, 0),
			rows: items.map((g) => ({ ...g, amountUsd: round(g.amountUsd, 4) })),
			moreRows: more,
		};
	},
};

// ------------------------------------------------------------------ alerts

const ALERT_STATUSES = ["open", "acknowledged", "resolved", "all"] as const;

const alerts: AssistantTool = {
	name: "alerts",
	title: "Alerts and alert rules",
	description: "Alerts of this project, newest first (open by default: firing and not acknowledged), and its alert rules with whether each is firing now.",
	inputSchema: schema({
		status: { type: "string", enum: ALERT_STATUSES, description: "Default open." },
		severity: { type: "string", enum: ["info", "warning", "critical"] },
		include_rules: { type: "boolean", description: "Also list the alert rules (default true)." },
		limit: { type: "integer", minimum: 1, maximum: 50, description: "Default 20." },
	}),
	access: "alerts.read",
	path: "/api/alerting/events",
	async run(ctx, args) {
		const status = oneOf(args, "status", ALERT_STATUSES, "open");
		const severity = oneOf(args, "severity", ["info", "warning", "critical", ""] as const, "");
		const includeRules = flag(args, "include_rules", true);
		const limit = whole(args, "limit", 1, 50, 20);
		const { listAlerts, listRules } = await import("@/lib/alerts/service");
		const [inbox, rules] = await Promise.all([listAlerts(ctx.scope, { status, ...(severity ? { severity } : {}), limit }), includeRules ? listRules(ctx.scope) : Promise.resolve(null)]);
		return {
			counts: inbox.counts,
			alerts: inbox.items.map((a) => ({
				id: a.id,
				kind: a.kind,
				severity: a.severity,
				status: a.status,
				title: clip(a.title, 200),
				ruleId: a.ruleId,
				occurrences: a.occurrences,
				value: a.value,
				firedAt: a.firedAt,
				lastSeenAt: a.lastSeenAt,
				resolvedAt: a.resolvedAt,
				acknowledged: Boolean(a.acknowledgedAt),
			})),
			moreAlerts: Boolean(inbox.nextCursor),
			...(rules
				? (() => {
						const { items, more } = firstOf(
							[...rules].sort((a, b) => Number(b.firing) - Number(a.firing)),
							50
						);
						return {
							rules: items.map((r) => ({ id: r.id, name: clip(r.name, 160), type: r.type, severity: r.severity, enabled: r.enabled, firing: r.firing, lastEvaluatedAt: r.lastEvaluatedAt, lastValue: r.lastValue })),
							moreRules: more,
						};
					})()
				: {}),
		};
	},
};

// ------------------------------------------------------------------ resources

const describeResource: AssistantTool = {
	name: "describe_resource",
	title: "Describe a host, node or pod",
	description:
		"One host, Kubernetes node or pod, merged from every source that reported it in the last hour (SDKs, collector, Kubernetes, eBPF): its names, identifiers, sources, the services it carried and its attributes (conflicting values kept).",
	inputSchema: schema(
		{
			kind: { type: "string", enum: ["host", "node", "pod"] },
			name: { type: "string" },
			namespace: { type: "string", description: "Required for a pod." },
		},
		["kind", "name"]
	),
	access: "observability.read",
	path: "/api/telemetry/infrastructure/resource",
	async run(ctx, args) {
		const q = new URLSearchParams();
		for (const field of ["kind", "name", "namespace"]) {
			const v = args[field];
			if (v !== undefined && v !== null && typeof v !== "string") throw new ToolError(getMessage().ASSISTANT_MCP_INVALID_ARGUMENT(field, "text"));
			if (typeof v === "string") q.set(field, v.trim());
		}
		const [{ parseDetailRequest }, { resourceOf }] = await Promise.all([import("@/lib/infrastructure/detail-request"), import("@/lib/resources/read")]);
		const parsed = parseDetailRequest(q);
		if ("error" in parsed) throw new ToolError(parsed.error);
		const view = await resourceOf(ctx.scope.databaseConfigId, parsed.target, ctx.now);
		const r = view.resource;
		return {
			type: view.type,
			found: Boolean(r),
			window: { since: view.since, until: view.until },
			resource: r && {
				id: clip(r.id, 200),
				label: clip(r.label, 200),
				names: r.names.slice(0, 10),
				identifiers: r.identifiers.slice(0, 10),
				sources: r.sources,
				services: r.services.slice(0, 20),
				lastSeen: r.lastSeen,
				matchedByName: r.matchedByName,
				ambiguous: r.ambiguous,
				attributes: r.attributes.slice(0, 60).map((a) => ({ key: clip(a.key, 100), values: a.values.slice(0, 3).map((v) => clip((v as { value?: unknown }).value ?? v, 200)), conflict: a.conflict })),
				moreAttributes: Math.max(0, r.attributes.length - 60),
			},
			othersWithSameName: view.others.slice(0, 5).map((o) => ({ id: clip(o.id, 200), label: clip(o.label, 200), sources: o.sources })),
			...(view.partial?.length ? { partial: view.partial } : {}),
		};
	},
};

/** Every tool, in the order tools/list shows them. */
export const ASSISTANT_TOOLS: readonly AssistantTool[] = Object.freeze([
	listServices,
	getService,
	listProblems,
	getProblem,
	getTrace,
	searchLogs,
	listSlos,
	getSlo,
	alerts,
	securityEvents,
	aiSpend,
	describeResource,
]);

export function toolNamed(name: unknown): AssistantTool | undefined {
	return typeof name === "string" ? ASSISTANT_TOOLS.find((t) => t.name === name) : undefined;
}
