import type { ModuleId } from "@/lib/modules/catalog";
import type { WorkspaceId } from "@/lib/workspaces/catalog";
import { EXCLUDE_CODING_AGENT_WHERE } from "@/helpers/server/platform";
import { attributeNotEmptySql } from "@/lib/clickhouse-attribute";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { VENDOR_COSTS_TABLE } from "@/lib/platform/spend/table-details";
import { appCostExprs, rollupAppCostExprs } from "@/lib/platform/spend/app-cost-rollup";
import { APP_NAME_SQL } from "@/lib/platform/spend/app-cost";
import { ERROR_STATUS_CODES, finiteFloat, ROLLUP_HOURLY_TABLE } from "@/lib/platform/telemetry/trace-rollups/schema";
import { EDGE_SERVICE } from "@/lib/security/edge-traffic/shared";
import { EDGE_EVENT_NAME, EDGE_RULES, EDGE_RULES_OF } from "@/lib/security/runtime-events/shared";

// SHIELD: query engine — the data PromQL can address, as metric-like series.
//
// One registry for every workspace. Each source says which workspace's data it
// is, the module an organisation must hold and the permission a person must
// have to read it (lib/query/access.ts enforces both per request, whatever page
// asked), and how its rows become samples: the table, the time column, a value
// per row and a fixed set of labels, each a fixed SQL expression.
//
// Nothing a request sends is ever spliced into this SQL: label names are
// looked up here (an unknown label is the empty string, as in PromQL), and
// every value, regex and OTel metric or attribute name is a bound parameter
// (sql.ts).
//
// Kinds:
//   events   each row is an event (a span, a log line, a WAF match, a cost
//            line) adding `value` to a counter that starts at zero: read it
//            with rate(), increase(), sum_over_time() or count_over_time().
//   gauge    sampled values (OTel gauges): read bare, or with *_over_time().
//   counter  sampled running totals (OTel sums and histogram buckets):
//            rate(), irate(), increase(); resets are handled per series.
//
// Labels about people (`person`) and client addresses (`client_network`) are
// pseudonyms unless the reader may see them where the pages show them: people
// with collector.read, addresses with the permissions that may block them
// (lib/platform/edge/block-address.ts). Nothing else about a person is a label.

export type SourceKind = "events" | "gauge" | "counter";
export type TimeType = "dt64" | "dt" | "date";

/** Labels that are pseudonyms unless the reader may see them. */
export type SensitiveLabel = "person" | "address";

export type StaticSource = {
	name: string;
	workspace: WorkspaceId;
	module: ModuleId;
	permission: string;
	kind: "events";
	/** Message key (en.ts) describing the series. */
	help: string;
	unit?: string;
	/** FROM clause: fixed text only. `otel_*` names are rewritten to the data source's tables when it has its own. */
	from: string;
	/** Collector tables: rows carry the tenant, bound as {tenant:String}. */
	tenant?: boolean;
	time: { column: string; type: TimeType };
	value: string;
	where: readonly string[];
	labels: Readonly<Record<string, string>>;
	sensitive?: Readonly<Record<string, SensitiveLabel>>;
	/** A Prometheus-style `_bucket` series: one row per bound, `le` the bound, value 1 when the row's value is at most it. */
	buckets?: { bounds: readonly number[]; of: string };
	/** The hourly span rollup, read instead of raw spans for whole-hour windows it covers. */
	rollup?: { value: string; where: readonly string[]; labels: Readonly<Record<string, string>> };
};

const ENGINEERING = { workspace: "engineering" as const, module: "observability" as ModuleId };
const SECURITY = { workspace: "security" as const, module: "security" as ModuleId, permission: "compliance.dataprotection.view" };
const FINANCE = { workspace: "finance" as const, module: "finance" as ModuleId, permission: "costs.read" };
// SHIELD: three-pillar consolidation — compliance sources belong to the security workspace now.
const COMPLIANCE = { workspace: "security" as const, module: "compliance" as ModuleId, permission: "compliance.read" };

const q = (value: string) => `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
const list = (values: readonly string[]) => values.map(q).join(", ");

const SPAN_STATUS = `multiIf(StatusCode IN (${list(ERROR_STATUS_CODES)}), 'error', StatusCode IN ('Ok', 'OK', 'STATUS_CODE_OK'), 'ok', 'unset')`;
const SPAN_KIND = `lower(replaceRegexpOne(toString(SpanKind), '^SPAN_KIND_', ''))`;
const ENVIRONMENT = "ResourceAttributes['deployment.environment']";
/** Latency bounds of span_duration_seconds_bucket, in seconds. */
export const SPAN_DURATION_BOUNDS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10] as const;

const SPANS_BASE = {
	...ENGINEERING,
	permission: "traces.read",
	kind: "events" as const,
	from: "otel_traces",
	time: { column: "Timestamp", type: "dt64" as const },
	where: [EXCLUDE_CODING_AGENT_WHERE],
	labels: { service: "ServiceName", operation: "SpanName", kind: SPAN_KIND, status: SPAN_STATUS, environment: ENVIRONMENT },
};

const SPAN_ROLLUP_LABELS = {
	service: "ServiceName",
	operation: "SpanName",
	status: SPAN_STATUS,
	environment: "environment",
};

const edgeEvent = (key: string) => `ev_attrs['${key}']`;
const EDGE_CATEGORY = `multiIf(${Object.entries(EDGE_RULES_OF)
	.map(([category, rules]) => `${edgeEvent("shield360.edge.rule")} IN (${list(rules)}), ${q(category)}`)
	.join(", ")}, 'other')`;
const EDGE_DECISION = `multiIf(endsWith(${edgeEvent("shield360.edge.rule")}, '.failed'), 'failed', ${edgeEvent("shield360.edge.rule")} = 'waf.blocked' OR ${edgeEvent("shield360.edge.decision")} IN ('blocked', 'challenged'), 'blocked', 'monitored')`;
const EDGE_STATUS = "toUInt16OrZero(SpanAttributes['http.response.status_code'])";

function costSources(): StaticSource[] {
	const e = appCostExprs();
	const rollup = rollupAppCostExprs(e);
	const app = APP_NAME_SQL;
	return [
		{
			...FINANCE,
			name: "ai_usage_cost_usd_total",
			kind: "events",
			help: "QUERY_SOURCE_AI_USAGE_COST",
			unit: "USD",
			from: "otel_traces",
			time: { column: "Timestamp", type: "dt64" },
			value: finiteFloat(e.cost),
			where: [attributeNotEmptySql(e.cost), EXCLUDE_CODING_AGENT_WHERE],
			labels: { app, provider: e.provider, model: e.model, environment: ENVIRONMENT, basis: "'estimated'" },
			...(rollup
				? {
						rollup: {
							value: "cost_sum",
							where: ["is_coding_agent = 0", "has_cost = 1"],
							labels: {
								app: "coalesce(nullIf(ServiceName, ''), nullIf(resource_service_name, ''), nullIf(application_name, ''), '')",
								provider: rollup.provider,
								model: rollup.model,
								environment: "environment",
								basis: "'estimated'",
							},
						},
					}
				: {}),
		},
		{
			...FINANCE,
			name: "ai_tokens_total",
			kind: "events",
			help: "QUERY_SOURCE_AI_TOKENS",
			from: "otel_traces",
			time: { column: "Timestamp", type: "dt64" },
			value: `toFloat64(toInt64OrZero(${e.input}) + toInt64OrZero(${e.output}))`,
			where: [attributeNotEmptySql(e.model), EXCLUDE_CODING_AGENT_WHERE],
			labels: { app, provider: e.provider, model: e.model, environment: ENVIRONMENT },
		},
	];
}

function staticSources(): StaticSource[] {
	return [
		// Engineering: request rate, error rate and latency from spans; log volume.
		{
			...SPANS_BASE,
			name: "spans_total",
			help: "QUERY_SOURCE_SPANS",
			value: "1",
			rollup: { value: "toFloat64(span_count)", where: ["is_coding_agent = 0"], labels: SPAN_ROLLUP_LABELS },
		},
		{ ...SPANS_BASE, name: "span_duration_seconds_sum", help: "QUERY_SOURCE_SPAN_DURATION_SUM", unit: "s", value: "Duration / 1e9" },
		{ ...SPANS_BASE, name: "span_duration_seconds_count", help: "QUERY_SOURCE_SPAN_DURATION_COUNT", value: "1" },
		{
			...SPANS_BASE,
			name: "span_duration_seconds_bucket",
			help: "QUERY_SOURCE_SPAN_DURATION_BUCKET",
			value: "1",
			buckets: { bounds: SPAN_DURATION_BOUNDS, of: "Duration / 1e9" },
		},
		{
			...ENGINEERING,
			permission: "logs.read",
			name: "log_records_total",
			kind: "events",
			help: "QUERY_SOURCE_LOGS",
			from: "otel_logs",
			time: { column: "Timestamp", type: "dt64" },
			value: "1",
			where: [],
			labels: { service: "ServiceName", severity: "lower(SeverityText)", environment: ENVIRONMENT },
		},

		// Security: Edge (WAF, bots, rate limits…), runtime protection, AI security, detections.
		{
			...SECURITY,
			name: "edge_events_total",
			kind: "events",
			help: "QUERY_SOURCE_EDGE_EVENTS",
			from: "otel_traces ARRAY JOIN Events.Timestamp AS ev_ts, Events.Name AS ev_name, Events.Attributes AS ev_attrs",
			time: { column: "ev_ts", type: "dt64" },
			value: "1",
			where: [`has(Events.Name, ${q(EDGE_EVENT_NAME)})`, `ev_name = ${q(EDGE_EVENT_NAME)}`, `${edgeEvent("shield360.edge.rule")} IN (${list(EDGE_RULES)})`],
			labels: {
				category: EDGE_CATEGORY,
				rule: edgeEvent("shield360.edge.rule"),
				decision: EDGE_DECISION,
				route: edgeEvent("shield360.edge.route"),
				app: edgeEvent("shield360.rasp.app"),
				host: "SpanAttributes['server.address']",
				country: edgeEvent("shield360.edge.geo.country"),
				client_network: edgeEvent("shield360.edge.client.network"),
			},
			sensitive: { client_network: "address" },
		},
		{
			...SECURITY,
			name: "edge_requests_total",
			kind: "events",
			help: "QUERY_SOURCE_EDGE_REQUESTS",
			from: "otel_traces",
			time: { column: "Timestamp", type: "dt64" },
			value: "1",
			where: [`ServiceName = ${q(EDGE_SERVICE)}`, "SpanKind IN ('Server', 'SPAN_KIND_SERVER')"],
			labels: {
				route: "SpanAttributes['shield360.edge.route']",
				app: "SpanAttributes['shield360.rasp.app']",
				host: "SpanAttributes['server.address']",
				status_class: `multiIf(${EDGE_STATUS} >= 500, '5xx', ${EDGE_STATUS} >= 400, '4xx', ${EDGE_STATUS} >= 300, '3xx', '2xx')`,
				client_kind: "SpanAttributes['shield360.edge.client.kind']",
				country: "SpanAttributes['shield360.edge.geo.country']",
				client_network: "SpanAttributes['shield360.edge.client.network']",
			},
			sensitive: { client_network: "address" },
		},
		{
			...SECURITY,
			name: "rasp_events_total",
			kind: "events",
			help: "QUERY_SOURCE_RASP",
			from: `${COLLECTOR_TABLES.raspEvents} FINAL`,
			tenant: true,
			time: { column: "occurred_at", type: "dt64" },
			value: "toFloat64(greatest(count, 1))",
			where: [],
			labels: { app: "app", attack: "attack", rule: "rule", decision: "decision", mode: "mode", route: "route", method: "method", framework: "framework", language: "language" },
		},
		{
			...SECURITY,
			name: "ai_security_events_total",
			kind: "events",
			help: "QUERY_SOURCE_AI_SECURITY",
			from: `${COLLECTOR_TABLES.aiSecurityEvents} FINAL`,
			tenant: true,
			time: { column: "occurred_at", type: "dt64" },
			value: "toFloat64(greatest(count, 1))",
			where: [],
			labels: { app: "app", check: "check_name", kind: "kind", mode: "mode", action: "action", source: "source" },
		},
		{
			...SECURITY,
			name: "injection_detections_total",
			kind: "events",
			help: "QUERY_SOURCE_INJECTION",
			from: `${COLLECTOR_TABLES.injectionEvents} FINAL`,
			tenant: true,
			time: { column: "occurred_at", type: "dt64" },
			value: "1",
			where: [],
			labels: { app: "app", origin: "origin", client: "client", source: "source", mode: "mode", action: "action" },
		},
		{
			...SECURITY,
			name: "detections_total",
			kind: "events",
			help: "QUERY_SOURCE_DETECTIONS",
			from: `${COLLECTOR_TABLES.policyViolations} FINAL`,
			tenant: true,
			time: { column: "occurred_at", type: "dt64" },
			value: "1",
			where: [],
			labels: { severity: "severity", origin: "origin", client: "client", mode: "mode", action: "action", policy: "policy_name" },
		},

		// Finance: the cost ledger's inputs, each labelled with its basis.
		...costSources(),
		{
			...FINANCE,
			name: "vendor_billed_cost_total",
			kind: "events",
			help: "QUERY_SOURCE_VENDOR_BILLED",
			from: `${VENDOR_COSTS_TABLE} FINAL`,
			tenant: true,
			time: { column: "day", type: "date" },
			value: "amount",
			where: [],
			labels: { source: "source", product: "product", project: "project", currency: "currency", basis: "'billed'" },
		},

		// Compliance: AI use and the guards' decisions.
		{
			...COMPLIANCE,
			name: "ai_interactions_total",
			kind: "events",
			help: "QUERY_SOURCE_AI_INTERACTIONS",
			from: `${COLLECTOR_TABLES.aiInteractions} FINAL`,
			tenant: true,
			time: { column: "occurred_at", type: "dt64" },
			value: "1",
			where: [],
			labels: { site: "site", account_type: "account_type", model: "model", decision: "decision", client: "client", source: "source", person: "user_name" },
			sensitive: { person: "person" },
		},
		{
			...COMPLIANCE,
			name: "guard_decisions_total",
			kind: "events",
			help: "QUERY_SOURCE_GUARD_DECISIONS",
			from: `${COLLECTOR_TABLES.guardEvents} FINAL`,
			tenant: true,
			time: { column: "occurred_at", type: "dt64" },
			value: "1",
			where: [],
			labels: { source: "source", client: "client", action: "action", target: "target", app: "app", model: "model", guard: "guard_name", person: "user_name" },
			sensitive: { person: "person" },
		},
	];
}

let cached: StaticSource[] | null = null;

/** Every fixed source, built once (the cost expressions read the trace mapping). */
export function listStaticSources(): StaticSource[] {
	return (cached ??= staticSources());
}

/** Test hook: the cost mapping changed. */
export function resetSourceCache(): void {
	cached = null;
}

export function staticSource(name: string): StaticSource | null {
	return listStaticSources().find((s) => s.name === name) ?? null;
}

/**
 * OTel metrics (Engineering): any metric an app sends, addressed by its name
 * (`http_server_duration` for `http.server.duration`, or quoted as
 * `{"http.server.duration"}`), with its attributes as labels.
 */
export const OTEL_METRICS = {
	...ENGINEERING,
	permission: "metrics.read",
	tables: { gauge: "otel_metrics_gauge", sum: "otel_metrics_sum", histogram: "otel_metrics_histogram" },
} as const;

export type OtelMetricType = keyof typeof OTEL_METRICS.tables;

/** What a metric name in a query resolves to. */
export type ResolvedSource =
	| { type: "static"; source: StaticSource }
	| { type: "otel"; metric: string; table: OtelMetricType; part: "value" | "bucket" | "count" | "sum"; kind: SourceKind; workspace: WorkspaceId; module: ModuleId; permission: string };

/** The workspace, module and permission behind a resolved source. */
export const accessOf = (s: ResolvedSource) =>
	s.type === "static" ? { workspace: s.source.workspace, module: s.source.module, permission: s.source.permission } : { workspace: s.workspace, module: s.module, permission: s.permission };

export const kindOf = (s: ResolvedSource): SourceKind => (s.type === "static" ? s.source.kind : s.kind);

export const nameOf = (s: ResolvedSource): string => (s.type === "static" ? s.source.name : s.metric);

/** A Prometheus metric name for an OTel one: every character outside [a-zA-Z0-9_:] becomes `_`. */
export const promName = (name: string) => name.replace(/[^a-zA-Z0-9_:]/g, "_");
