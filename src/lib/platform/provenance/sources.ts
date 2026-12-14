import type { DataRetentionSettings } from "@/lib/platform/retention/model";
import { emptyTarget, extractPrivilege } from "@/lib/platform/provenance/extract";
import {
	clip,
	type DelegationHop,
	nextSeq,
	type PolicyDecision,
	provenanceRecordId,
	type ProvenanceRecord,
	type ProvenanceResult,
	recordHash,
} from "@/lib/platform/provenance/record";
import { tokenizeAction } from "@/lib/platform/provenance/tokenize";

// SHIELD: activity provenance — records from the sources that are not OTLP
// traces: the MCP gateway's tool calls (written by the platform as they
// happen) and the AI proxy's guard decisions (reported by machines as
// collector events).

const nowLiteral = (now = Date.now()) => new Date(now).toISOString().slice(0, 23).replace("T", " ");

function base(tenantId: string, recordId: string, now?: number): ProvenanceRecord {
	const at = nowLiteral(now);
	return {
		tenantId,
		recordId,
		seq: nextSeq(now),
		occurredAt: at,
		endedAt: at,
		durationMs: 0,
		source: "gateway",
		agent: "",
		agentVersion: "",
		agentId: "",
		model: "",
		provider: "",
		actionType: "other",
		actionTool: "",
		actionText: "",
		actionRetained: false,
		target: emptyTarget(),
		cloudResourceKey: "",
		hostName: "",
		hostId: "",
		containerId: "",
		osType: "",
		osArch: "",
		shell: "",
		runtime: "",
		execEnvironment: "",
		ciProvider: "",
		person: "",
		osUser: "",
		serviceAccount: "",
		cloudIdentity: "",
		privilegeLevel: "standard",
		privilegeReasons: [],
		assumedRole: "",
		permissionMode: "",
		result: "unknown",
		exitCode: null,
		errorType: "",
		policyDecision: "none",
		policySource: "",
		policyName: "",
		approvalDecision: "",
		approvalBy: "",
		approvalAt: null,
		approvalSource: "",
		overrideMarker: false,
		delegation: [],
		initiatingHuman: "",
		actingPrincipal: "",
		sessionId: "",
		traceId: "",
		spanId: "",
		parentSpanId: "",
		parentSessionId: "",
		runId: "",
		toolCallId: "",
		inputTokens: 0,
		outputTokens: 0,
		costUsd: 0,
		toolCostUsd: 0,
		sessionOutcome: "",
		recordHash: "",
	};
}

const finish = (record: ProvenanceRecord): ProvenanceRecord => ({ ...record, recordHash: recordHash(record) });

// ---------------------------------------------------------------------------
// MCP gateway

export type GatewayCall = {
	tenantId: string;
	agentId: string;
	agentName: string;
	tool?: string;
	resourceId?: string;
	resourceKind?: string;
	outcome: "ok" | "denied" | "error" | "not_found";
	error?: string;
	durationMs?: number;
	sessionId?: string;
	/** The call's arguments: kept only as a tokenized action, and only with storeActions. */
	args?: Record<string, unknown>;
	/** The grant the call acted under (resource kind/id), when known. */
	grant?: string;
};

/** Why the gateway refused a call, as a policy decision. */
function gatewayPolicy(call: GatewayCall): { decision: PolicyDecision; source: string; name: string } {
	if (call.outcome !== "denied") return { decision: "allow", source: "gateway", name: "" };
	const error = (call.error || "").toLowerCase();
	if (error.startsWith("sequence policy")) return { decision: "block", source: "sequence", name: clip(call.error?.split(":")[1]?.trim(), 128) };
	if (error.startsWith("prompt injection")) return { decision: "block", source: "injection", name: "" };
	if (error.includes("rate limited")) return { decision: "block", source: "rate_limit", name: "" };
	return { decision: "block", source: "gateway_grant", name: "" };
}

const JSON_ARG_CAP = 4096;

/** A tool's arguments as one line of text: strings cut, the whole bounded. */
export function argumentsText(args: Record<string, unknown> | undefined): string {
	if (!args || typeof args !== "object") return "";
	try {
		const cut = JSON.stringify(args, (_k, v) => (typeof v === "string" && v.length > 256 ? `${v.slice(0, 256)}…` : v));
		return cut.length > JSON_ARG_CAP ? cut.slice(0, JSON_ARG_CAP) : cut;
	} catch {
		return "";
	}
}

/** One gateway tool call as a record. */
export function recordFromGatewayCall(call: GatewayCall, settings: DataRetentionSettings, actionKey?: string, now?: number): ProvenanceRecord {
	const record = base(call.tenantId, provenanceRecordId(call.tenantId, "gateway", call.agentId, call.sessionId || "", call.tool || "", String(now ?? Date.now()), String(Math.random())), now);
	const tool = clip(call.tool, 256);
	const text = settings.storeActions && tool ? tokenizeAction(`${tool} ${argumentsText(call.args)}`.trim(), actionKey) : "";
	const result: ProvenanceResult = call.outcome === "ok" ? "success" : call.outcome === "denied" ? "denied" : "failure";
	const policy = gatewayPolicy(call);
	const grant = clip(call.grant || [call.resourceKind, call.resourceId].filter(Boolean).join("/"), 128);
	const delegation: DelegationHop[] = [
		{ type: "agent", id: clip(call.agentName || call.agentId, 128), ...(call.sessionId ? { session: clip(call.sessionId, 128) } : {}), ...(grant ? { grant } : {}) },
		{ type: "mcp_server", id: clip(call.resourceId || "mcp-gateway", 128), ...(tool ? { grant: tool } : {}) },
	];
	const start = now ?? Date.now();
	return finish({
		...record,
		occurredAt: nowLiteral(start - Math.max(0, call.durationMs || 0)),
		endedAt: nowLiteral(start),
		durationMs: Math.max(0, Math.round(call.durationMs || 0)),
		source: "gateway",
		agent: clip(call.agentName, 128),
		agentId: clip(call.agentId, 128),
		actionType: "mcp_tool",
		actionTool: tool,
		actionText: text,
		actionRetained: !!text,
		target: { ...emptyTarget(), kind: "mcp", host: clip(call.resourceId, 128), resource: tool.slice(0, 128) },
		serviceAccount: clip(`agent:${call.agentName || call.agentId}`, 256),
		result,
		errorType: result === "success" ? "" : clip(call.outcome, 32),
		policyDecision: policy.decision,
		policySource: policy.source,
		policyName: policy.name,
		delegation,
		initiatingHuman: "",
		actingPrincipal: clip(call.agentName || call.agentId, 256),
		sessionId: clip(call.sessionId, 128),
	});
}

// ---------------------------------------------------------------------------
// AI proxy

const PROXY_DECISIONS: Record<string, PolicyDecision> = { block: "block", blocked: "block", deny: "block", redact: "redact", redacted: "redact", warn: "warn", warned: "warn" };

/**
 * One AI proxy guard decision as a record: the AI request an app or agent
 * made through the proxy, what was found and what was done. The prompt itself
 * never reaches the platform.
 */
export function recordFromProxyDecision(tenantId: string, attrs: Record<string, unknown>, occurredAt: string, collectorId: string, now?: number): ProvenanceRecord | null {
	const text = (key: string) => (typeof attrs[key] === "string" ? (attrs[key] as string) : attrs[key] === undefined || attrs[key] === null ? "" : String(attrs[key]));
	if (text("shield360.guard.source") !== "proxy") return null;
	const eventId = text("shield360.guard.event_id");
	if (!eventId) return null;
	const action = text("shield360.guard.action").toLowerCase();
	const decision = PROXY_DECISIONS[action] || "none";
	const client = clip(text("shield360.guard.client"), 128);
	const person = clip(text("user.name"), 256);
	const host = clip(text("host.name"), 253);
	const unavailable = attrs["shield360.guard.policy_unavailable"] === true || text("shield360.guard.policy_unavailable") === "true";
	const delegation: DelegationHop[] = [];
	if (person) delegation.push({ type: "human", id: person });
	delegation.push({ type: "agent", id: client || "ai-proxy" });
	const privilege = extractPrivilege("ai_request", "", {});
	const record = base(tenantId, provenanceRecordId(tenantId, "proxy", eventId), now);
	const number = (key: string) => {
		const n = Number(attrs[key]);
		return Number.isFinite(n) && n > 0 ? n : 0;
	};
	return finish({
		...record,
		occurredAt: occurredAt.slice(0, 23),
		endedAt: occurredAt.slice(0, 23),
		source: "proxy",
		agent: client,
		model: clip(text("gen_ai.request.model"), 128),
		provider: clip(client.replace(/-api$/, ""), 64),
		actionType: "ai_request",
		actionTool: clip(text("shield360.guard.name"), 128),
		target: { ...emptyTarget(), kind: "model", host: clip(client.replace(/-api$/, ""), 128), resource: clip(text("gen_ai.request.model"), 128) },
		hostName: host,
		hostId: clip(collectorId, 128),
		osType: clip(text("os.type"), 32),
		person,
		privilegeLevel: privilege.level,
		result: decision === "block" ? "denied" : "success",
		errorType: decision === "block" ? (unavailable ? "policy_unavailable" : "guard_blocked") : "",
		policyDecision: decision,
		policySource: "proxy",
		policyName: clip(text("shield360.guard.kinds"), 128),
		delegation,
		initiatingHuman: person,
		actingPrincipal: client,
		inputTokens: number("gen_ai.usage.input_tokens"),
		outputTokens: number("gen_ai.usage.output_tokens"),
	});
}
