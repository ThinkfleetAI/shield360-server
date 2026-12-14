import { COLLECTOR_EVENTS, COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { TENANT_COLUMN } from "@/lib/platform/collector/tenant";
import { AI_INTERACTION_CONTENT_RETENTION_DAYS, AI_INTERACTION_RETENTION_DAYS } from "@/lib/platform/retention/periods";
import { RASP_RETENTION_DEFAULT_DAYS } from "@/lib/platform/retention/rasp-retention";

// The shape of collector data, in one place.
//
// This drives three things that used to be written out separately and could
// drift: the ClickHouse DDL, the mapping from a reported event's attributes to
// table columns, and the tests that check both.
//
// Attribute keys are a contract with cli/internal/collector/emit.go.

export type ColumnKind =
	/** Reported attribute, stored as text. */
	| "string"
	/** Reported attribute parsed as a whole number. */
	| "uint"
	/** Reported attribute parsed as a time. */
	| "time"
	/** Reported attribute read as a flag. */
	| "bool"
	/** The record's own timestamp rather than an attribute. */
	| "recordTime"
	/** SHIELD: written by the platform at ingest, never from an attribute; the DDL default applies when it is not. */
	| "stamped";

export type CollectorColumn = {
	name: string;
	/** ClickHouse type. */
	type: string;
	kind: ColumnKind;
	/** Attribute the collector reports it as; absent for `recordTime`. */
	attr?: string;
	/** SHIELD: text longer than this is cut at ingest (it may exceed the ingest-wide cap). */
	maxLength?: number;
	/**
	 * SHIELD: a column TTL — the value is emptied this many days after the
	 * table's TTL column, while the row is kept (content that ages out
	 * sooner than the record it belongs to).
	 */
	ttlDays?: number;
	/** SHIELD: a column TTL on a column of the row (the value is emptied once that time passes). */
	ttlColumn?: string;
	/** SHIELD: the DDL default (a stamped column's fallback). */
	default?: string;
};

export type CollectorTableSchema = {
	table: string;
	event: string;
	columns: CollectorColumn[];
	engine: string;
	partitionBy?: string;
	/** Sort key after the tenant, which is always prepended. */
	sortBy: string[];
	ttl: { column: string; days: number };
	/**
	 * SHIELD: a row TTL on an expression of the row's own (an expiry column
	 * stamped at ingest), in place of `ttl`. `ttl` then describes the default.
	 */
	ttlExpression?: string;
};

const str = (name: string, attr: string, type = "String"): CollectorColumn => ({
	name,
	type,
	kind: "string",
	attr,
});
const low = (name: string, attr: string) => str(name, attr, "LowCardinality(String)");

/** SHIELD: a person's reason for sending a warned prompt anyway, as kept. */
export const OVERRIDE_REASON_MAX_LENGTH = 500;
/** SHIELD: interaction records — the most prompt or response text kept. */
export const INTERACTION_CONTENT_MAX_LENGTH = 32_000;
const uint = (name: string, attr: string, type = "UInt64"): CollectorColumn => ({
	name,
	type,
	kind: "uint",
	attr,
});
const u32 = (name: string, attr: string) => uint(name, attr, "UInt32");
const time = (name: string, attr: string): CollectorColumn => ({
	name,
	type: "DateTime64(3)",
	kind: "time",
	attr,
});
const bool = (name: string, attr: string): CollectorColumn => ({
	name,
	type: "UInt8",
	kind: "bool",
	attr,
});
/** SHIELD: a time the platform stamps at ingest, with its DDL default. */
const stamped = (name: string, fallback: string): CollectorColumn => ({ name, type: "DateTime", kind: "stamped", default: fallback });
const recordTime = (name: string): CollectorColumn => ({
	name,
	type: "DateTime64(3)",
	kind: "recordTime",
});

/**
 * Which tenant and which enrolled machine a row belongs to. Both are written
 * by the platform from the device the collector token authenticated as, never
 * from the payload, so no machine can write into another tenant or pose as
 * another enrolment.
 */
export const IDENTITY_COLUMNS: CollectorColumn[] = [
	{ name: TENANT_COLUMN, type: "LowCardinality(String)", kind: "string" },
	{ name: "collector_id", type: "String", kind: "string" },
];

/**
 * What the machine says about itself, and the dimensions reports are sliced
 * by. These are reported per record rather than frozen at enrolment: a
 * workstation has more than one user over its life, people are renamed, and
 * hostnames change. Enrolment's copy would be stale within weeks.
 *
 * The trust boundary is above: a device can describe itself however it likes,
 * but only ever inside the tenant its token belongs to. A reported user name
 * that disagrees with the enrolled device's is worth surfacing to an
 * administrator; it is not a way into anyone else's data.
 */
export const REPORTED_COLUMNS: CollectorColumn[] = [
	low("host_name", "host.name"),
	str("user_name", "user.name"),
	low("os_type", "os.type"),
	low("environment", "deployment.environment"),
	low("collector_version", "service.version"),
];

export const INGESTED_AT_COLUMN = "ingested_at";

/**
 * SHIELD: AI software inventory — one row per piece of AI software per
 * machine and person per day: the latest snapshot of that day wins. The
 * collector sends a full snapshot every six hours, so "installed" is "in a
 * recent snapshot"; something removed stops appearing. Names and identifiers
 * only: an MCP server's arguments, environment, headers and URL path never
 * reach the platform (and ingest re-checks; see collector/ai-software.ts).
 *
 * SHIELD: the snapshot also lists every installed application
 * (kind installed_app) with the AI signatures found inside it, so each can be
 * classified (collector/app-class.ts). Same table, same snapshot rules,
 * retention and per-person narrowing as the AI software it sits beside.
 */
export const AI_SOFTWARE_SCHEMA: CollectorTableSchema = {
	table: COLLECTOR_TABLES.aiSoftware,
	event: COLLECTOR_EVENTS.aiSoftware,
	columns: [
		recordTime("detected_at"),
		// app | runtime | ide_extension | mcp_server
		low("kind", "shield360.ai_software.kind"),
		// Bundle id, executable, Store package, desktop-file id, extension id,
		// runtime id, or an MCP server's name.
		{ ...str("identifier", "shield360.ai_software.identifier"), maxLength: 256 },
		// The built-in catalog entry it matched ("chatgpt").
		low("catalog_id", "shield360.ai_software.catalog_id"),
		{ ...str("name", "shield360.ai_software.name"), maxLength: 256 },
		low("vendor", "shield360.ai_software.vendor"),
		{ ...str("version", "shield360.ai_software.version"), maxLength: 64 },
		// Apps only, with the home directory written as ~.
		{ ...str("path", "shield360.ai_software.path"), maxLength: 1024 },
		str("os_user", "shield360.ai_software.user"),
		// The editor an extension is in, or the client an MCP server is configured in.
		low("client", "shield360.ai_software.client"),
		low("transport", "shield360.ai_software.transport"),
		// An MCP server's command file name or URL host; a runtime's listen address.
		{ ...str("target", "shield360.ai_software.target"), maxLength: 256 },
		// A runtime's local model names, comma-separated.
		{ ...str("models", "shield360.ai_software.models"), maxLength: 4096 },
		// full | runtime: which pass found it.
		low("scan", "shield360.ai_software.scan"),
		// SHIELD: apps and installed apps — the AI signatures found inside the
		// application's own files, comma-separated IDs ("npm:openai,model:onnx").
		// Added by add-ai-software-evidence-migration.
		{ ...str("evidence", "shield360.ai_software.evidence"), maxLength: 1024 },
		// SHIELD: agent sandboxes — a runtime that runs them (NVIDIA
		// OpenShell's gateway): how many were running. A count only.
		// Added by add-ai-software-sandboxes-migration.
		u32("sandboxes", "shield360.ai_software.sandboxes"),
	],
	engine: "ReplacingMergeTree(detected_at)",
	partitionBy: "toYYYYMM(detected_at)",
	sortBy: ["host_name", "user_name", "kind", "client", "identifier", "target", "toDate(detected_at)"],
	ttl: { column: "detected_at", days: 365 },
};

/**
 * SHIELD: on-device AI — one row per application with AI inference loaded,
 * per machine and person per day (the latest report of the day wins). The
 * runtimes are signature ids ("onnxruntime", "llama.cpp", "coreml"); model
 * formats say a model was mapped ("gguf"). Never a model's name or path, and
 * the executable path has the home directory written as ~.
 */
export const AI_RUNTIME_SCHEMA: CollectorTableSchema = {
	table: COLLECTOR_TABLES.aiRuntimes,
	event: COLLECTOR_EVENTS.aiRuntime,
	columns: [
		recordTime("detected_at"),
		{ ...str("process", "process.executable.name"), maxLength: 256 },
		{ ...str("process_path", "process.executable.path"), maxLength: 1024 },
		u32("pid", "process.pid"),
		str("os_user", "process.owner"),
		str("bundle_id", "shield360.app.bundle_id"),
		str("app_name", "shield360.app.name"),
		low("signer_team", "shield360.app.signer_team"),
		{ ...str("runtimes", "shield360.ai_runtime.ids"), maxLength: 512 },
		{ ...str("model_formats", "shield360.ai_runtime.model_formats"), maxLength: 256 },
		// An operating-system process: the OS's own AI features.
		bool("system_process", "shield360.ai_runtime.system"),
		u32("instances", "shield360.ai_runtime.instances"),
	],
	engine: "ReplacingMergeTree(detected_at)",
	partitionBy: "toYYYYMM(detected_at)",
	sortBy: ["host_name", "user_name", "process_path", "process", "toDate(detected_at)"],
	ttl: { column: "detected_at", days: 365 },
};


/**
 * SHIELD: runtime protection (RASP) — one row per attack an SDK's RASP saw
 * at a sink (sdk/rasp/README.md "Events"), from apps over their API key
 * (app/api/guard/events). What kind of attack, which rule, sink and route,
 * and the decision; repeats within 10 s arrive folded into one row with a
 * count. Never the input: `input_key` is a location (`query.id`), and the
 * snippet is kept only where the app and the organisation allow it, masked,
 * and emptied at snippet_expires_at. Every value is checked
 * before ingest (lib/security/rasp/events.ts). How long rows and snippets
 * are kept is the tenant's choice (retention/rasp-retention.ts), stamped on
 * each row at ingest; the DDL defaults are the periods nobody chose.
 */
export const RASP_EVENTS_SCHEMA: CollectorTableSchema = {
	table: COLLECTOR_TABLES.raspEvents,
	event: COLLECTOR_EVENTS.raspEvent,
	columns: [
		str("event_id", "shield360.rasp.event_id"),
		recordTime("occurred_at"),
		low("app", "shield360.rasp.app"),
		low("attack", "shield360.rasp.attack"),
		low("rule", "shield360.rasp.rule"),
		// blocked | monitored, and the mode that decided it.
		low("decision", "shield360.rasp.decision"),
		low("mode", "shield360.rasp.mode"),
		low("sink", "shield360.rasp.sink"),
		// request | model_output
		low("source", "shield360.rasp.source"),
		{ ...str("input_key", "shield360.rasp.input_key"), maxLength: 128 },
		{ ...str("route", "shield360.rasp.route"), maxLength: 256 },
		low("method", "shield360.rasp.method"),
		low("framework", "shield360.rasp.framework"),
		low("cve", "shield360.rasp.cve"),
		low("config_version", "shield360.rasp.config_version"),
		low("language", "shield360.rasp.language"),
		{ ...str("snippet", "shield360.rasp.snippet"), maxLength: 64, ttlColumn: "snippet_expires_at" },
		u32("count", "shield360.rasp.count"),
		// SHIELD: runtime protection retention — when the row and its snippet
		// go, stamped at ingest from the tenant's periods (retention/rasp-retention.ts).
		stamped("expires_at", `toDateTime(occurred_at) + INTERVAL ${RASP_RETENTION_DEFAULT_DAYS.events} DAY`),
		stamped("snippet_expires_at", `toDateTime(occurred_at) + INTERVAL ${RASP_RETENTION_DEFAULT_DAYS.snippets} DAY`),
		// SHIELD: RASP allow-list targets — the masked destination of an allow-list
		// rule (only where the app reports targets) and a SQL finding's dialect.
		{ ...str("target", "shield360.rasp.target"), maxLength: 256 },
		low("sql_dialect", "shield360.rasp.sql.dialect"),
		// SHIELD: security event trace ids — the request's W3C trace and span
		// (collector/trace-ids.ts), so the replay opens its own trace.
		str("trace_id", "shield360.rasp.trace_id"),
		str("span_id", "shield360.rasp.span_id"),
		// SHIELD: uploads — what the file was (never its name or content), the
		// rule's engine, and where a backdoor check saw it saved (sdk/rasp/README.md "Upload event attributes").
		low("upload_type", "shield360.rasp.upload.type"),
		low("upload_kind", "shield360.rasp.upload.kind"),
		low("upload_ext", "shield360.rasp.upload.ext"),
		uint("upload_size", "shield360.rasp.upload.size"),
		str("upload_sha256", "shield360.rasp.upload.sha256"),
		low("upload_signature", "shield360.rasp.upload.signature"),
		low("upload_engine", "shield360.rasp.upload.engine"),
		{ ...str("upload_dest", "shield360.rasp.upload.dest"), maxLength: 256 },
		low("upload_action", "shield360.rasp.upload.action"),
		// SHIELD: AI attack agents — the client kind and the reason it was marked (sdk/rasp/README.md "AI attack agents").
		low("client_kind", "shield360.rasp.client_kind"),
		low("agent_reason", "shield360.rasp.reason"),
		// SHIELD: behavior profiles — a novel_behavior event's masked shape and the profile version it was judged against.
		{ ...str("behavior_shape", "shield360.rasp.shape"), maxLength: 200 },
		low("profile_version", "shield360.rasp.profile_version"),
		// SHIELD: attack evidence — the attacker's input and the operation it reached
		// (masked, bounded, only where the app sends snippets and content is stored),
		// emptied with the snippet; and the app's code location (`path:line`).
		{ ...str("payload", "shield360.rasp.payload"), maxLength: 2048, ttlColumn: "snippet_expires_at" },
		{ ...str("operation", "shield360.rasp.operation"), maxLength: 4096, ttlColumn: "snippet_expires_at" },
		{ ...str("location", "shield360.rasp.location"), maxLength: 256 },
	],
	engine: `ReplacingMergeTree(${INGESTED_AT_COLUMN})`,
	partitionBy: "toYYYYMM(occurred_at)",
	sortBy: ["app", "occurred_at", "event_id"],
	ttl: { column: "occurred_at", days: RASP_RETENTION_DEFAULT_DAYS.events },
	ttlExpression: "expires_at",
};

/**
 * SHIELD: runtime protection (RASP) — the packages each app runs, as its SDK
 * reports them at start and daily (names and versions only; the runtime is a
 * component too). One row per app, package and version per day, the latest
 * report winning; matched against the bundled advisory list when read
 * (lib/security/rasp/advisories.ts).
 */
export const RASP_COMPONENTS_SCHEMA: CollectorTableSchema = {
	table: COLLECTOR_TABLES.raspComponents,
	event: COLLECTOR_EVENTS.raspComponent,
	columns: [
		recordTime("seen_at"),
		low("app", "shield360.rasp.app"),
		// npm | pypi | go | nuget | runtime
		low("ecosystem", "shield360.rasp.component.ecosystem"),
		{ ...str("name", "shield360.rasp.component.name"), maxLength: 214 },
		{ ...str("version", "shield360.rasp.component.version"), maxLength: 64 },
		stamped("expires_at", `toDateTime(seen_at) + INTERVAL ${RASP_RETENTION_DEFAULT_DAYS.components} DAY`),
	],
	engine: "ReplacingMergeTree(seen_at)",
	partitionBy: "toYYYYMM(seen_at)",
	sortBy: ["app", "ecosystem", "name", "version", "toDate(seen_at)"],
	ttl: { column: "seen_at", days: RASP_RETENTION_DEFAULT_DAYS.components },
	ttlExpression: "expires_at",
};

/**
 * SHIELD: virtual patching, OS layer — one row per runtime containment event
 * a controller reported on its poll (shield360-controller/internal/
 * containment; written by app/api/controller/poll under the "controller"
 * collector id, which only the poll uses): an exec, a write into an
 * executable path or a new outbound connection in a contained host or
 * workload (`app`), and what was done (reported, denied, killed, kill_failed,
 * spared) by which mechanism. Never a command line: `args` keeps flag names
 * only, values are "*" (checked again in lib/security/os-layer/containment.ts).
 * Repeats arrive folded with a count; a re-sent event replaces itself.
 */
export const CONTAINMENT_EVENTS_SCHEMA: CollectorTableSchema = {
	table: COLLECTOR_TABLES.containmentEvents,
	event: COLLECTOR_EVENTS.containmentEvent,
	columns: [
		recordTime("occurred_at"),
		low("app", "shield360.containment.target"),
		// exec | write | connect
		low("kind", "shield360.containment.kind"),
		low("action", "shield360.containment.action"),
		low("mechanism", "shield360.containment.mechanism"),
		{ ...str("exe", "shield360.containment.exe"), maxLength: 256 },
		{ ...str("parent_exe", "shield360.containment.parent_exe"), maxLength: 256 },
		{ ...str("args", "shield360.containment.args"), maxLength: 200 },
		{ ...str("path", "shield360.containment.path"), maxLength: 256 },
		{ ...str("dst", "shield360.containment.dst"), maxLength: 64 },
		u32("count", "shield360.containment.count"),
	],
	engine: `ReplacingMergeTree(${INGESTED_AT_COLUMN})`,
	partitionBy: "toYYYYMM(occurred_at)",
	sortBy: ["app", "occurred_at", "kind", "action", "exe", "path", "dst"],
	ttl: { column: "occurred_at", days: 90 },
};

/**
 * SHIELD: passive IAST — one row per vulnerability report an SDK's RASP sent
 * (sdk/rasp/README.md "Passive IAST"): a request input that reached a sink
 * unparameterized in normal traffic. Each fingerprint (route, sink, input
 * key, rule) arrives at most once per process per hour, with the count seen
 * since. Sorted by fingerprint, so a finding's first and last sighting, total
 * count, apps and environments are one prefix read (lib/security/rasp/
 * vulnerabilities.ts). Never a value or a snippet: the input key is a
 * location and `location` is the app's own `file:line`. Rows keep the
 * tenant's RASP events period, stamped at ingest.
 */
export const RASP_VULNERABILITIES_SCHEMA: CollectorTableSchema = {
	table: COLLECTOR_TABLES.raspVulnerabilities,
	event: COLLECTOR_EVENTS.raspVulnerability,
	columns: [
		str("event_id", "shield360.rasp.event_id"),
		recordTime("occurred_at"),
		low("app", "shield360.rasp.app"),
		str("fingerprint", "shield360.rasp.vuln.fingerprint"),
		low("rule", "shield360.rasp.rule"),
		low("sink", "shield360.rasp.sink"),
		{ ...str("input_key", "shield360.rasp.input_key"), maxLength: 128 },
		{ ...str("route", "shield360.rasp.route"), maxLength: 256 },
		low("method", "shield360.rasp.method"),
		low("framework", "shield360.rasp.framework"),
		low("language", "shield360.rasp.language"),
		low("config_version", "shield360.rasp.config_version"),
		// string | number | identifier | tokens | word | argument | segment | host | url | specifier | data
		low("position", "shield360.rasp.vuln.position"),
		{ ...str("location", "shield360.rasp.vuln.location"), maxLength: 256 },
		u32("count", "shield360.rasp.count"),
		stamped("expires_at", `toDateTime(occurred_at) + INTERVAL ${RASP_RETENTION_DEFAULT_DAYS.events} DAY`),
	],
	engine: `ReplacingMergeTree(${INGESTED_AT_COLUMN})`,
	partitionBy: "toYYYYMM(occurred_at)",
	sortBy: ["fingerprint", "occurred_at", "event_id"],
	ttl: { column: "occurred_at", days: RASP_RETENTION_DEFAULT_DAYS.events },
	ttlExpression: "expires_at",
};

export const COLLECTOR_SCHEMA: CollectorTableSchema[] = [
	{
		table: COLLECTOR_TABLES.usage,
		event: COLLECTOR_EVENTS.usage,
		columns: [
			str("record_id", "shield360.record.id"),
			recordTime("timestamp"),
			low("tool", "shield360.tool.name"),
			low("model", "gen_ai.request.model"),
			str("project", "shield360.project.name"),
			str("repository", "vcs.repository.url.full"),
			low("auth_type", "shield360.tool.auth_type"),
			low("plan", "shield360.tool.plan"),
			bool("overage_enabled", "shield360.tool.overage_enabled"),
			// SHIELD: the tier within the plan (Codex: plus, pro, team, ...).
			low("plan_tier", "shield360.tool.plan_tier"),
			uint("input_tokens", "gen_ai.usage.input_tokens"),
			uint("output_tokens", "gen_ai.usage.output_tokens"),
			uint("cache_read_tokens", "gen_ai.usage.cache_read.input_tokens"),
			uint("cache_write_tokens", "gen_ai.usage.cache_creation.input_tokens"),
			// SHIELD: the one-hour part of cache_write_tokens, which bills higher.
			uint("cache_write_1h_tokens", "gen_ai.usage.cache_creation_1h.input_tokens"),
			uint("reasoning_tokens", "gen_ai.usage.reasoning.output_tokens"),
		],
		engine: `ReplacingMergeTree(${INGESTED_AT_COLUMN})`,
		partitionBy: "toYYYYMM(timestamp)",
		sortBy: ["host_name", "record_id"],
		ttl: { column: "timestamp", days: 730 },
	},
	{
		table: COLLECTOR_TABLES.outputSessions,
		event: COLLECTOR_EVENTS.outputSession,
		columns: [
			str("session_id", "shield360.session.id"),
			low("source", "shield360.source"),
			str("repo_path", "shield360.repository.path"),
			str("repository", "vcs.repository.url.full"),
			uint("lines_added", "shield360.lines.added"),
			uint("lines_removed", "shield360.lines.removed"),
			time("started_at", "shield360.started_at"),
			time("updated_at", "shield360.updated_at"),
		],
		engine: "ReplacingMergeTree(updated_at)",
		sortBy: ["host_name", "source", "session_id"],
		ttl: { column: "updated_at", days: 730 },
	},
	{
		table: COLLECTOR_TABLES.appActivity,
		event: COLLECTOR_EVENTS.appActivity,
		columns: [
			str("report_id", "shield360.report.id"),
			recordTime("timestamp"),
			str("app_id", "shield360.app.id"),
			str("app_name", "shield360.app.name"),
			u32("seconds", "shield360.duration_seconds"),
			u32("samples", "shield360.samples"),
			u32("idle_seconds", "shield360.idle_seconds"),
			low("timezone", "host.timezone"),
		],
		engine: `ReplacingMergeTree(${INGESTED_AT_COLUMN})`,
		partitionBy: "toYYYYMM(timestamp)",
		sortBy: ["host_name", "report_id", "app_id"],
		ttl: { column: "timestamp", days: 365 },
	},
	{
		table: COLLECTOR_TABLES.siteActivity,
		event: COLLECTOR_EVENTS.siteActivity,
		columns: [
			str("report_id", "shield360.report.id"),
			recordTime("timestamp"),
			low("service", "shield360.ai_service"),
			u32("seconds", "shield360.duration_seconds"),
			u32("samples", "shield360.samples"),
			low("timezone", "host.timezone"),
		],
		engine: `ReplacingMergeTree(${INGESTED_AT_COLUMN})`,
		partitionBy: "toYYYYMM(timestamp)",
		sortBy: ["host_name", "report_id", "service"],
		ttl: { column: "timestamp", days: 365 },
	},
	{
		table: COLLECTOR_TABLES.appSpans,
		event: COLLECTOR_EVENTS.appSpan,
		columns: [
			str("app_id", "shield360.app.id"),
			str("app_name", "shield360.app.name"),
			time("started_at", "shield360.started_at"),
			time("ended_at", "shield360.ended_at"),
			u32("samples", "shield360.samples"),
		],
		engine: `ReplacingMergeTree(${INGESTED_AT_COLUMN})`,
		partitionBy: "toYYYYMM(started_at)",
		sortBy: ["host_name", "started_at", "app_id"],
		ttl: { column: "started_at", days: 90 },
	},
	{
		table: COLLECTOR_TABLES.machineStates,
		event: COLLECTOR_EVENTS.machineState,
		columns: [
			low("state", "shield360.machine.state"),
			time("started_at", "shield360.started_at"),
			time("ended_at", "shield360.ended_at"),
		],
		engine: `ReplacingMergeTree(${INGESTED_AT_COLUMN})`,
		partitionBy: "toYYYYMM(started_at)",
		sortBy: ["host_name", "started_at", "state"],
		ttl: { column: "started_at", days: 90 },
	},
	{
		table: COLLECTOR_TABLES.browsingVisits,
		event: COLLECTOR_EVENTS.browsingVisit,
		columns: [
			recordTime("visited_at"),
			str("url", "url.full"),
			low("browser", "shield360.browser"),
			u32("visits", "shield360.visits"),
			low("level", "shield360.browsing.level"),
		],
		engine: `ReplacingMergeTree(${INGESTED_AT_COLUMN})`,
		partitionBy: "toYYYYMM(visited_at)",
		sortBy: ["host_name", "visited_at", "browser", "url"],
		ttl: { column: "visited_at", days: 30 },
	},
	{
		table: COLLECTOR_TABLES.networkObservations,
		event: COLLECTOR_EVENTS.networkObservation,
		columns: [
			str("process", "process.executable.name"),
			str("process_path", "process.executable.path"),
			u32("pid", "process.pid"),
			str("os_user", "process.owner"),
			low("provider", "shield360.provider"),
			time("first_seen", "shield360.first_seen"),
			time("last_seen", "shield360.last_seen"),
			u32("samples", "shield360.samples"),
			str("key_fingerprints", "shield360.key_fingerprints"),
			// SHIELD: AI app detection — api | app | endpoint, and what the
			// process is: its macOS bundle and signing team, its product name,
			// and for generic runtimes the executable that started it.
			low("endpoint_kind", "shield360.netobserve.kind"),
			str("bundle_id", "shield360.app.bundle_id"),
			str("app_name", "shield360.app.name"),
			low("signer_team", "shield360.app.signer_team"),
			str("parent_process", "shield360.process.parent_name"),
			// SHIELD: per-process AI hostnames — the AI catalog hostnames the
			// process contacted (comma-separated; never any other name), and
			// whether the provider came from a hostname or an address.
			{ ...str("ai_hosts", "shield360.netobserve.hosts"), maxLength: 2048 },
			low("attribution", "shield360.netobserve.evidence"),
		],
		engine: "ReplacingMergeTree(last_seen)",
		partitionBy: "toYYYYMM(first_seen)",
		sortBy: [
			"host_name",
			"provider",
			"process",
			"process_path",
			"os_user",
			"first_seen",
		],
		ttl: { column: "last_seen", days: 365 },
	},
	{
		table: COLLECTOR_TABLES.heartbeats,
		event: COLLECTOR_EVENTS.heartbeat,
		columns: [
			recordTime("timestamp"),
			low("mode", "shield360.collector.mode"),
			low("browsing_level", "shield360.browsing.level"),
			bool("net_observe", "shield360.netobserve.enabled"),
			bool("fingerprint_keys", "shield360.netobserve.fingerprint_keys"),
			// SHIELD: the AI proxy's status, from heartbeats with mode "proxy"
			// (cli/internal/proxy/status.go). Names and counts only.
			low("policy_version", "shield360.proxy.policy_version"),
			time("policy_fetched_at", "shield360.proxy.policy_fetched_at"),
			low("listen_mode", "shield360.proxy.listen_mode"),
			str("upstreams", "shield360.proxy.upstreams"),
			uint("inspected", "shield360.proxy.inspected"),
			uint("blocked", "shield360.proxy.blocked"),
		],
		engine: "MergeTree",
		partitionBy: "toYYYYMM(timestamp)",
		sortBy: ["host_name", "timestamp"],
		ttl: { column: "timestamp", days: 30 },
	},
	{
		// SHIELD: an app's SDK says which guards it runs and in which mode,
		// every few minutes (sdk/typescript/src/guard/heartbeat.ts,
		// sdk/python/src/shield360/guard/_heartbeat.py), so "guard on" can be
		// known for an app whose guards had nothing to act on. A table of its
		// own: guard decision reports, counts and detections never read it.
		// Kinds and modes only, never content. Kept 30 days.
		table: COLLECTOR_TABLES.guardHeartbeats,
		event: COLLECTOR_EVENTS.guardHeartbeat,
		columns: [
			recordTime("seen_at"),
			// The app's service.name. The environment is the resource's (deployment.environment).
			low("app", "shield360.guard.app"),
			// {"pii":"block","moderation":"warn",...}: off | warn | block per guard kind.
			str("modes", "shield360.guard.modes"),
			// Whether any kind is in warn or block, and whether prompt-injection checks are on.
			bool("enforcing", "shield360.guard.enforcing"),
			bool("injection", "shield360.guard.injection"),
			low("sdk_name", "shield360.sdk.name"),
			low("sdk_version", "shield360.sdk.version"),
		],
		engine: "MergeTree",
		partitionBy: "toYYYYMM(seen_at)",
		sortBy: ["app", "seen_at"],
		ttl: { column: "seen_at", days: 30 },
	},
	{
		// Sensitive data a guard stopped or removed before it reached a model:
		// from coding agents (reported by the machine, over its collector token)
		// and from apps using the SDK (over a Shield360 API key). Compliance
		// evidence, so it is kept for seven years. The kind of data found is
		// recorded; the data itself never is.
		table: COLLECTOR_TABLES.guardEvents,
		event: COLLECTOR_EVENTS.guardDecision,
		columns: [
			str("event_id", "shield360.guard.event_id"),
			recordTime("occurred_at"),
			low("source", "shield360.guard.source"),
			low("client", "shield360.guard.client"),
			low("action", "shield360.guard.action"),
			low("target", "shield360.guard.target"),
			str("kinds", "shield360.guard.kinds"),
			str("tool", "shield360.guard.tool"),
			low("hook_event", "shield360.guard.hook_event"),
			low("guard_name", "shield360.guard.name"),
			str("session_id", "shield360.session.id"),
			low("model", "gen_ai.request.model"),
			// What a reviewer may see of each value found: a masked form and a
			// fingerprint keyed with the organisation's secret (JSON), the
			// fingerprints alone for searching, and the file or command that
			// was stopped, its values masked.
			str("findings", "shield360.guard.findings"),
			str("fingerprints", "shield360.guard.fingerprints"),
			str("subject", "shield360.guard.subject"),
			// SHIELD: which policy made the decision (the version the device
			// was handed), and the reason a warned person gave for sending
			// anyway. Both from the browser extension; empty otherwise.
			low("policy_version", "shield360.guard.policy_version"),
			{ ...str("override_reason", "shield360.guard.override_reason"), maxLength: OVERRIDE_REASON_MAX_LENGTH },
			// SHIELD: file uploads — a file the browser extension checked on its
			// way to an AI site: its type (extension), size bucket and whether
			// its text could be read. Never its name or content.
			low("file_type", "shield360.guard.file_type"),
			low("file_size", "shield360.guard.file_size"),
			low("file_inspection", "shield360.guard.file_inspection"),
			// SHIELD: security per app — the app (its service.name) an SDK or
			// guard check API decision was made in; empty for people's own tools.
			// Set by the platform from the SDK's report (app/api/guard/events).
			low("app", "shield360.guard.app"),
		],
		engine: `ReplacingMergeTree(${INGESTED_AT_COLUMN})`,
		partitionBy: "toYYYYMM(occurred_at)",
		sortBy: ["occurred_at", "event_id"],
		ttl: { column: "occurred_at", days: 2557 },
	},
	{
		// SHIELD: AI app security — what the checks of an app's SDK found
		// (indirect injection, jailbreaks, output findings, refused tools,
		// limits, MCP pinning, RAG tenant isolation). Written by
		// POST /api/ai-security/events with an API key. Per app (the service
		// name) and end customer: the tenant id as the organisation stores it,
		// the user id only as a keyed hash. Findings are kinds, masked tokens
		// and keyed fingerprints; the checked text never arrives.
		table: COLLECTOR_TABLES.aiSecurityEvents,
		event: COLLECTOR_EVENTS.aiSecurity,
		columns: [
			str("event_id", "shield360.ai_security.event_id"),
			recordTime("occurred_at"),
			low("app", "shield360.ai_security.app"),
			// indirect_injection | jailbreak | output | tool_permission | limits | mcp | rag
			low("check_name", "shield360.ai_security.check"),
			low("kind", "shield360.ai_security.kind"),
			low("mode", "shield360.ai_security.mode"),
			low("action", "shield360.ai_security.action"),
			low("source", "shield360.ai_security.source"),
			uint("count", "shield360.ai_security.count", "UInt32"),
			str("score", "shield360.ai_security.score"),
			str("rules", "shield360.ai_security.rules"),
			str("categories", "shield360.ai_security.categories"),
			low("rules_version", "shield360.ai_security.rules_version"),
			str("tool", "shield360.ai_security.tool"),
			str("server", "shield360.ai_security.server"),
			{ ...str("detail", "shield360.ai_security.detail"), maxLength: 500 },
			str("findings", "shield360.ai_security.findings"),
			str("fingerprints", "shield360.ai_security.fingerprints"),
			str("customer_tenant", "shield360.customer.tenant_id"),
			str("customer_user", "shield360.customer.user_id"),
			// SHIELD: data retention — when this row is deleted: stamped at ingest
			// from the period the tenant chose (Settings → Data retention).
			time("expires_at", "shield360.ai_security.expires_at"),
			// SHIELD: security event trace ids — the request's W3C trace and span (collector/trace-ids.ts).
			str("trace_id", "shield360.ai_security.trace_id"),
			str("span_id", "shield360.ai_security.span_id"),
		],
		engine: `ReplacingMergeTree(${INGESTED_AT_COLUMN})`,
		partitionBy: "toYYYYMM(occurred_at)",
		sortBy: ["app", "occurred_at", "event_id"],
		// The default period, for a row stamped without an expiry; the row TTL below is what applies.
		ttl: { column: "occurred_at", days: 400 },
		ttlExpression: "if(expires_at > occurred_at, toDateTime(expires_at), toDateTime(occurred_at) + INTERVAL 400 DAY)",
	},
	{
		// SHIELD: prompt injection found in what an agent read or was about to
		// send: by coding-agent hooks (over the machine's collector token) and
		// by the MCP gateway (written by the platform). Kept like guard events,
		// as compliance evidence. What matched is recorded as rule ids, a score
		// and per match a short masked snippet and a keyed fingerprint; the
		// content itself never is.
		table: COLLECTOR_TABLES.injectionEvents,
		event: COLLECTOR_EVENTS.injectionDetection,
		columns: [
			str("event_id", "shield360.injection.event_id"),
			recordTime("occurred_at"),
			// coding_agent | gateway | api | proxy
			low("origin", "shield360.injection.origin"),
			// The coding agent (claude-code, cursor…) or "mcp-gateway".
			low("client", "shield360.injection.client"),
			// prompt | tool_result | tool_description | tool_args | context | document | file
			low("source", "shield360.injection.source"),
			// What was configured, and what was done: block, or warn (which
			// includes block asked for where the agent cannot enforce it).
			low("mode", "shield360.injection.mode"),
			low("action", "shield360.injection.action"),
			bool("enforceable", "shield360.injection.enforceable"),
			str("score", "shield360.injection.score"),
			str("rules", "shield360.injection.rules"),
			str("categories", "shield360.injection.categories"),
			low("rules_version", "shield360.injection.version"),
			str("tool", "shield360.injection.tool"),
			low("hook_event", "shield360.injection.hook_event"),
			str("agent_id", "shield360.injection.agent_id"),
			str("agent_name", "shield360.injection.agent_name"),
			str("resource_id", "shield360.injection.resource_id"),
			str("session_id", "shield360.session.id"),
			// The file read, its values masked.
			str("subject", "shield360.injection.subject"),
			// Per match: rule, category, masked snippet, fingerprint (JSON).
			str("findings", "shield360.injection.findings"),
			str("fingerprints", "shield360.injection.fingerprints"),
			bool("llm_checked", "shield360.injection.llm_checked"),
			// SHIELD: security per app — the app (its service.name) a guard check
			// API detection was made for; empty otherwise.
			low("app", "shield360.injection.app"),
		],
		engine: `ReplacingMergeTree(${INGESTED_AT_COLUMN})`,
		partitionBy: "toYYYYMM(occurred_at)",
		sortBy: ["occurred_at", "event_id"],
		ttl: { column: "occurred_at", days: 2557 },
	},
	{
		// SHIELD: a sequence policy held for what an agent did: found live by
		// coding-agent hooks (over the machine's collector token) or the MCP
		// gateway, or afterwards by the scan of traces and gateway calls
		// (written by the platform). Kept like guard events, as compliance
		// evidence. The event id is derived from the policy, the session and
		// the call that completed the sequence, so the same violation found
		// twice is one record. Each matched event keeps its classification
		// and a masked summary (tool names only below full content capture);
		// never arguments, results or prompts.
		table: COLLECTOR_TABLES.policyViolations,
		event: COLLECTOR_EVENTS.sequenceViolation,
		columns: [
			str("event_id", "shield360.sequence.event_id"),
			recordTime("occurred_at"),
			// coding_agent | gateway | scan
			low("origin", "shield360.sequence.origin"),
			// The coding agent (claude-code, cursor…) or "mcp-gateway".
			low("client", "shield360.sequence.client"),
			low("policy_id", "shield360.sequence.policy_id"),
			str("policy_name", "shield360.sequence.policy_name"),
			// info | warning | critical
			low("severity", "shield360.sequence.severity"),
			// What was configured, and what was done: block, or warn (which
			// includes block asked for where the call could not be refused).
			low("mode", "shield360.sequence.mode"),
			low("action", "shield360.sequence.action"),
			bool("enforceable", "shield360.sequence.enforceable"),
			str("message", "shield360.sequence.message"),
			str("trigger_tool", "shield360.sequence.trigger"),
			low("hook_event", "shield360.sequence.hook_event"),
			str("session_id", "shield360.session.id"),
			str("agent_id", "shield360.sequence.agent_id"),
			str("agent_name", "shield360.sequence.agent_name"),
			// The matched events, earliest first (JSON), and their ids.
			str("matched", "shield360.sequence.matched"),
			str("matched_ids", "shield360.sequence.matched_ids"),
			low("rules_version", "shield360.sequence.version"),
		],
		engine: `ReplacingMergeTree(${INGESTED_AT_COLUMN})`,
		partitionBy: "toYYYYMM(occurred_at)",
		sortBy: ["occurred_at", "event_id"],
		ttl: { column: "occurred_at", days: 2557 },
	},
	{
		// SHIELD: interaction records — one row per prompt a person submitted
		// to an AI site, sensitive or not, from the browser extension: who,
		// when, which site, the model and account type where the page shows
		// them, the prompt's length, attached file types, the kinds of
		// sensitive data found (never the values) and the guard's decision.
		// Prompt and response text only where the organisation stores content
		// (lib/platform/retention/events.ts), emptied after
		// AI_INTERACTION_CONTENT_RETENTION_DAYS; the row is kept for
		// AI_INTERACTION_RETENTION_DAYS. A record is sent again with its reply
		// (same id and time), which replaces the first.
		table: COLLECTOR_TABLES.aiInteractions,
		event: COLLECTOR_EVENTS.aiInteraction,
		columns: [
			str("event_id", "shield360.interaction.id"),
			recordTime("occurred_at"),
			low("source", "shield360.interaction.source"),
			low("client", "shield360.interaction.client"),
			low("site", "shield360.interaction.site"),
			// company | personal | unknown, as the page showed it.
			low("account_type", "shield360.interaction.account_type"),
			low("model", "gen_ai.request.model"),
			uint("prompt_length", "shield360.interaction.prompt_length"),
			u32("attachment_count", "shield360.interaction.attachment_count"),
			str("attachment_types", "shield360.interaction.attachment_types"),
			str("kinds", "shield360.interaction.kinds"),
			// allowed | warned | warned-sent | redacted | blocked
			low("decision", "shield360.interaction.decision"),
			bool("sent", "shield360.interaction.sent"),
			low("policy_version", "shield360.interaction.policy_version"),
			{
				...str("prompt", "shield360.interaction.prompt"),
				maxLength: INTERACTION_CONTENT_MAX_LENGTH,
				ttlDays: AI_INTERACTION_CONTENT_RETENTION_DAYS,
			},
			{
				...str("response", "shield360.interaction.response"),
				maxLength: INTERACTION_CONTENT_MAX_LENGTH,
				ttlDays: AI_INTERACTION_CONTENT_RETENTION_DAYS,
			},
			uint("response_length", "shield360.interaction.response_length"),
			bool("content_truncated", "shield360.interaction.content_truncated"),
		],
		engine: `ReplacingMergeTree(${INGESTED_AT_COLUMN})`,
		partitionBy: "toYYYYMM(occurred_at)",
		sortBy: ["occurred_at", "event_id"],
		ttl: { column: "occurred_at", days: AI_INTERACTION_RETENTION_DAYS },
	},
	AI_SOFTWARE_SCHEMA,
	AI_RUNTIME_SCHEMA,
	RASP_EVENTS_SCHEMA,
	RASP_COMPONENTS_SCHEMA,
	RASP_VULNERABILITIES_SCHEMA,
	CONTAINMENT_EVENTS_SCHEMA,
];

export const SCHEMA_BY_EVENT = new Map(
	COLLECTOR_SCHEMA.map((schema) => [schema.event, schema])
);

/** Every column of a table, in the order the DDL declares them. */
export function allColumns(schema: CollectorTableSchema): CollectorColumn[] {
	return [...schema.columns, ...IDENTITY_COLUMNS, ...REPORTED_COLUMNS];
}

/**
 * `CREATE TABLE` for one collector table.
 *
 * The tenant leads the sort key so that reading one customer is a prefix scan
 * rather than a scan of every customer sharing the table. ClickHouse cannot
 * change a sort key's prefix in place, so this ordering is not something to
 * revisit once there is data.
 */
export function createTableQuery(schema: CollectorTableSchema): string {
	const columns = allColumns(schema)
		.map((column) => {
			// SHIELD: a column that ages out before its row.
			const ttl = column.ttlColumn ? ` TTL ${column.ttlColumn}` : column.ttlDays ? ` TTL toDateTime(${schema.ttl.column}) + INTERVAL ${column.ttlDays} DAY` : "";
			const fallback = column.default ? ` DEFAULT ${column.default}` : "";
			return `\t\t${column.name} ${column.type}${fallback}${ttl}`;
		})
		.join(",\n");
	const partition = schema.partitionBy
		? `\n\tPARTITION BY ${schema.partitionBy}`
		: "";
	return `
	CREATE TABLE IF NOT EXISTS ${schema.table} (
${columns},
		${INGESTED_AT_COLUMN} DateTime DEFAULT now()
	) ENGINE = ${schema.engine}${partition}
	ORDER BY (${[TENANT_COLUMN, ...schema.sortBy].join(", ")})
	TTL ${schema.ttlExpression ?? `toDateTime(${schema.ttl.column}) + INTERVAL ${schema.ttl.days} DAY`} DELETE`;
}

export const COLLECTOR_TABLE_QUERIES = COLLECTOR_SCHEMA.map(createTableQuery);
