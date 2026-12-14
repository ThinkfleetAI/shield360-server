import { ARGS_FINGERPRINT_SQL, IS_TOOL_SPAN_SQL, SPAN_COST_SQL, SPAN_TOKENS_SQL, TOOL_NAME_SQL } from "@/lib/platform/agent-loop/sql";
import { COLLECTOR_SERVICE_NAME, COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
import { PROVENANCE_TABLE } from "@/lib/platform/provenance/record";
import type { Dimension, FieldType } from "./types";
import { KEY_HASHES_SQL } from "@/lib/platform/spend/key-hints";
import { AGENT_TOOL_CALLS_TABLE } from "@/lib/platform/agent-gateway/table-details";
// SHIELD: security per app — the app dimension and the per-app signals.
import { SHIELD360_EVALUATION_TABLE_NAME } from "@/lib/platform/evaluation/table-details";
import { HAS_LLM_SPAN_SQL } from "@/lib/platform/generation-health/sql";
import { GUARD_APP_SQL, INJECTION_APP_SQL } from "@/lib/security/app-identity";
// SHIELD: detections from logs.
import {
	LOG_ACCESS_DENIED_SQL,
	LOG_ADDRESS_SQL,
	LOG_ADMIN_ACTION_SQL,
	LOG_AUTH_FAILURE_SQL,
	LOG_CREDENTIAL_SQL,
	LOG_DIMENSIONS,
	LOG_ERROR_SQL,
	LOG_HOST_SQL,
	LOG_SOURCE_SQL,
	LOG_STATUS_SQL,
	LOG_TEMPLATE_SQL,
	LOG_USER_SQL,
	logAttr,
} from "./logs";
import { LOG_LEVEL_SQL } from "@/lib/platform/logs/severity";

// SHIELD: the signal catalogue — what a detection rule can ask about.
//
// Each signal names where its events live and how to read them: the table and
// its time column, how it is held to one tenant, the fields a filter may test
// (with their types), the dimensions it can be grouped by, and the numeric
// measures it can sum. Every expression here is written by us; a request only
// ever chooses among them by key, and its values reach SQL escaped.
//
// Tenancy:
//   column    a collector table shared by every tenant on the connection; the
//             query must carry `database_config_id = '<tenant>'`, and the
//             reader refuses one that does not.
//   database  a table in the tenant's own ClickHouse database (traces); the
//             query runs on that config's connection, which holds nobody else.
//   postgres  rows read through Prisma with the tenant in the where clause.
//
// No field or dimension returns a prompt, a response, a tool's arguments or a
// value a guard stopped. `args` may be filtered on (a sequence asking "a read
// of a .env file") and is never selected.

export type SignalField = { type: FieldType; sql?: string; filterOnly?: boolean };

export type SignalDefinition = {
	key: string;
	backend: "clickhouse" | "postgres";
	tenancy: "column" | "database" | "postgres";
	/** The permission a person needs to build or preview a rule on it. */
	permission: string;
	table?: string;
	/** ReplacingMergeTree tables are read with FINAL. */
	final?: boolean;
	timeColumn?: string;
	/** Always ANDed in: what makes a row of the table an event of this signal. */
	baseWhere?: string;
	fields: Record<string, SignalField>;
	dimensions: Partial<Record<Dimension, string>>;
	/** Numeric expressions sum can add; "cost_usd" is priced per tenant when read. */
	measures: Record<string, string>;
	/**
	 * SHIELD: agent containment — its `agent` dimension is the id of a gateway
	 * agent identity (AgentIdentity.id) of the same tenant, so a rule grouped
	 * by it may pull that agent's kill switch.
	 */
	agentIdentity?: true;
	/**
	 * SHIELD: detections from logs — rows one query of it may read before the
	 * server refuses it (read_overflow_mode=throw: a partial count would be a
	 * wrong one), and how long it may run. For tables as large as logs.
	 */
	readLimits?: { maxRowsToRead: number; maxExecutionSeconds: number };
	/**
	 * SHIELD: detections from logs — its dimensions come from telemetry that
	 * may not have been masked (system logs with masking off): a match is kept
	 * only when every value it names passes the masking contract.
	 */
	maskDimensions?: true;
};

/** SHIELD: detections from logs — what one read of the logs table may cost. */
export const LOG_READ_LIMITS = { maxRowsToRead: 200_000_000, maxExecutionSeconds: 30 } as const;

const col = (type: FieldType, sql?: string): SignalField => ({ type, ...(sql ? { sql } : {}) });
const s = (sql?: string) => col("string", sql);
const n = (sql?: string) => col("number", sql);
const b = (sql?: string) => col("boolean", sql);

/** Guard decisions: what happened, as the violations feed names it. */
export const GUARD_OUTCOME_SQL = `multiIf(action IN ('block', 'deny', 'blocked'), 'blocked', action IN ('redact', 'redacted'), 'masked', action = 'warned-sent', 'sent_anyway', action IN ('warn', 'warned'), 'warned', action IN ('allow', 'allowed'), 'allowed', action)`;
export const GUARD_CATEGORY_SQL = `multiIf(guard_name = 'canary', 'canary', guard_name = 'collector-rule', 'collector_rule', guard_name = 'approved-models', 'unapproved_model', guard_name IN ('ai-tools', 'ai-accounts') OR target = 'site', 'ai_tool', 'sensitive_data')`;

const SESSION_SQL = `coalesce(nullIf(SpanAttributes['coding_agent.session.id'], ''), nullIf(ResourceAttributes['coding_agent.session.id'], ''), nullIf(SpanAttributes['session.id'], ''), '')`;
const TRACE_USER_SQL = `coalesce(nullIf(ResourceAttributes['coding_agent.os_user'], ''), nullIf(ResourceAttributes['gen_ai.user.name'], ''), nullIf(SpanAttributes['gen_ai.user.name'], ''), '')`;
const PERMISSION_MODE_SQL = `coalesce(nullIf(SpanAttributes['coding_agent.policy.permission_mode'], ''), nullIf(ResourceAttributes['coding_agent.policy.permission_mode'], ''), '')`;
const AGENT_CLIENT_SQL = `SpanAttributes['coding_agent.client']`;

// SHIELD: security per app — the expressions the per-app signals share.
const LLM_APP_SQL = "ServiceName";
const LLM_MODEL_SQL = "SpanAttributes['gen_ai.request.model']";
const LLM_ERROR_SQL = "StatusCode IN ('Error', 'STATUS_CODE_ERROR')";
const EVAL_APP_SQL = "meta['service.name']";
const EVAL_FAILED_SQL = "has(evaluationData.verdict, 'yes')";
const EVAL_FAILED_NAMES_SQL = "arrayStringConcat(arrayFilter((e, v) -> v = 'yes', evaluationData.evaluation, evaluationData.verdict), ',')";

/** Where a collector row came from: the same on every collector table. */
const WHO = { person: "user_name", machine: "host_name" } as const;

export const SIGNALS: SignalDefinition[] = [
	{
		key: "guard_decisions",
		backend: "clickhouse",
		tenancy: "column",
		permission: "compliance.dataprotection.view",
		table: COLLECTOR_TABLES.guardEvents,
		final: true,
		timeColumn: "occurred_at",
		fields: {
			outcome: s(GUARD_OUTCOME_SQL),
			category: s(GUARD_CATEGORY_SQL),
			action: s(),
			source: s(),
			client: s(),
			target: s(),
			kinds: s(),
			tool: s(),
			guard_name: s(),
			model: s(),
			hook_event: s(),
			environment: s(),
			policy_version: s(),
			app: s(GUARD_APP_SQL),
		},
		dimensions: { ...WHO, agent: "client", model: "model", tool: "tool", session: "session_id", app: GUARD_APP_SQL },
		measures: {},
	},
	{
		key: "injection_detections",
		backend: "clickhouse",
		tenancy: "column",
		permission: "compliance.injection.view",
		table: COLLECTOR_TABLES.injectionEvents,
		final: true,
		timeColumn: "occurred_at",
		fields: {
			origin: s(),
			client: s(),
			source: s(),
			mode: s(),
			action: s(),
			categories: s(),
			rules: s(),
			tool: s(),
			agent_name: s(),
			enforceable: b("enforceable"),
			llm_checked: b("llm_checked"),
			score: n("toFloat64OrZero(score)"),
			app: s(INJECTION_APP_SQL),
		},
		dimensions: { ...WHO, agent: "if(agent_name != '', agent_name, client)", tool: "tool", session: "session_id", app: INJECTION_APP_SQL },
		measures: { score: "toFloat64OrZero(score)" },
	},
	{
		// SHIELD: AI app security — what apps' SDK checks found, per app ("agent")
		// and end user ("person", a keyed hash).
		key: "ai_security_events",
		backend: "clickhouse",
		tenancy: "column",
		permission: "ai_security.read",
		table: COLLECTOR_TABLES.aiSecurityEvents,
		final: true,
		timeColumn: "occurred_at",
		fields: {
			app: s(),
			check: s("check_name"),
			kind: s(),
			mode: s(),
			action: s(),
			source: s(),
			tool: s(),
			server: s(),
			rules: s(),
			customer: s("customer_tenant"),
			score: n("toFloat64OrZero(score)"),
		},
		dimensions: { person: "customer_user", app: "app", agent: "app", tool: "tool", machine: "host_name" },
		measures: { findings: "count" },
	},
	{
		key: "policy_violations",
		backend: "clickhouse",
		tenancy: "column",
		permission: "policies.read",
		table: COLLECTOR_TABLES.policyViolations,
		final: true,
		timeColumn: "occurred_at",
		fields: {
			origin: s(),
			client: s(),
			policy_id: s(),
			policy_name: s(),
			severity: s(),
			mode: s(),
			action: s(),
			trigger_tool: s(),
			agent_name: s(),
			enforceable: b("enforceable"),
		},
		dimensions: { ...WHO, agent: "if(agent_name != '', agent_name, client)", tool: "trigger_tool", session: "session_id" },
		measures: {},
	},
	{
		key: "usage",
		backend: "clickhouse",
		tenancy: "column",
		permission: "costs.read",
		table: COLLECTOR_TABLES.usage,
		final: true,
		timeColumn: "timestamp",
		fields: {
			tool: s(),
			model: s(),
			project: s(),
			auth_type: s(),
			plan: s(),
			input_tokens: n("input_tokens"),
			output_tokens: n("output_tokens"),
		},
		dimensions: { ...WHO, tool: "tool", model: "model", project: "project" },
		measures: {
			input_tokens: "toFloat64(input_tokens)",
			output_tokens: "toFloat64(output_tokens)",
			total_tokens: "toFloat64(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens)",
			cost_usd: "",
		},
	},
	{
		key: "site_activity",
		backend: "clickhouse",
		tenancy: "column",
		permission: "collector.read",
		table: COLLECTOR_TABLES.siteActivity,
		final: true,
		timeColumn: "timestamp",
		fields: { service: s(), seconds: n("seconds") },
		dimensions: { ...WHO, vendor: "service" },
		measures: { seconds: "toFloat64(seconds)" },
	},
	{
		key: "app_activity",
		backend: "clickhouse",
		tenancy: "column",
		permission: "collector.read",
		table: COLLECTOR_TABLES.appActivity,
		final: true,
		timeColumn: "timestamp",
		fields: { app_name: s(), app_id: s(), seconds: n("seconds") },
		dimensions: { ...WHO, tool: "app_name" },
		measures: { seconds: "toFloat64(seconds)", idle_seconds: "toFloat64(idle_seconds)" },
	},
	{
		key: "network_observations",
		backend: "clickhouse",
		tenancy: "column",
		permission: "collector.read",
		table: COLLECTOR_TABLES.networkObservations,
		final: true,
		timeColumn: "last_seen",
		fields: { process: s(), provider: s(), os_user: s(), samples: n("samples") },
		dimensions: { ...WHO, vendor: "provider", tool: "process", key: KEY_HASHES_SQL() },
		measures: { samples: "toFloat64(samples)" },
	},
	{
		key: "browsing_visits",
		backend: "clickhouse",
		tenancy: "column",
		permission: "collector.read",
		table: COLLECTOR_TABLES.browsingVisits,
		final: true,
		timeColumn: "visited_at",
		fields: { browser: s(), level: s(), domain: s("domain(url)") },
		dimensions: { ...WHO, domain: "domain(url)" },
		measures: { visits: "toFloat64(visits)" },
	},
	{
		key: "collector_heartbeats",
		backend: "clickhouse",
		tenancy: "column",
		permission: "collector.read",
		table: COLLECTOR_TABLES.heartbeats,
		timeColumn: "timestamp",
		fields: {
			mode: s(),
			collector_version: s(),
			os_type: s(),
			environment: s(),
			policy_version: s(),
			listen_mode: s(),
			blocked: n("blocked"),
		},
		dimensions: { ...WHO },
		measures: { blocked: "toFloat64(blocked)", inspected: "toFloat64(inspected)" },
	},
	{
		key: "agent_tool_calls",
		backend: "clickhouse",
		tenancy: "database",
		permission: "coding_agents.read",
		table: OTEL_TABLES.traces,
		timeColumn: "Timestamp",
		baseWhere: IS_TOOL_SPAN_SQL,
		fields: {
			tool: s(TOOL_NAME_SQL),
			client: s(AGENT_CLIENT_SQL),
			permission_mode: s(PERMISSION_MODE_SQL),
			mcp_server: s("SpanAttributes['coding_agent.mcp.server.name']"),
			hook_event: s("SpanAttributes['coding_agent.hook.event']"),
			status: s("toString(StatusCode)"),
			args: { type: "string", sql: ARGS_FINGERPRINT_SQL, filterOnly: true },
		},
		dimensions: {
			person: TRACE_USER_SQL,
			machine: "ResourceAttributes['host.name']",
			agent: AGENT_CLIENT_SQL,
			tool: TOOL_NAME_SQL,
			session: SESSION_SQL,
			call: `toString(cityHash64(${SESSION_SQL}, ${TOOL_NAME_SQL}, ${ARGS_FINGERPRINT_SQL}))`,
		},
		measures: { cost_usd: SPAN_COST_SQL, duration_ms: "Duration / 1000000" },
	},
	// SHIELD: agent containment — what agents searched for and called through
	// the MCP gateway (agent-gateway/audit.ts). The agent is its identity's id,
	// recorded by the gateway from the token it authenticated, so a match is
	// about exactly one agent of this tenant. The search text and error are
	// never fields: they can carry what an agent was looking for.
	{
		key: "gateway_tool_calls",
		backend: "clickhouse",
		tenancy: "column",
		permission: "agent_access.read",
		table: AGENT_TOOL_CALLS_TABLE,
		timeColumn: "created_at",
		fields: {
			call_method: s("method"),
			tool: s(),
			outcome: s(),
			resource_kind: s(),
			resource_id: s(),
			result_count: n("result_count"),
			redactions: n("redactions"),
			args_bytes: n("args_bytes"),
			result_bytes: n("result_bytes"),
			duration_ms: n("duration_ms"),
		},
		dimensions: { agent: "agent_id", tool: "tool" },
		measures: {
			redactions: "toFloat64(redactions)",
			result_bytes: "toFloat64(result_bytes)",
			args_bytes: "toFloat64(args_bytes)",
			duration_ms: "toFloat64(duration_ms)",
		},
		agentIdentity: true,
	},
	// SHIELD: NVIDIA OpenShell — agent sandboxes' policy decisions, from the
	// spans the collector sends (lib/platform/openshell/attributes.ts). The
	// HTTP path (kept only at content capture "full") is never a field.
	{
		key: "openshell_decisions",
		backend: "clickhouse",
		tenancy: "database",
		permission: "provenance.read",
		table: OTEL_TABLES.traces,
		timeColumn: "Timestamp",
		baseWhere: "ServiceName = 'openshell' AND startsWith(SpanName, 'openshell.')",
		fields: {
			decision: s("SpanAttributes['openshell.decision']"),
			class: s("SpanAttributes['openshell.event.class']"),
			destination: s("SpanAttributes['openshell.destination.host']"),
			port: n("toUInt32OrZero(SpanAttributes['openshell.destination.port'])"),
			method: s("SpanAttributes['openshell.http.method']"),
			binary: s("SpanAttributes['openshell.process.executable']"),
			rule: s("SpanAttributes['openshell.policy.rule']"),
			engine: s("SpanAttributes['openshell.policy.engine']"),
			reason: s("SpanAttributes['openshell.reason']"),
			policy_changed: b("SpanAttributes['openshell.policy.changed'] = 'true'"),
			sandbox: s("SpanAttributes['openshell.sandbox.name']"),
		},
		dimensions: {
			person: "ResourceAttributes['user.name']",
			machine: "ResourceAttributes['host.name']",
			agent: "SpanAttributes['openshell.agent']",
			tool: "SpanAttributes['openshell.process.executable']",
			domain: "SpanAttributes['openshell.destination.host']",
			session: "SpanAttributes['openshell.sandbox.id']",
		},
		measures: {},
	},
	// SHIELD: activity provenance — one record per action an AI agent took.
	// The action's tokenized text may be filtered on and is never selected.
	{
		key: "agent_actions",
		backend: "clickhouse",
		tenancy: "column",
		permission: "provenance.read",
		table: PROVENANCE_TABLE,
		final: true,
		timeColumn: "occurred_at",
		baseWhere: "action_type NOT IN ('session', 'approval')",
		fields: {
			source: s(),
			action_type: s(),
			action_tool: s(),
			action_text: { type: "string", sql: "action_text", filterOnly: true },
			agent: s(),
			model: s(),
			target_kind: s(),
			target_host: s(),
			target_resource: s(),
			target_database: s(),
			target_cloud_provider: s(),
			target_cloud_account: s(),
			target_k8s_context: s(),
			target_k8s_namespace: s(),
			target_path_category: s(),
			privilege_level: s(),
			privilege_reasons: s("arrayStringConcat(privilege_reasons, ',')"),
			result: s(),
			policy_decision: s(),
			approval_decision: s(),
			exec_environment: s(),
			os_type: s(),
			permission_mode: s(),
			exit_code: n("ifNull(exit_code, 0)"),
			cost_usd: n("cost_usd + tool_cost_usd"),
			duration_ms: n("duration_ms"),
		},
		dimensions: {
			person: "if(initiating_human != '', initiating_human, os_user)",
			machine: "host_name",
			agent: "agent",
			model: "model",
			tool: "action_tool",
			session: "session_id",
			domain: "target_host",
		},
		measures: { ai_cost_usd: "toFloat64(cost_usd + tool_cost_usd)", duration_ms: "toFloat64(duration_ms)" },
	},
	// SHIELD: security per app — every LLM call an app made, from its traces:
	// errors, latency, cost and tokens per app (service.name) and model, so a
	// rule can fire per app: an error rate (avg of errors), a p95 latency, a
	// cost per call (avg of cost_usd), tokens far above the app's own norm (a
	// baseline). People's own tools and the collector are left out. No
	// prompt, response or attribute value beyond these is a field.
	{
		key: "llm_spans",
		backend: "clickhouse",
		tenancy: "database",
		permission: "observability.read",
		table: OTEL_TABLES.traces,
		timeColumn: "Timestamp",
		baseWhere: `${HAS_LLM_SPAN_SQL} AND ServiceName != '' AND ServiceName != '${COLLECTOR_SERVICE_NAME}' AND ResourceAttributes['shield360.collector.id'] = ''`,
		fields: {
			app: s(LLM_APP_SQL),
			model: s(LLM_MODEL_SQL),
			provider: s("SpanAttributes['gen_ai.system']"),
			environment: s("ResourceAttributes['deployment.environment']"),
			status: s("toString(StatusCode)"),
			error: b(LLM_ERROR_SQL),
			duration_ms: n("Duration / 1000000"),
			cost_usd: n(SPAN_COST_SQL),
			total_tokens: n(SPAN_TOKENS_SQL),
		},
		dimensions: { app: LLM_APP_SQL, model: LLM_MODEL_SQL },
		measures: {
			errors: `toFloat64(${LLM_ERROR_SQL})`,
			duration_ms: "toFloat64(Duration) / 1000000",
			cost_usd: SPAN_COST_SQL,
			total_tokens: SPAN_TOKENS_SQL,
			input_tokens: "toFloat64OrZero(SpanAttributes['gen_ai.usage.input_tokens'])",
			output_tokens: "toFloat64OrZero(SpanAttributes['gen_ai.usage.output_tokens'])",
		},
	},
	// SHIELD: security per app — evaluation results per app: an evaluation
	// failed when any of its checks said yes (prompt injection found, toxic,
	// a hallucination…). Manual feedback and skipped spans are not results.
	// Read without ARRAY JOIN, so one row is one evaluated span; the checks'
	// explanations are never fields.
	{
		key: "evaluation_results",
		backend: "clickhouse",
		tenancy: "database",
		permission: "evaluation.read",
		table: SHIELD360_EVALUATION_TABLE_NAME,
		timeColumn: "created_at",
		baseWhere: "meta['source'] NOT IN ('manual_feedback', 'auto_skipped')",
		fields: {
			app: s(EVAL_APP_SQL),
			source: s("meta['source']"),
			failed: b(EVAL_FAILED_SQL),
			evaluations: s("arrayStringConcat(evaluationData.evaluation, ',')"),
			failed_evaluations: s(EVAL_FAILED_NAMES_SQL),
		},
		dimensions: { app: EVAL_APP_SQL },
		measures: {
			failures: "toFloat64(length(arrayFilter(v -> v = 'yes', evaluationData.verdict)))",
			failed: `toFloat64(${EVAL_FAILED_SQL})`,
		},
	},
	{
		// SHIELD: runtime protection — attacks apps' SDKs saw at their sinks.
		// Repeats arrive folded into one row, so `attempts` sums them.
		key: "rasp_events",
		backend: "clickhouse",
		tenancy: "column",
		permission: "compliance.dataprotection.view",
		table: COLLECTOR_TABLES.raspEvents,
		final: true,
		timeColumn: "occurred_at",
		fields: {
			app: s(),
			attack: s(),
			rule: s(),
			decision: s(),
			mode: s(),
			sink: s(),
			source: s(),
			route: s(),
			method: s(),
			cve: s(),
			language: s(),
			environment: s(),
		},
		dimensions: { app: "app", attack: "attack", sink: "sink", decision: "decision" },
		measures: { attempts: "toFloat64(count)" },
	},
	// SHIELD: detections from logs — application logs (SDK capture) and
	// system logs (containers, journal, files, syslog, Event Log, cluster
	// events) in the tenant's own logs table (logs.ts). The body is never a
	// field: only its masked template (filter only) and fixed yes/no tests of
	// it. Attribute values are read only from the masked record, and the
	// person and address dimensions drop anything shaped like a secret.
	{
		key: "logs",
		backend: "clickhouse",
		tenancy: "database",
		permission: "logs.read",
		table: OTEL_TABLES.logs,
		timeColumn: "TimestampTime",
		fields: {
			service: s("ServiceName"),
			severity: s(LOG_LEVEL_SQL),
			severity_text: s("SeverityText"),
			severity_number: n("SeverityNumber"),
			log_source: s(LOG_SOURCE_SQL),
			host: s(LOG_HOST_SQL),
			log_template: { type: "string", sql: LOG_TEMPLATE_SQL, filterOnly: true },
			trace_id: s("TraceId"),
			user: s(LOG_USER_SQL),
			client_address: s(LOG_ADDRESS_SQL),
			http_route: s(logAttr("http.route")),
			http_status: n(LOG_STATUS_SQL),
			event_name: s(logAttr("event.name")),
			exception_type: s(logAttr("exception.type")),
			error: b(LOG_ERROR_SQL),
			auth_failure: b(LOG_AUTH_FAILURE_SQL),
			access_denied: b(LOG_ACCESS_DENIED_SQL),
			admin_action: b(LOG_ADMIN_ACTION_SQL),
			credential: s(LOG_CREDENTIAL_SQL),
			// SHIELD: runtime security — Tetragon events (log_source tetragon).
			tetragon_event: s(logAttr("tetragon.event")),
			tetragon_policy: s(logAttr("tetragon.policy")),
			process_executable: s(logAttr("process.executable.path")),
			k8s_namespace: s(logAttr("k8s.namespace.name")),
		},
		dimensions: { ...LOG_DIMENSIONS },
		measures: {},
		readLimits: LOG_READ_LIMITS,
		maskDimensions: true,
	},
	// SHIELD: detections from logs — what changed in an app: feature flag
	// changes and configuration changes (the behavior engine's change
	// sources, behavior/live.ts) and deploys (a new release in its series).
	// Only changes that name an app have one; never who made it or a value.
	{
		key: "app_changes",
		backend: "postgres",
		tenancy: "postgres",
		permission: "observability.read",
		fields: { kind: s() },
		dimensions: { app: "app" },
		measures: {},
	},
	{
		key: "alert_events",
		backend: "postgres",
		tenancy: "postgres",
		permission: "alerts.read",
		fields: { kind: s(), severity: s(), status: s() },
		dimensions: { person: "person", machine: "machine", agent: "agent", tool: "tool", model: "model" },
		measures: {},
	},
	{
		key: "audit_events",
		backend: "postgres",
		tenancy: "postgres",
		permission: "compliance.audit.view",
		fields: { action: s(), category: s(), outcome: s(), target_type: s() },
		dimensions: { person: "person" },
		measures: {},
	},
	{
		key: "inventory_assets",
		backend: "postgres",
		tenancy: "postgres",
		permission: "inventory.read",
		fields: { type: s(), vendor: s(), status: s(), approval: s(), active: b() },
		dimensions: { asset: "asset", vendor: "vendor", model: "model", tool: "tool" },
		measures: {},
	},
];

const BY_KEY = new Map(SIGNALS.map((signal) => [signal.key, signal]));

/** SHIELD: agent containment — the signals whose agent is a gateway agent identity. */
export const AGENT_IDENTITY_SIGNALS: ReadonlySet<string> = new Set(SIGNALS.filter((signal) => signal.agentIdentity).map((signal) => signal.key));

export const signalByKey = (key: string): SignalDefinition | undefined => BY_KEY.get(key);

/** A field's SQL: its own expression, or the column of the same name. */
export const fieldSql = (signal: SignalDefinition, field: string) => signal.fields[field]?.sql || field;

/** A dimension's SQL, or undefined when the signal cannot be grouped by it. */
export const dimensionSql = (signal: SignalDefinition, dimension: Dimension) => signal.dimensions[dimension];

/** What the builder offers for a signal: no SQL, only names and types. */
export type SignalSummary = {
	key: string;
	backend: SignalDefinition["backend"];
	permission: string;
	fields: { key: string; type: FieldType }[];
	dimensions: Dimension[];
	measures: string[];
	/** SHIELD: agent containment — grouping by its agent names a gateway agent identity. */
	agentIdentity: boolean;
};

export function signalSummaries(): SignalSummary[] {
	return SIGNALS.map((signal) => ({
		key: signal.key,
		backend: signal.backend,
		permission: signal.permission,
		fields: Object.entries(signal.fields).map(([key, f]) => ({ key, type: f.type })),
		dimensions: Object.keys(signal.dimensions) as Dimension[],
		measures: Object.keys(signal.measures),
		agentIdentity: !!signal.agentIdentity,
	}));
}
