import { COLLECTOR_SCHEMA } from "@/lib/platform/collector/schema";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
import {
	COPILOT_AUDIT_EVENTS_TABLE,
	COPILOT_ORG_DAILY_TABLE,
	COPILOT_SEAT_ACTIVITY_TABLE,
	COPILOT_USAGE_BREAKDOWN_TABLE,
	COPILOT_USER_DAILY_TABLE,
} from "@/lib/platform/copilot/table-details";

// Where a person's data lives, table by table.
//
// A customer answering an access or erasure request from one of their own
// people needs every row about that person, and nothing about anyone else.
// Each table either says how to find a person in it, or says why it holds
// nothing about one. A table that does neither is *unclassified*: the tests
// fail on one, and an export or erasure that meets one at run time reports it
// rather than pretending the job was complete.
//
// A person is named by the identities the collector and SDKs report: the OS
// user name, and any email or UPN the directory ties to it. Every literal
// reaching a predicate is already escaped and quoted.

export type PersonIdentity = {
	/** Quoted, lower-cased user names and other identities. */
	names: string[];
	/** Quoted, lower-cased email addresses and UPNs. */
	emails: string[];
};

export type PersonSource = {
	table: string;
	label: string;
	/** Whether rows carry database_config_id, so a shared database can be filtered to the organisation. */
	tenantColumn: boolean;
	predicate(who: PersonIdentity): string;
};

const inList = (expr: string, values: string[]) => (values.length ? `${expr} IN (${values.join(", ")})` : null);
const any = (...parts: (string | null)[]) => {
	const present = parts.filter(Boolean);
	return present.length ? `(${present.join(" OR ")})` : "(0)";
};
const everyone = (who: PersonIdentity) => Array.from(new Set([...who.names, ...who.emails]));

/**
 * A person in a span. Exact identities only: unlike a legal hold, which errs
 * towards keeping too much, an erasure must not match another person whose
 * email happens to share a local part.
 */
function tracePredicate(who: PersonIdentity): string {
	const ids = everyone(who);
	return any(
		inList("lower(ResourceAttributes['coding_agent.os_user'])", ids),
		inList("lower(ResourceAttributes['gen_ai.user.name'])", ids),
		inList("lower(SpanAttributes['gen_ai.user.name'])", ids),
		inList("lower(ResourceAttributes['user.name'])", ids),
		inList("lower(ResourceAttributes['user.email'])", ids),
		inList("lower(SpanAttributes['user.email'])", ids)
	);
}

const collectorSources: PersonSource[] = COLLECTOR_SCHEMA.map((schema) => ({
	table: schema.table,
	label: schema.table,
	tenantColumn: true,
	predicate: (who) => any(inList("lower(user_name)", everyone(who))),
}));

/**
 * In the order an erasure runs them: tables found through another table's
 * rows (a cached span, a finding tied to a session) come before the table
 * they are found through, which is erased last.
 */
export const PERSON_SOURCES: PersonSource[] = [
	{
		table: "shield360_external_span_cache",
		label: "Recent spans (cache)",
		tenantColumn: false,
		predicate: (who) => `trace_id IN (SELECT TraceId FROM ${OTEL_TABLES.traces} WHERE ${tracePredicate(who)})`,
	},
	{
		table: "shield360_ai_code_findings",
		label: "AI code findings",
		tenantColumn: true,
		predicate: (who) =>
			`session_id IN (SELECT DISTINCT session_id FROM shield360_ai_code_provenance WHERE ${any(inList("lower(user_name)", everyone(who)))} AND session_id != '')`,
	},
	{
		table: "shield360_ai_code_provenance",
		label: "AI-written lines",
		tenantColumn: true,
		predicate: (who) => any(inList("lower(user_name)", everyone(who))),
	},
	{
		table: "shield360_ai_code_rework",
		label: "AI code rework",
		tenantColumn: true,
		predicate: (who) =>
			any(
				inList("lower(measured_user)", everyone(who)),
				inList("lower(author_email)", who.emails),
				inList("lower(author_login)", who.names)
			),
	},
	...collectorSources,
	// SHIELD: activity provenance — what each person's agents did, and approvals they gave.
	{
		table: "shield360_activity_provenance",
		label: "AI agent activity provenance",
		tenantColumn: true,
		predicate: (who) =>
			any(
				inList("lower(person)", everyone(who)),
				inList("lower(initiating_human)", everyone(who)),
				inList("lower(os_user)", everyone(who)),
				inList("lower(approval_by)", everyone(who))
			),
	},
	// SHIELD: the slim trace index (telemetry/trace-rollups) points at spans;
	// a person's entries go with their spans, found through them, before them.
	{
		table: "shield360_trace_index",
		label: "Trace list index",
		tenantColumn: false,
		predicate: (who) => `(TraceId, SpanId) IN (SELECT TraceId, SpanId FROM ${OTEL_TABLES.traces} WHERE ${tracePredicate(who)})`,
	},
	{
		table: OTEL_TABLES.traces,
		label: "AI sessions and traces",
		tenantColumn: false,
		predicate: tracePredicate,
	},
	// SHIELD: content capture — requests captured at Edge when an organization
	// opts in. A person's rows are those of their traces, and those whose
	// captured contents carry one of their email addresses. User names are
	// not searched for in contents: short names would match other people.
	{
		table: "shield360_edge_captures",
		label: "Captured request and response contents",
		tenantColumn: true,
		predicate: (who) =>
			any(
				`trace_id IN (SELECT TraceId FROM ${OTEL_TABLES.traces} WHERE ${tracePredicate(who)})`,
				who.emails.length
					? `multiSearchAnyCaseInsensitive(concat(path, ' ', request_headers, ' ', request_body, ' ', response_headers, ' ', response_body), [${who.emails.join(", ")}])`
					: null
			),
	},
	{
		table: OTEL_TABLES.logs,
		label: "Collector and SDK log records",
		tenantColumn: false,
		predicate: (who) =>
			any(
				inList("lower(ResourceAttributes['user.name'])", everyone(who)),
				inList("lower(LogAttributes['user.name'])", everyone(who)),
				inList("lower(ResourceAttributes['coding_agent.os_user'])", everyone(who)),
				inList("lower(ResourceAttributes['gen_ai.user.name'])", everyone(who)),
				inList("lower(ResourceAttributes['user.email'])", everyone(who)),
				inList("lower(LogAttributes['user.email'])", everyone(who))
			),
	},
	{
		table: "shield360_llm_rollups",
		label: "Usage rollups by person",
		tenantColumn: false,
		predicate: (who) => `(positionCaseInsensitive(dimension, 'user') > 0 AND ${any(inList("lower(group_value)", everyone(who)))})`,
	},
	{
		table: "shield360_vendor_costs_v2",
		label: "Vendor costs",
		tenantColumn: true,
		predicate: (who) => any(inList("lower(user)", everyone(who))),
	},
	{
		table: "shield360_vendor_costs",
		label: "Vendor costs (legacy)",
		tenantColumn: true,
		predicate: (who) => any(inList("lower(user)", everyone(who))),
	},
	{
		table: "shield360_vendor_seats",
		label: "Vendor seats",
		tenantColumn: true,
		predicate: (who) => any(inList("lower(user)", everyone(who))),
	},
	// SHIELD: GitHub Copilot, as GitHub reports it — people by GitHub login.
	{
		table: COPILOT_USER_DAILY_TABLE,
		label: "GitHub Copilot daily usage",
		tenantColumn: true,
		predicate: (who) => any(inList("lower(user_login)", everyone(who))),
	},
	{
		table: COPILOT_USAGE_BREAKDOWN_TABLE,
		label: "GitHub Copilot usage by editor, language and model",
		tenantColumn: true,
		predicate: (who) => any(inList("lower(user_login)", everyone(who))),
	},
	{
		table: COPILOT_SEAT_ACTIVITY_TABLE,
		label: "GitHub Copilot seat activity",
		tenantColumn: true,
		predicate: (who) => any(inList("lower(user_login)", everyone(who))),
	},
	{
		table: COPILOT_AUDIT_EVENTS_TABLE,
		label: "GitHub Copilot audit events",
		tenantColumn: true,
		predicate: (who) => any(inList("lower(actor)", everyone(who)), inList("lower(target_user)", everyone(who))),
	},
	// SHIELD: Microsoft 365 Copilot — use by app and interactions. A company
	// identity is kept by UPN and mapped user name; anyone else only masked
	// and hashed, which no request can name.
	{
		table: "shield360_m365_copilot_activity",
		label: "Microsoft 365 Copilot use by app",
		tenantColumn: true,
		predicate: (who) => any(inList("lower(user)", everyone(who)), inList("lower(user_name)", everyone(who))),
	},
	{
		table: "shield360_m365_copilot_interactions",
		label: "Microsoft 365 Copilot interactions",
		tenantColumn: true,
		predicate: (who) => any(inList("lower(user)", everyone(who)), inList("lower(user_name)", everyone(who))),
	},
	{
		table: "shield360_vendor_keys",
		label: "Vendor API keys owned",
		tenantColumn: true,
		predicate: (who) => any(inList("lower(owner_email)", who.emails), inList("lower(owner_name)", who.names)),
	},
	{
		table: "shield360_directory_user_map",
		label: "Directory match",
		tenantColumn: true,
		predicate: (who) => any(inList("lower(user_name)", everyone(who)), inList("lower(upn)", who.emails)),
	},
	{
		table: "shield360_directory_people",
		label: "Directory entry",
		tenantColumn: true,
		predicate: (who) =>
			any(inList("lower(email)", who.emails), inList("lower(upn)", who.emails), inList("lower(account_name)", who.names)),
	},
	{
		table: "shield360_directory_devices",
		label: "Directory devices",
		tenantColumn: true,
		predicate: (who) => any(inList("lower(primary_user)", everyone(who)), inList("lower(last_user)", everyone(who))),
	},
];

/**
 * Tables that hold nothing about a monitored person, and why. Shield360's own
 * users (the administrators) appear in some of these by account id; that is
 * data about the customer's administrators, exported with the organisation
 * and removed when it is deleted, not data about the person being asked about.
 */
export const NOT_PERSON_DATA: Record<string, string> = {
	shield360_legal_hold_records: "Copies kept for a legal hold. Erasure is refused while a hold names the person, and the copies are removed when the hold is released.",
	// SHIELD: web analytics — website visitors, not the organization's people.
	shield360_web_page_views:
		"Website visits keyed by random visitor and session ids and a network address, with no name or email to match a person by. Rows expire after 95 days, and withdrawing analytics consent deletes the visitor id in the browser.",
	shield360_web_identity_links: "Links between a website visitor's random ids and network addresses, with no name or email. Rows expire after 95 days.",
	shield360_web_page_daily: "Page view and visitor counts per page and day, totals only.",
	[OTEL_TABLES.tracesTraceIdTs]: "An index of trace ids and times; the spans themselves are erased from otel_traces.",
	[OTEL_TABLES.metricsGauge]: "Metrics: numeric series about services and machines.",
	[OTEL_TABLES.metricsSum]: "Metrics: numeric series about services and machines.",
	[OTEL_TABLES.metricsHistogram]: "Metrics: numeric series about services and machines.",
	[OTEL_TABLES.metricsExponentialHistogram]: "Metrics: numeric series about services and machines.",
	[OTEL_TABLES.metricsSummary]: "Metrics: numeric series about services and machines.",
	shield360_signal_buckets: "Request counts per service and time bucket.",
	// SHIELD: CVE function guards — reachability of an app's guarded functions.
	shield360_rasp_guard_reach: "Per app and CVE function guard: whether the function was loaded and how often it was called. Counts only, no input or person. Rows expire after 30 days.",
	[COPILOT_ORG_DAILY_TABLE]: "GitHub Copilot's daily totals for the organization, counts only.",
	shield360_trace_analysis: "Analysis of applications' traces, by service.",
	shield360_agents_summary: "Aggregates per AI agent (application), not per person.",
	shield360_agent_tool_calls: "Tool calls per AI agent (application).",
	shield360_agent_versions: "Versions of AI agents (applications).",
	shield360_otter_runs: "Runs of the platform's own analysis jobs.",
	shield360_attribute_keys: "The names of attributes seen, without values.",
	// SHIELD: long-range telemetry (lib/platform/telemetry/trace-rollups).
	shield360_trace_rollup_1h: "Span counts, durations, cost and tokens per hour, service, span name, environment and model; no attribute values about people.",
	shield360_trace_rollup_1d: "The same per day.",
	shield360_trace_rollup_state: "Which days the rollups and the index hold.",
	// SHIELD: release tracking.
	shield360_trace_release_1h: "AI calls, errors, cost, first and last call time and commit per hour, application and release; no attribute values about people.",
	// SHIELD: behavior engine (lib/behavior/schema.ts).
	shield360_behavior_series: "Per app and signal, one number per 10 minutes (requests, errors, latency, log and event counts, AI spend); no attribute values about people.",
	// SHIELD: log-based metrics.
	shield360_log_metric_points: "Per log-based metric, one number per bucket and group (the group values the organization chose, such as service or level); no log text.",
	shield360_behavior_log_templates: "Masked log templates per app: values, emails and other personal data replaced by placeholders before storage.",
	shield360_ai_code_settings: "The project's cost assumptions.",
	shield360_ai_code_attestations: "Signed statements about commits; they name files and agents, not people.",
	shield360_coding_agent_audit_log: "Actions by Shield360 administrators, by account id.",
	shield360_coding_agent_disputes: "Attribution disputes raised by Shield360 administrators.",
	shield360_inspection_findings: "Sensitive-data scan findings in connected content, by document.",
	shield360_vault: "Stored secrets.",
	shield360_contexts: "Shared context documents.",
	shield360_prompts: "Prompt hub entries.",
	shield360_prompt_versions: "Prompt hub versions.",
	shield360_prompt_version_downloads: "Prompt downloads by application.",
	shield360_rules: "Rule engine configuration.",
	shield360_rule_conditions: "Rule engine configuration.",
	shield360_rule_condition_groups: "Rule engine configuration.",
	shield360_rule_entities: "Rule engine configuration.",
	shield360_evaluation: "Evaluation results for application responses.",
	shield360_evaluation_type_defaults: "Evaluation configuration.",
	// SHIELD: in-flight evaluation — span ids and outcomes, never content.
	shield360_evaluation_coverage: "Whether each span was evaluated as it arrived, by span id.",
	// SHIELD: user feedback — an application's own end users, never members; kept only as a keyed hash.
	shield360_feedback: "Ratings an application's end users gave its AI responses; end users kept only as a keyed hash, never by name.",
	shield360_openground: "Model comparisons run by Shield360 administrators.",
	shield360_openground_providers: "Model comparison results.",
	shield360_openground_configs: "Model comparison configuration.",
	shield360_openground_custom_models: "Model comparison configuration.",
	shield360_providers: "Model provider configuration.",
	shield360_provider_models: "Model prices and capabilities.",
	shield360_provider_metadata: "Model provider catalog.",
	shield360_chat_config: "Assistant configuration.",
	shield360_chat_conversation: "Conversations Shield360 administrators had with the assistant.",
	shield360_chat_message: "Messages Shield360 administrators exchanged with the assistant.",
	shield360_cron_logger: "Scheduled job runs.",
	shield360_board: "Dashboard layouts.",
	shield360_board_widget: "Dashboard layouts.",
	shield360_folder: "Dashboard layouts.",
	shield360_widget: "Dashboard widgets.",
	shield360_controller_services: "Services discovered in clusters.",
	shield360_controller_instances: "Controller instances.",
	shield360_controller_config: "Controller configuration.",
	shield360_controller_actions: "Controller actions.",
	shield360_controller_desired_states_v2: "Controller configuration.",
	shield360_controller_env_configs: "Controller configuration.",
	// SHIELD: service map from the host — workloads and connection counts; no people, no payloads.
	shield360_host_services: "Services a controller saw on its host: workload identity, runtime and listening ports.",
	shield360_service_connections: "Connection counts between services; internet destinations kept as a port only.",
};

export type TableClass = { kind: "person"; source: PersonSource } | { kind: "excluded"; reason: string } | { kind: "unclassified" };

export function classifyTable(table: string): TableClass {
	const source = PERSON_SOURCES.find((s) => s.table === table);
	if (source) return { kind: "person", source };
	if (table in NOT_PERSON_DATA) return { kind: "excluded", reason: NOT_PERSON_DATA[table] };
	return { kind: "unclassified" };
}
