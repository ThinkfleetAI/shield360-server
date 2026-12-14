import { anyValueToString, nanosToDateTime64 } from "@/lib/platform/otlp/rows";
import type { DataRetentionSettings } from "@/lib/platform/retention/model";
import { ACTION_TEXT_ATTRIBUTE } from "@/lib/platform/retention/content";
import {
	type ActionType,
	ACTION_TYPES,
	classifyAction,
	emptyTarget,
	extractPrivilege,
	extractTarget,
	repoOf,
	type Target,
} from "@/lib/platform/provenance/extract";
// SHIELD: NVIDIA OpenShell sandbox decisions (recordFromOpenShellSpan).
import { OPENSHELL_ATTRS, isOpenShellSpanName } from "@/lib/platform/openshell/attributes";
import {
	clip,
	cloudResourceKey,
	type DelegationHop,
	nextSeq,
	type PolicyDecision,
	provenanceRecordId,
	type ProvenanceRecord,
	type ProvenanceResult,
	type ProvenanceSource,
	recordHash,
} from "@/lib/platform/provenance/record";

// SHIELD: activity provenance — records from OTLP traces, at ingest.
//
// Runs on a decoded export request after Data retention has taken out what
// the tenant does not store (lib/platform/retention/apply.ts), so a record
// holds nothing the tenant's traces do not: with "Actions (tokenized)" off
// there is no action text, and no target or command-derived privilege is
// read from it — only the kind of action.
//
// What becomes a record:
//   - coding-agent hook spans: tool calls, edits, commits, pull requests,
//     sub-agents, model turns, guard decisions, approvals, the session itself;
//   - SDK spans that execute a tool (gen_ai.operation.name = execute_tool) or
//     call an MCP tool (mcp.method.name = tools/call).
// SHIELD: and NVIDIA OpenShell spans (openshell.<class>): a sandbox's policy
// decision about a connection, request or SSH session, a process it
// started, a policy it loaded (recordFromOpenShellSpan).
// Everything else (model calls from SDK apps, HTTP spans) stays in traces.

type Obj = Record<string, unknown>;
type KeyValue = { key?: unknown; value?: Obj };
const list = (value: unknown): Obj[] => (Array.isArray(value) ? (value as Obj[]) : []);

const CODING_SPANS: Record<string, ActionType | null> = {
	"coding_agent.tool.call": null,
	"coding_agent.edit.decision": "file_edit",
	"coding_agent.git.commit": "git",
	"coding_agent.git.pull_request": "git",
	"coding_agent.subagent": "subagent",
	"coding_agent.llm.turn": "model_call",
	"coding_agent.session": "session",
	"coding_agent.guard.blocked": null,
	"coding_agent.guard.warned": null,
	"coding_agent.approval": "approval",
};

/** Attributes as text: resource first, the span's own over them. */
function attributesOf(resource: unknown, span: unknown): Record<string, string> {
	const out: Record<string, string> = {};
	for (const source of [resource, span]) {
		for (const kv of list(source) as KeyValue[]) {
			if (typeof kv?.key !== "string" || !kv.key) continue;
			out[kv.key] = anyValueToString(kv.value).slice(0, 4096);
		}
	}
	return out;
}

/** Ids arrive as hex (OTLP/JSON) or base64 (decoded protobuf); hex either way. */
export function idHex(value: unknown): string {
	if (typeof value !== "string" || !value) return "";
	if (/^[0-9a-fA-F]+$/.test(value) && (value.length === 16 || value.length === 32)) return value.toLowerCase();
	try {
		return Buffer.from(value, "base64").toString("hex");
	} catch {
		return "";
	}
}

const first = (a: Record<string, string>, ...keys: string[]): string => {
	for (const key of keys) {
		const v = a[key];
		if (typeof v === "string" && v.trim()) return v.trim();
	}
	return "";
};

const number = (value: string | undefined): number => {
	const n = Number(value);
	return Number.isFinite(n) && n > 0 ? n : 0;
};

function nanos(value: unknown): bigint | null {
	if (value === undefined || value === null || value === "") return null;
	try {
		return BigInt(typeof value === "number" ? Math.trunc(value) : String(value));
	} catch {
		return null;
	}
}

/** Which source a span is, or null when it does not describe an agent's action. */
export function sourceOf(name: string, a: Record<string, string>): ProvenanceSource | null {
	if (name in CODING_SPANS) return "coding_agent";
	if (isOpenShellSpanName(name)) return "openshell";
	if (name.startsWith("coding_agent.")) return null;
	const op = (a["gen_ai.operation.name"] || "").toLowerCase();
	if (op === "execute_tool") return "sdk";
	if ((a["mcp.method.name"] || "") === "tools/call") return "sdk";
	return null;
}

function resultOf(name: string, span: Obj, a: Record<string, string>): { result: ProvenanceResult; exitCode: number | null; errorType: string } {
	const exitRaw = first(a, "coding_agent.tool.exit_code", "process.exit.code");
	const exitCode = exitRaw !== "" && Number.isFinite(Number(exitRaw)) ? Math.trunc(Number(exitRaw)) : null;
	const errorType = clip(first(a, "error.type"), 64);
	if (name === "coding_agent.guard.blocked") return { result: "denied", exitCode, errorType: errorType || "guard_blocked" };
	const decision = (a["coding_agent.approval.decision"] || "").toLowerCase();
	if (decision === "deny") return { result: "denied", exitCode, errorType: errorType || "approval_denied" };
	if (/permission|denied|forbidden|unauthori[sz]ed/i.test(errorType)) return { result: "denied", exitCode, errorType };
	const status = (span.status as Obj | undefined)?.code;
	const failed = status === 2 || status === "STATUS_CODE_ERROR" || a["coding_agent.tool.errored"] === "true" || (exitCode !== null && exitCode !== 0);
	if (failed) return { result: "failure", exitCode, errorType: errorType || (exitCode !== null && exitCode !== 0 ? "exit_code" : "error") };
	if (name === "coding_agent.edit.decision") {
		const d = (a["coding_agent.edit.decision"] || "").toLowerCase();
		if (d === "reject") return { result: "denied", exitCode, errorType: "edit_rejected" };
	}
	if (name === "coding_agent.approval" || name === "coding_agent.guard.warned") return { result: "unknown", exitCode, errorType };
	return { result: "success", exitCode, errorType };
}

function policyOf(name: string, a: Record<string, string>): { decision: PolicyDecision; source: string; name: string } {
	if (name === "coding_agent.guard.blocked") return { decision: "block", source: "guard", name: clip(a["coding_agent.guard.kinds"], 128) };
	if (name === "coding_agent.guard.warned") return { decision: "warn", source: "guard", name: clip(a["coding_agent.guard.kinds"], 128) };
	const guard = (a["coding_agent.guard.action"] || "").toLowerCase();
	if (guard === "block" || guard === "warn" || guard === "redact") return { decision: guard, source: "guard", name: clip(a["coding_agent.guard.kinds"], 128) };
	const seq = (a["coding_agent.sequence.action"] || a["shield360.sequence.action"] || "").toLowerCase();
	if (seq === "block" || seq === "warn") return { decision: seq, source: "sequence", name: clip(a["coding_agent.sequence.policy_name"] || a["shield360.sequence.policy_name"], 128) };
	return { decision: "none", source: "", name: "" };
}

const HOP_TYPES = new Set(["human", "agent", "subagent", "service_account", "mcp_server", "tool"]);

/** The chain as a hook sent it, checked and bounded; null when unreadable. */
export function parseDelegation(raw: string): DelegationHop[] | null {
	if (!raw) return null;
	try {
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed)) return null;
		const hops: DelegationHop[] = [];
		for (const hop of parsed.slice(0, 16)) {
			if (!hop || typeof hop !== "object") continue;
			const type = String((hop as Obj).type || "");
			const id = clip((hop as Obj).id, 256);
			if (!HOP_TYPES.has(type) || !id) continue;
			const out: DelegationHop = { type, id };
			const session = clip((hop as Obj).session, 128);
			const grant = clip((hop as Obj).grant, 128);
			if (session) out.session = session;
			if (grant) out.grant = grant;
			hops.push(out);
		}
		return hops.length ? hops : null;
	} catch {
		return null;
	}
}

/**
 * The chain of delegation for an action: as the hook sent it, or built from
 * what the span says — the person, the agent (with its permission mode), the
 * session it was a sub-agent of, and the MCP server the tool came from.
 */
export function delegationOf(a: Record<string, string>, ctx: { person: string; agent: string; sessionId: string; parentSessionId: string; permissionMode: string; mcpServer: string; toolName: string }): DelegationHop[] {
	const sent = parseDelegation(a["coding_agent.delegation.chain"] || "");
	const hops: DelegationHop[] = sent ? [...sent] : [];
	if (!sent) {
		if (ctx.person) hops.push({ type: "human", id: ctx.person });
		if (ctx.parentSessionId && ctx.parentSessionId !== ctx.sessionId) {
			hops.push({ type: "agent", id: ctx.agent || "agent", session: ctx.parentSessionId, ...(ctx.permissionMode ? { grant: ctx.permissionMode } : {}) });
			hops.push({ type: "subagent", id: clip(a["coding_agent.subagent.type"] || ctx.agent || "subagent", 128), session: ctx.sessionId });
		} else if (ctx.agent) {
			hops.push({ type: "agent", id: ctx.agent, ...(ctx.sessionId ? { session: ctx.sessionId } : {}), ...(ctx.permissionMode ? { grant: ctx.permissionMode } : {}) });
		}
	}
	if (ctx.mcpServer && !hops.some((h) => h.type === "mcp_server")) hops.push({ type: "mcp_server", id: ctx.mcpServer, grant: ctx.toolName || undefined });
	return hops.map((h) => Object.fromEntries(Object.entries(h).filter(([, v]) => v !== undefined && v !== "")) as DelegationHop);
}

export function principalsOf(hops: DelegationHop[], a: Record<string, string>): { initiatingHuman: string; actingPrincipal: string } {
	const human = hops.find((h) => h.type === "human")?.id || "";
	const acting = [...hops].reverse().find((h) => h.type === "agent" || h.type === "subagent" || h.type === "service_account")?.id || "";
	return {
		initiatingHuman: clip(a["coding_agent.delegation.initiating_human"] || human, 256),
		actingPrincipal: clip(a["coding_agent.delegation.acting_principal"] || acting, 256),
	};
}

function cloudIdentityOf(a: Record<string, string>): string {
	const parts: string[] = [];
	const awsRole = a["coding_agent.identity.aws.role"];
	const awsProfile = a["coding_agent.identity.aws.profile"];
	if (awsRole || awsProfile) parts.push(`aws:${[awsProfile, awsRole].filter(Boolean).join("/")}`);
	const gcp = a["coding_agent.identity.gcp.account"];
	if (gcp) parts.push(`gcp:${gcp}`);
	const azure = a["coding_agent.identity.azure.subscription"];
	if (azure) parts.push(`azure:${azure}`);
	return parts.join(" ").slice(0, 256);
}

/** The action type a span describes. */
function actionTypeOf(name: string, a: Record<string, string>, tool: string, text: string): ActionType {
	const sent = a["coding_agent.action.type"];
	if (sent && (ACTION_TYPES as readonly string[]).includes(sent) && sent !== "session" && sent !== "approval") return sent as ActionType;
	const fixed = CODING_SPANS[name];
	if (fixed) return fixed;
	if (a["mcp.method.name"] === "tools/call" || a["coding_agent.mcp.server_name"]) return "mcp_tool";
	return classifyAction(tool, text || a["coding_agent.tool.command"] || "");
}

export type AssembleOptions = {
	tenantId: string;
	settings: DataRetentionSettings;
	now?: number;
};

/** A cheap look at a span before its attributes are read in full: could it be an action? */
function mayBeAction(name: string, span: Obj): boolean {
	if (name in CODING_SPANS) return true;
	if (isOpenShellSpanName(name)) return true;
	if (name.startsWith("coding_agent.")) return false;
	for (const kv of list(span.attributes) as KeyValue[]) {
		if (kv?.key === "gen_ai.operation.name" && kv.value?.stringValue === "execute_tool") return true;
		if (kv?.key === "mcp.method.name" && kv.value?.stringValue === "tools/call") return true;
	}
	return false;
}

/** One span as a provenance record, or null when it is not an agent's action. */
export function recordFromSpan(resourceAttributes: unknown, span: Obj, options: AssembleOptions): ProvenanceRecord | null {
	const name = typeof span.name === "string" ? span.name : "";
	if (!mayBeAction(name, span)) return null;
	const a = attributesOf(resourceAttributes, span.attributes);
	const source = sourceOf(name, a);
	if (!source) return null;
	if (source === "openshell") return recordFromOpenShellSpan(name, a, span, options);
	const retained = options.settings.storeActions;
	const text = retained ? clip(a[ACTION_TEXT_ATTRIBUTE], 1100) : "";
	const tool = clip(first(a, "gen_ai.tool.name", "coding_agent.edit.tool.name", "coding_agent.guard.tool", "mcp.tool.name", "coding_agent.subagent.type") || (name === "coding_agent.llm.turn" ? "" : name), 256);
	const actionType = actionTypeOf(name, a, tool, text);
	const mcpServer = first(a, "coding_agent.mcp.server_name", "mcp.server.name");
	const repoUrl = first(a, "vcs.repository.url.full");
	let target: Target = retained
		? extractTarget(actionType, text, {
				toolName: tool,
				url: first(a, "url.full", "http.url"),
				serverAddress: first(a, "server.address", "net.peer.name"),
				dbName: first(a, "db.namespace", "db.name"),
				mcpServer,
				repoUrl,
			})
		: actionType === "mcp_tool"
			? extractTarget(actionType, "", { toolName: tool, mcpServer })
			: emptyTarget();
	// What a commit or pull request produced is an outcome, not the action's
	// text: kept whatever the Actions setting, so cost per merged pull request
	// can be worked out.
	if (name === "coding_agent.git.pull_request" || name === "coding_agent.git.commit") target = gitOutcome(name, a, target);
	const permissionMode = clip(first(a, "coding_agent.policy.permission_mode", "coding_agent.session.permission_mode", "coding_agent.approval.mode"), 64);
	const privilege = extractPrivilege(actionType, text, {
		execPrivilege: a["coding_agent.exec.privilege"],
		permissionMode,
		k8sContext: target.k8sContext || a["coding_agent.identity.k8s.context"],
		awsRole: a["coding_agent.identity.aws.role"],
		awsProfile: a["coding_agent.identity.aws.profile"],
	});
	const person = clip(first(a, "user.email", "enduser.id", "gen_ai.user.email", "gen_ai.request.user", "gen_ai.user.name"), 256);
	const osUser = clip(a["coding_agent.os_user"], 128);
	const agent = clip(first(a, "coding_agent.client", "gen_ai.agent.name", "service.name"), 128);
	const sessionId = clip(first(a, "coding_agent.session.id", "gen_ai.conversation.id", "session.id"), 128);
	const parentSessionId = clip(a["coding_agent.agent.parent_id"], 128);
	const delegation = delegationOf(a, { person: person || osUser, agent, sessionId, parentSessionId, permissionMode, mcpServer, toolName: tool });
	const principals = principalsOf(delegation, a);
	const { result, exitCode, errorType } = resultOf(name, span, a);
	const policy = policyOf(name, a);

	const start = nanos(span.startTimeUnixNano);
	const end = nanos(span.endTimeUnixNano);
	const occurredAt = millisTime(span.startTimeUnixNano) || new Date(options.now ?? Date.now()).toISOString().slice(0, 23).replace("T", " ");
	const endedAt = millisTime(span.endTimeUnixNano) || occurredAt;
	const durationMs = number(a["coding_agent.tool.duration_ms"]) || (start !== null && end !== null && end > start ? Number((end - start) / BigInt(1_000_000)) : 0);
	const traceId = idHex(span.traceId);
	const spanId = idHex(span.spanId);

	const isSession = name === "coding_agent.session";
	const record: ProvenanceRecord = {
		tenantId: options.tenantId,
		recordId: provenanceRecordId(options.tenantId, source, traceId, spanId, name),
		seq: nextSeq(options.now),
		occurredAt,
		endedAt,
		durationMs,
		source,
		agent,
		agentVersion: clip(first(a, "coding_agent.client.version", "gen_ai.agent.version", "service.version"), 64),
		agentId: clip(first(a, "coding_agent.agent.id", "gen_ai.agent.id"), 128),
		model: clip(first(a, "gen_ai.request.model", "gen_ai.response.model"), 128),
		provider: clip(first(a, "gen_ai.provider.name", "gen_ai.system"), 64),
		actionType,
		actionTool: tool,
		actionText: text,
		actionRetained: retained && !!text,
		target,
		cloudResourceKey: cloudResourceKey(target),
		hostName: clip(a["host.name"], 253),
		hostId: clip(first(a, "host.id", "shield360.collector.id"), 128),
		containerId: clip(a["container.id"], 128),
		osType: clip(first(a, "os.type"), 32),
		osArch: clip(first(a, "host.arch"), 32),
		shell: clip(a["coding_agent.exec.shell"], 32),
		runtime: clip(first(a, "container.runtime", "process.runtime.name"), 64),
		execEnvironment: clip(a["coding_agent.exec.environment"], 32),
		ciProvider: clip(a["coding_agent.exec.ci.provider"], 64),
		person,
		osUser,
		serviceAccount: clip(first(a, "k8s.serviceaccount.name", "coding_agent.identity.service_account"), 256),
		cloudIdentity: privilege.cloudIdentity || cloudIdentityOf(a),
		privilegeLevel: privilege.level,
		privilegeReasons: privilege.reasons,
		assumedRole: privilege.assumedRole,
		permissionMode,
		result,
		exitCode,
		errorType,
		policyDecision: policy.decision,
		policySource: policy.source,
		policyName: policy.name,
		approvalDecision: clip(a["coding_agent.approval.decision"], 32),
		approvalBy: clip(a["coding_agent.approval.by"], 256),
		approvalAt: approvalTime(a["coding_agent.approval.at"]),
		approvalSource: clip(a["coding_agent.approval.source"], 32),
		overrideMarker: a["coding_agent.approval.source"] === "guard_override",
		delegation,
		initiatingHuman: principals.initiatingHuman,
		actingPrincipal: principals.actingPrincipal,
		sessionId,
		traceId,
		spanId,
		parentSpanId: idHex(span.parentSpanId),
		parentSessionId,
		runId: clip(first(a, "gen_ai.conversation.id", "coding_agent.run.id"), 128),
		toolCallId: clip(first(a, "gen_ai.tool.call.id", "coding_agent.tool.use_id"), 128),
		inputTokens: number(a["gen_ai.usage.input_tokens"]),
		outputTokens: number(a["gen_ai.usage.output_tokens"]),
		costUsd: isSession ? number(a["coding_agent.session.cost_usd"]) || number(a["gen_ai.usage.cost"]) : number(a["gen_ai.usage.cost"]),
		toolCostUsd: number(first(a, "shield360.tool.cost_usd", "gen_ai.tool.cost")),
		sessionOutcome: clip(a["coding_agent.session.outcome"], 32),
		recordHash: "",
	};
	record.recordHash = recordHash(record);
	return record;
}

// SHIELD: NVIDIA OpenShell — one sandbox decision as a provenance record.
//
// The sandbox is the session (its id), the agent is the binary it started
// (openshell.agent) and the action's tool is the binary that acted. The
// policy decided: allow is "allow", deny is "block", from the rule that
// matched. The target is the destination host and port; the path, which
// only travels at content capture "full", and the action text only with
// "Actions (tokenized)" on.
const OPENSHELL_ACTION: Record<string, ActionType> = {
	network: "network",
	http: "network",
	ssh: "network",
	api: "network",
	auth: "network",
	process: "process",
	config: "policy",
	file: "file_read",
	finding: "other",
};

function recordFromOpenShellSpan(name: string, a: Record<string, string>, span: Obj, options: AssembleOptions): ProvenanceRecord | null {
	const A = OPENSHELL_ATTRS;
	const cls = name.slice("openshell.".length);
	const decision = (a[A.decision] || "").toLowerCase();
	const isPolicy = cls === "config";
	// Nothing decided and nothing loaded: not evidence of anything.
	if (!decision && !isPolicy && cls !== "process" && cls !== "finding") return null;
	const retained = options.settings.storeActions;
	const host = clip(a[A.destHost], 253);
	const port = clip(a[A.destPort], 5);
	const hostPort = host ? (port ? `${host}:${port}` : host) : "";
	const method = clip(a[A.httpMethod], 16);
	const path = clip(a[A.httpPath], 512);
	const executable = clip(a[A.executable], 256);
	const target = emptyTarget();
	if (host) {
		target.kind = cls === "http" ? "url" : "host";
		target.host = host.toLowerCase();
		target.resource = clip(retained && path ? `${hostPort}${path}` : hostPort, 256);
	}
	let text = "";
	if (retained) {
		if (cls === "http") text = [method, `${hostPort}${path}`].filter(Boolean).join(" ");
		else if (hostPort) text = hostPort;
		else if (isPolicy) text = a[A.policyHash] ? `policy ${clip(a[A.policyHash], 64)}` : "";
		else text = executable;
	}
	const result: ProvenanceResult = decision === "deny" ? "denied" : decision === "allow" || isPolicy || cls === "process" ? "success" : "unknown";
	const policyDecision: PolicyDecision = decision === "deny" ? "block" : decision === "allow" ? "allow" : "none";
	const sandboxId = clip(a[A.sandboxId], 128);
	const occurredAt = millisTime(span.startTimeUnixNano) || new Date(options.now ?? Date.now()).toISOString().slice(0, 23).replace("T", " ");
	const traceId = idHex(span.traceId);
	const spanId = idHex(span.spanId);
	const agent = clip(a[A.agent] || "openshell", 128);
	const osUser = clip(a["user.name"], 128);
	const record: ProvenanceRecord = {
		tenantId: options.tenantId,
		recordId: provenanceRecordId(options.tenantId, "openshell", traceId, spanId, name),
		seq: nextSeq(options.now),
		occurredAt,
		endedAt: occurredAt,
		durationMs: 0,
		source: "openshell",
		agent,
		agentVersion: clip(a[A.version], 64),
		agentId: sandboxId,
		model: "",
		provider: "",
		actionType: OPENSHELL_ACTION[cls] ?? "other",
		actionTool: executable,
		actionText: text,
		actionRetained: retained && !!text,
		target,
		cloudResourceKey: "",
		hostName: clip(a["host.name"], 253),
		hostId: clip(first(a, "host.id", "shield360.collector.id"), 128),
		containerId: sandboxId,
		osType: clip(a["os.type"], 32),
		osArch: clip(a["host.arch"], 32),
		shell: "",
		runtime: "openshell",
		execEnvironment: "container",
		ciProvider: "",
		person: "",
		osUser,
		serviceAccount: "",
		cloudIdentity: "",
		privilegeLevel: "standard",
		privilegeReasons: [],
		assumedRole: "",
		permissionMode: "",
		result,
		exitCode: null,
		errorType: decision === "deny" ? clip(a[A.reason] || "policy_denied", 64) : "",
		policyDecision,
		policySource: "openshell",
		policyName: clip(a[A.policyRule] || (isPolicy ? a[A.policyHash] : ""), 128),
		approvalDecision: "",
		approvalBy: "",
		approvalAt: null,
		approvalSource: "",
		overrideMarker: false,
		delegation: [
			...(osUser ? [{ type: "human", id: osUser }] : []),
			{ type: "agent", id: agent, ...(sandboxId ? { session: sandboxId } : {}) },
			...(executable ? [{ type: "tool", id: executable }] : []),
		],
		initiatingHuman: osUser,
		actingPrincipal: agent,
		sessionId: sandboxId,
		traceId,
		spanId,
		parentSpanId: idHex(span.parentSpanId),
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
	record.recordHash = recordHash(record);
	return record;
}

function gitOutcome(name: string, a: Record<string, string>, t: Target): Target {
	const out = { ...t, kind: "git" };
	const repo = a["vcs.repository.url.full"] || "";
	if (repo && !out.gitRemote) out.gitRemote = repoOf(repo);
	if (name === "coding_agent.git.pull_request") {
		const url = a["coding_agent.git.pull_request.url"] || "";
		const m = /^https?:\/\/([^/?#]+)(\/[^?#\s]*)/i.exec(url);
		if (m) {
			out.host = m[1].toLowerCase();
			out.resource = `${m[1].toLowerCase()}${m[2]}`.slice(0, 256);
		} else if (a["coding_agent.git.pull_request.number"]) {
			out.resource = `pull/${clip(a["coding_agent.git.pull_request.number"], 16)}`;
		}
	} else {
		const sha = a["coding_agent.git.commit.sha"] || "";
		if (/^[0-9a-f]{7,64}$/i.test(sha)) out.resource = `commit/${sha.toLowerCase()}`;
	}
	return out;
}

/** Unix nanoseconds as a DateTime64(3) literal; "" when absent. */
function millisTime(value: unknown): string {
	const n = nanos(value);
	if (n === null || n <= BigInt(0)) return "";
	return nanosToDateTime64(value).slice(0, 23);
}

function approvalTime(value: string | undefined): string | null {
	if (!value) return null;
	const d = new Date(value);
	return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 23).replace("T", " ");
}

/** Every provenance record in a decoded (and retained) OTLP traces request. */
export function recordsFromTraces(request: Obj, options: AssembleOptions): ProvenanceRecord[] {
	const out: ProvenanceRecord[] = [];
	for (const resourceEntry of list(request.resourceSpans)) {
		const resource = (resourceEntry?.resource as Obj | undefined)?.attributes;
		for (const scope of list(resourceEntry?.scopeSpans)) {
			for (const span of list(scope?.spans)) {
				const record = recordFromSpan(resource, span, options);
				if (record) out.push(record);
				if (out.length >= 5000) return out;
			}
		}
	}
	return out;
}
