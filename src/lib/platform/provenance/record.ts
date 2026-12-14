import { createHash } from "crypto";
import type { ActionType, PrivilegeLevel, Target } from "@/lib/platform/provenance/extract";

// SHIELD: activity provenance — one record per action an AI agent took: who
// did what, through which agent and model, on what system, under whose
// authority, at what cost and with what result. Pure: no database.
//
// A record is assembled at ingest (assemble.ts, gateway.ts) from what the
// coding-agent hooks, SDKs, the MCP gateway and the AI proxy send, after Data
// retention has run, so it never holds more than the tenant stores: without
// "Actions (tokenized)" the action's text and the targets read from it are
// empty and only its type is kept.
//
// Tamper evidence: every record has a canonical serialisation
// (canonicalRecord) — its fields in a fixed order, the ingest-only fields
// left out — and record_hash, the SHA-256 of that serialisation in the form
// the record is stored in. When a record is written (chain.ts, ledger.ts) it
// is given the next `seq` of its tenant's hash chain, gapless from 1, and
// chain_hash = SHA-256(prev_chain_hash || record_hash). The `seq` assembly
// sets here is provisional and replaced then.

export const PROVENANCE_TABLE = "shield360_activity_provenance";
/** Kept like the other compliance evidence (guard events, violations): seven years. */
export const PROVENANCE_TTL_DAYS = 2557;

export { POLICY_DECISIONS, PROVENANCE_RESULTS, PROVENANCE_SOURCES } from "@/lib/platform/provenance/constants";
export type { PolicyDecision, ProvenanceResult, ProvenanceSource } from "@/lib/platform/provenance/constants";
import type { PolicyDecision, ProvenanceResult, ProvenanceSource } from "@/lib/platform/provenance/constants";

/** One hop in the chain of delegation: human → agent → sub-agent(s) → tool. */
export type DelegationHop = {
	/** human | agent | subagent | service_account | mcp_server | tool */
	type: string;
	id: string;
	/** The session the hop acted in, when it had one. */
	session?: string;
	/** The grant or permission it acted under: a permission mode, a gateway grant. */
	grant?: string;
};

export type ProvenanceRecord = {
	tenantId: string;
	recordId: string;
	seq: string;
	occurredAt: string;
	endedAt: string;
	durationMs: number;
	source: ProvenanceSource;
	agent: string;
	agentVersion: string;
	agentId: string;
	model: string;
	provider: string;
	actionType: ActionType;
	actionTool: string;
	/** The tokenized action; "" when Actions (tokenized) is off. */
	actionText: string;
	actionRetained: boolean;
	target: Target;
	/** provider:account:region:resource, for joining cloud costs later; "" when not a cloud resource. */
	cloudResourceKey: string;
	hostName: string;
	hostId: string;
	containerId: string;
	osType: string;
	osArch: string;
	shell: string;
	runtime: string;
	execEnvironment: string;
	ciProvider: string;
	person: string;
	osUser: string;
	serviceAccount: string;
	cloudIdentity: string;
	privilegeLevel: PrivilegeLevel;
	privilegeReasons: string[];
	assumedRole: string;
	permissionMode: string;
	result: ProvenanceResult;
	exitCode: number | null;
	errorType: string;
	policyDecision: PolicyDecision;
	policySource: string;
	policyName: string;
	approvalDecision: string;
	approvalBy: string;
	approvalAt: string | null;
	approvalSource: string;
	/** A person sent something a guard warned about anyway (the reason itself follows Data retention). */
	overrideMarker: boolean;
	delegation: DelegationHop[];
	initiatingHuman: string;
	actingPrincipal: string;
	sessionId: string;
	traceId: string;
	spanId: string;
	parentSpanId: string;
	parentSessionId: string;
	runId: string;
	toolCallId: string;
	inputTokens: number;
	outputTokens: number;
	costUsd: number;
	toolCostUsd: number;
	sessionOutcome: string;
	recordHash: string;
	/** SHIELD: the chain hash of the record before this one (seq − 1); set when written. */
	prevChainHash?: string;
	/** SHIELD: SHA-256(prevChainHash || recordHash), hex; set when written. */
	chainHash?: string;
};

/** A stable id for a record from where it came from: the same span sent twice is one record. */
export function provenanceRecordId(...parts: string[]): string {
	return createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 32);
}

let counter = 0;
/** The tenant-ordering sequence for a record written now. */
export function nextSeq(now = Date.now()): string {
	counter = (counter + 1) % 4096;
	return (BigInt(now) * BigInt(4096) + BigInt(counter)).toString();
}

/** The fields record_hash covers, in the order they are serialised (the offline verifier lists them too). */
export const HASHED_FIELDS: (keyof ProvenanceRecord)[] = [
	"tenantId",
	"recordId",
	"occurredAt",
	"endedAt",
	"durationMs",
	"source",
	"agent",
	"agentVersion",
	"agentId",
	"model",
	"provider",
	"actionType",
	"actionTool",
	"actionText",
	"actionRetained",
	"target",
	"cloudResourceKey",
	"hostName",
	"hostId",
	"containerId",
	"osType",
	"osArch",
	"shell",
	"runtime",
	"execEnvironment",
	"ciProvider",
	"person",
	"osUser",
	"serviceAccount",
	"cloudIdentity",
	"privilegeLevel",
	"privilegeReasons",
	"assumedRole",
	"permissionMode",
	"result",
	"exitCode",
	"errorType",
	"policyDecision",
	"policySource",
	"policyName",
	"approvalDecision",
	"approvalBy",
	"approvalAt",
	"approvalSource",
	"overrideMarker",
	"delegation",
	"initiatingHuman",
	"actingPrincipal",
	"sessionId",
	"traceId",
	"spanId",
	"parentSpanId",
	"parentSessionId",
	"runId",
	"toolCallId",
	"inputTokens",
	"outputTokens",
	"costUsd",
	"toolCostUsd",
	"sessionOutcome",
];

function canonical(value: unknown): string {
	if (value === null || value === undefined) return "null";
	if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
	if (typeof value === "object") {
		const obj = value as Record<string, unknown>;
		return `{${Object.keys(obj)
			.filter((k) => obj[k] !== undefined)
			.sort()
			.map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`)
			.join(",")}}`;
	}
	if (typeof value === "number") return Number.isFinite(value) ? String(Number(value.toFixed(9))) : "null";
	return JSON.stringify(value);
}

/**
 * The canonical serialisation of a record: its fields in a fixed order, keys
 * of nested objects sorted, numbers normalised, `seq` and `recordHash` (which
 * depend on when and how it was written) left out. The same record always
 * serialises to the same bytes.
 */
export function canonicalRecord(record: ProvenanceRecord): string {
	return `{${HASHED_FIELDS.map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}

/** SHA-256 of the canonical serialisation, hex. */
export function recordHash(record: ProvenanceRecord): string {
	return createHash("sha256").update(canonicalRecord(record)).digest("hex");
}

/** Clamps a free-form value to what a column holds. */
export const clip = (value: unknown, max = 256): string => (typeof value === "string" ? value.slice(0, max) : value === undefined || value === null ? "" : String(value).slice(0, max));

/** A cloud resource as a join key for cloud cost data; "" when not one. */
export function cloudResourceKey(t: Target): string {
	if (t.kind !== "cloud" || !t.cloudProvider || !t.resource) return "";
	return [t.cloudProvider, t.cloudAccount, t.cloudRegion, t.resource].join(":").slice(0, 512);
}

/** A record as a ClickHouse row. */
export function toRow(r: ProvenanceRecord): Record<string, unknown> {
	return {
		database_config_id: r.tenantId,
		record_id: r.recordId,
		seq: r.seq,
		occurred_at: r.occurredAt,
		ended_at: r.endedAt,
		duration_ms: Math.max(0, Math.round(r.durationMs)),
		source: r.source,
		agent: r.agent,
		agent_version: r.agentVersion,
		agent_id: r.agentId,
		model: r.model,
		provider: r.provider,
		action_type: r.actionType,
		action_tool: r.actionTool,
		action_text: r.actionText,
		action_retained: r.actionRetained ? 1 : 0,
		target_kind: r.target.kind,
		target_host: r.target.host,
		target_resource: r.target.resource,
		target_database: r.target.database,
		target_cloud_provider: r.target.cloudProvider,
		target_cloud_account: r.target.cloudAccount,
		target_cloud_region: r.target.cloudRegion,
		target_cloud_service: r.target.cloudService,
		target_k8s_context: r.target.k8sContext,
		target_k8s_namespace: r.target.k8sNamespace,
		target_git_remote: r.target.gitRemote,
		target_path_category: r.target.pathCategory,
		cloud_resource_key: r.cloudResourceKey,
		host_name: r.hostName,
		host_id: r.hostId,
		container_id: r.containerId,
		os_type: r.osType,
		os_arch: r.osArch,
		shell: r.shell,
		runtime: r.runtime,
		exec_environment: r.execEnvironment,
		ci_provider: r.ciProvider,
		person: r.person,
		os_user: r.osUser,
		service_account: r.serviceAccount,
		cloud_identity: r.cloudIdentity,
		privilege_level: r.privilegeLevel,
		privilege_reasons: r.privilegeReasons,
		assumed_role: r.assumedRole,
		permission_mode: r.permissionMode,
		result: r.result,
		exit_code: r.exitCode,
		error_type: r.errorType,
		policy_decision: r.policyDecision,
		policy_source: r.policySource,
		policy_name: r.policyName,
		approval_decision: r.approvalDecision,
		approval_by: r.approvalBy,
		approval_at: r.approvalAt,
		approval_source: r.approvalSource,
		override_marker: r.overrideMarker ? 1 : 0,
		delegation: JSON.stringify(r.delegation),
		initiating_human: r.initiatingHuman,
		acting_principal: r.actingPrincipal,
		session_id: r.sessionId,
		trace_id: r.traceId,
		span_id: r.spanId,
		parent_span_id: r.parentSpanId,
		parent_session_id: r.parentSessionId,
		run_id: r.runId,
		tool_call_id: r.toolCallId,
		input_tokens: Math.max(0, Math.round(r.inputTokens)),
		output_tokens: Math.max(0, Math.round(r.outputTokens)),
		cost_usd: r.costUsd,
		tool_cost_usd: r.toolCostUsd,
		session_outcome: r.sessionOutcome,
		record_hash: r.recordHash,
		prev_chain_hash: r.prevChainHash || "",
		chain_hash: r.chainHash || "",
	};
}

/** ClickHouse DDL for the table; the column order matches toRow. */
export const PROVENANCE_TABLE_DDL = `
	CREATE TABLE IF NOT EXISTS ${PROVENANCE_TABLE} (
		database_config_id String,
		record_id String,
		seq UInt64,
		occurred_at DateTime64(3),
		ended_at DateTime64(3),
		duration_ms UInt64,
		source LowCardinality(String),
		agent LowCardinality(String),
		agent_version String,
		agent_id String,
		model LowCardinality(String),
		provider LowCardinality(String),
		action_type LowCardinality(String),
		action_tool String,
		action_text String,
		action_retained UInt8,
		target_kind LowCardinality(String),
		target_host String,
		target_resource String,
		target_database String,
		target_cloud_provider LowCardinality(String),
		target_cloud_account String,
		target_cloud_region LowCardinality(String),
		target_cloud_service LowCardinality(String),
		target_k8s_context String,
		target_k8s_namespace String,
		target_git_remote String,
		target_path_category LowCardinality(String),
		cloud_resource_key String,
		host_name String,
		host_id String,
		container_id String,
		os_type LowCardinality(String),
		os_arch LowCardinality(String),
		shell LowCardinality(String),
		runtime LowCardinality(String),
		exec_environment LowCardinality(String),
		ci_provider LowCardinality(String),
		person String,
		os_user String,
		service_account String,
		cloud_identity String,
		privilege_level LowCardinality(String),
		privilege_reasons Array(LowCardinality(String)),
		assumed_role String,
		permission_mode LowCardinality(String),
		result LowCardinality(String),
		exit_code Nullable(Int32),
		error_type LowCardinality(String),
		policy_decision LowCardinality(String),
		policy_source LowCardinality(String),
		policy_name String,
		approval_decision LowCardinality(String),
		approval_by String,
		approval_at Nullable(DateTime64(3)),
		approval_source LowCardinality(String),
		override_marker UInt8,
		delegation String,
		initiating_human String,
		acting_principal String,
		session_id String,
		trace_id String,
		span_id String,
		parent_span_id String,
		parent_session_id String,
		run_id String,
		tool_call_id String,
		input_tokens UInt64,
		output_tokens UInt64,
		cost_usd Float64,
		tool_cost_usd Float64,
		session_outcome LowCardinality(String),
		record_hash String,
		ingested_at DateTime DEFAULT now(),
		INDEX idx_session session_id TYPE bloom_filter GRANULARITY 4,
		INDEX idx_action_type action_type TYPE set(32) GRANULARITY 4,
		INDEX idx_seq seq TYPE minmax GRANULARITY 4
	) ENGINE = ReplacingMergeTree(ingested_at)
	PARTITION BY toYYYYMM(occurred_at)
	ORDER BY (database_config_id, occurred_at, record_id)
	TTL toDateTime(occurred_at) + INTERVAL ${PROVENANCE_TTL_DAYS} DAY DELETE`;
