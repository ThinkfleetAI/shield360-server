import getMessage from "@/constants/messages";
import { consoleLog } from "@/utils/log";
import { authorizeGatewayCall, toolTarget, type CallContext } from "@/lib/platform/agent-authorization/enforce";
import { annotatedResult, argsRefusal, checkForInjection, gatewayInjectionPolicy, resultText, stringsOf, withheldResult } from "@/lib/security/injection/gateway";
import { INJECTION_MAX_SCAN_CHARS, type InjectionSource } from "@/lib/security/injection/detector";
import { checkGatewaySequence, recordGatewayResult } from "@/lib/platform/sequence-policies/gateway";
import type { AuthenticatedAgent } from "../identity";
import type { CatalogTool } from "../catalog";
import { lookupApproval, pendingResult, rejectedResult, type GateBinding } from "../approvals/requests";
import { notifyApproval } from "../approvals/notify";
import { recordToolCall } from "../audit";
import { checkArguments, type SchemaCheck } from "./schema";
import { protectSettings, type ProtectMode } from "./mode";
import { nameWords } from "@/lib/platform/agent-authorization/actions";
import { coveringPolicyStamp, evaluatePolicies, isCountLimit, livePolicies, type ActionPolicy } from "./policies";
import { ApprovalUnavailable, LimitExceeded, argsDigest, finishAction, limitReason, recordRefused, reserveAndOpen, type ActionBase } from "./ledger";
// SHIELD: gateway data protection — the organisation's sensitive-data policy on arguments and results.
import { guardCheckPolicy } from "@/lib/security/guard/check-policy";
import type { GuardCheckPolicy } from "@/lib/security/guard/check";
import { protectResult, scanSensitive } from "./sensitive";

// SHIELD: Shield Protect — the one boundary every gateway tool call crosses
// before anything downstream hears of it.
//
//   authenticate   done by the route: the agent and its environment come from
//                  its token, never from the call
//   resolve        the tool, by its gateway name or its Copilot name, from the
//                  agent's own catalog — a direct name and call_tool are the
//                  same call from here on
//   validate       the arguments against the tool's input schema, canonicalised
//   authorize      the grant and action scope, the kill switch, the run
//                  context and the person acted for (agent-authorization);
//                  prompt injection in the arguments; action policies on the
//                  arguments; sequence policies on the session
//   reserve        the approval, if one is needed and has been given, is used
//                  up; cumulative limits are reserved; the action is written
//                  as executing — one transaction under the agent's lock
//   execute        the downstream call, carrying the action id as an
//                  idempotency key where the downstream can read one
//   record         the outcome: succeeded, failed, or unknown when the gateway
//                  cannot tell; never re-run because recording failed
//
// The mode (protect/mode.ts) decides what the Protect checks do with a
// finding: observe records it, warn records it and tells the agent,
// enforced refuses. Grants, the kill switch, approval rules, prompt
// injection and sequence policies in block mode refuse in every mode.

export type RunResult = { content: unknown[]; isError: boolean; redactions?: number };
export type Execute = (args: Record<string, unknown>, actionId: string | null) => Promise<RunResult>;

export type BoundaryInput = {
	agent: AuthenticatedAgent;
	tool: CatalogTool;
	/** As the agent sent them. */
	args: unknown;
	sessionId: string;
	context: CallContext;
	execute: Execute;
	/** The injection source of the result, by tool kind. */
	resultSource: InjectionSource;
	/** The resource the tool belongs to, for the audit log. */
	resourceId: string;
	resourceKind: string;
	now?: Date;
};

export type BoundaryAnswer = { content: unknown[]; isError: boolean; structuredContent?: Record<string, unknown> };

const text = (value: string, isError = true): BoundaryAnswer => ({ content: [{ type: "text", text: value }], isError });
const bytesOf = (value: unknown) => {
	try {
		return Buffer.byteLength(JSON.stringify(value ?? null));
	} catch {
		return 0;
	}
};

/** What the mode does with a Protect finding. */
const refuses = (mode: ProtectMode) => mode === "enforced";

export async function runProtectedCall(input: BoundaryInput): Promise<BoundaryAnswer> {
	const m = getMessage();
	const { agent, tool, sessionId, context } = input;
	const now = input.now ?? new Date();
	const started = now.getTime();
	const toolName = tool.name;
	const target = toolTarget(tool);
	const audit = { tenantId: agent.tenantId, agentId: agent.id, agentName: agent.name, sessionId, method: "call_tool" as const, tool: toolName, resourceId: input.resourceId, resourceKind: input.resourceKind };
	const elapsed = () => Date.now() - started;

	// The mode. Unreadable with nothing cached means enforced: the open mode is never guessed.
	const settings = await protectSettings(agent.tenantId, started);
	const mode = settings.mode;
	/** Findings the mode let through; told to the agent in warn, kept in the ledger in both. */
	const observed: string[] = [];

	// ---- validate --------------------------------------------------------
	const schema: SchemaCheck = checkArguments(tool.inputSchema, input.args);
	let canonical: Record<string, unknown>;
	if (schema.ok) {
		canonical = schema.canonical;
	} else if (schema.code === "not_object" || schema.code === "unsafe_key") {
		// Malformed input is refused in every mode: there is nothing to run.
		void recordToolCall({ ...audit, args: undefined, outcome: "denied", error: `arguments: ${schema.code}`, durationMs: elapsed() });
		return text(m.PROTECT_ARGS_MALFORMED(schema.errors[0] ?? schema.code));
	} else {
		canonical = (input.args ?? {}) as Record<string, unknown>;
	}
	// The keyed digest needs the server key; a server without one cannot keep evidence, which enforced mode refuses to run without.
	let digest = "";
	try {
		digest = argsDigest(agent.tenantId, agent.id, toolName, canonical);
	} catch (error) {
		consoleLog(`Shield Protect: no server key for the argument digest: ${String(error instanceof Error ? error.message : error).slice(0, 120)}`);
	}
	const base: ActionBase = {
		tenantId: agent.tenantId,
		agentId: agent.id,
		agentName: agent.name,
		sessionId,
		appName: input.context.app ?? "",
		tool: toolName,
		resourceKind: input.resourceKind,
		resourceId: input.resourceId,
		action: target.action,
		argsDigest: digest,
		argsBytes: schema.ok ? schema.bytes : bytesOf(canonical),
		mode,
		policyVersion: "",
		decisionId: null,
		policyId: null,
	};
	const refuse = async (reasons: string[], message: string, extra: { approvalId?: string | null; status?: "denied" | "awaiting_approval"; answer?: BoundaryAnswer } = {}) => {
		await recordRefused(base, extra.status ?? "denied", reasons, { approvalId: extra.approvalId }, new Date());
		void recordToolCall({ ...audit, args: canonical, outcome: "denied", error: reasons.join(",").slice(0, 500), argsBytes: base.argsBytes, durationMs: elapsed() });
		return extra.answer ?? text(message);
	};

	if (!digest && refuses(mode)) return refuse(["evidence:no_server_key"], m.PROTECT_EVIDENCE_UNAVAILABLE);
	if (!schema.ok) {
		const reason = schema.code === "too_large" ? "schema:too_large" : "schema:invalid";
		if (refuses(mode)) return refuse([reason], m.PROTECT_ARGS_INVALID(schema.errors.slice(0, 5).join("; ")));
		observed.push(reason);
	}
	if (schema.unsupported.length) {
		// A schema the gateway cannot check is not enforced. In enforced mode that is a readiness failure, not a pass.
		if (refuses(mode)) return refuse(["schema:unsupported"], m.PROTECT_SCHEMA_UNSUPPORTED(schema.unsupported.join(", ")));
		observed.push(`schema:unsupported:${schema.unsupported.join("+")}`);
	}
	// Every string in the arguments is scanned for injection; a tail past the scan bound is never let through unread.
	const scanText = stringsOf(canonical).join("\n");
	if (scanText.length > INJECTION_MAX_SCAN_CHARS) {
		if (refuses(mode)) return refuse(["scan:oversized"], m.PROTECT_ARGS_OVERSIZED(INJECTION_MAX_SCAN_CHARS));
		observed.push("scan:oversized");
	}

	// ---- authorize -------------------------------------------------------
	const authz = await authorizeGatewayCall(agent, tool, context, now);
	base.policyVersion = authz.policyVersion;
	base.decisionId = authz.decisionId;
	if (authz.outcome !== "allow") {
		return refuse([`authz:${authz.reason}`], authz.message, { status: authz.outcome === "needs_approval" ? "awaiting_approval" : "denied" });
	}
	if (refuses(mode) && !authz.decisionId) {
		// Mandatory evidence: the decision itself must be on record before the call.
		return refuse(["evidence:decision_unrecorded"], m.PROTECT_EVIDENCE_UNAVAILABLE);
	}

	const injectionPolicy = await gatewayInjectionPolicy(agent.tenantId);
	const injectionContext = { tenantId: agent.tenantId, agentId: agent.id, agentName: agent.name, tool: toolName, resourceId: input.resourceId };
	const argsCheck = await checkForInjection(injectionPolicy, scanText.slice(0, INJECTION_MAX_SCAN_CHARS), "tool_args", injectionContext);
	if (argsCheck.action === "block") return refuse(["injection:tool_args"], argsRefusal(argsCheck.result));

	// SHIELD: gateway data protection — data the policy blocks, leaving through a tool's arguments.
	let sensitivePolicy: GuardCheckPolicy | null = null;
	if (settings.sensitiveData === "on") {
		try {
			sensitivePolicy = await guardCheckPolicy(agent.tenantId);
		} catch (error) {
			consoleLog(`Shield Protect: the sensitive-data policy could not be read: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
			if (refuses(mode)) return refuse(["sensitive:unavailable"], m.PROTECT_SENSITIVE_UNAVAILABLE);
			observed.push("sensitive:unavailable");
		}
		if (sensitivePolicy) {
			const outgoing = scanSensitive(scanText, sensitivePolicy);
			if (outgoing.blocked.length) {
				const reason = `sensitive:args:${outgoing.blocked.join("+")}`.slice(0, 120);
				if (refuses(mode)) return refuse([reason], m.PROTECT_SENSITIVE_ARGS_BLOCKED(outgoing.blocked.join(", ")));
				observed.push(reason);
			}
		}
	}

	// Action policies on the canonical arguments.
	let policies: ActionPolicy[];
	try {
		policies = await livePolicies(agent.tenantId);
	} catch (error) {
		consoleLog(`Shield Protect: action policies could not be read: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
		if (refuses(mode)) return refuse(["policy:unavailable"], m.PROTECT_POLICY_UNAVAILABLE);
		observed.push("policy:unavailable");
		policies = [];
	}
	// The call's facts for "$" conditions: the classified action and the words of the tool's own name.
	const verdict = evaluatePolicies(policies, agent.id, toolName, canonical, { action: target.action, words: nameWords(target.tool) });
	/** The policy whose limits the call reserves: the allowing one, or the require-approval one once approved. */
	let allowing: ActionPolicy | null = null;
	let policyAsk: GateBinding["policyAsk"] = null;
	if (verdict.kind === "invalid") {
		if (refuses(mode)) return refuse([`policy:invalid:${verdict.policy.id}`], m.PROTECT_POLICY_INVALID(verdict.policy.name));
		observed.push(`policy:invalid:${verdict.policy.id}`);
	} else if (verdict.kind === "deny") {
		base.policyId = verdict.policy.id;
		if (refuses(mode)) return refuse([`policy:deny:${verdict.policy.id}`], m.PROTECT_POLICY_DENIED(verdict.policy.name));
		observed.push(`policy:deny:${verdict.policy.id}`);
	} else if (verdict.kind === "require_approval") {
		base.policyId = verdict.policy.id;
		allowing = verdict.policy;
		if (refuses(mode)) policyAsk = { policyId: verdict.policy.id, channelIds: verdict.policy.approvalChannelIds, expiresMinutes: verdict.policy.approvalExpiresMinutes };
		else observed.push(`policy:require_approval:${verdict.policy.id}`);
	} else if (verdict.kind === "allow") {
		base.policyId = verdict.policy.id;
		allowing = verdict.policy;
	}

	// Sequence policies: this call, last in the session's window. Checked before any approval is used up.
	const sequenceCall = {
		tenantId: agent.tenantId,
		agentId: agent.id,
		agentName: agent.name,
		sessionId,
		tool: toolName,
		server: tool.source.kind === "mcp" || tool.source.kind === "api" ? toolName.split(".")[0] : "",
		args: canonical,
		injection: argsCheck.action !== "pass",
	};
	const sequence = await checkGatewaySequence(sequenceCall, now);
	if (sequence.action === "block") return refuse([`sequence:${sequence.violations.map((v) => v.policy.id).join("+")}`.slice(0, 120)], sequence.reason ?? m.GATEWAY_SEQUENCE_BLOCKED_FALLBACK);

	// ---- reserve ---------------------------------------------------------
	// An approval is bound to the agent's policy version and to the rule and action policies governing the call: changing any makes it stale.
	const binding: GateBinding = { policyVersion: authz.policyVersion, policyStamp: coveringPolicyStamp(policies, agent.id, toolName), policyAsk };
	let gate;
	try {
		gate = await lookupApproval(agent, toolName, canonical, binding, now);
	} catch {
		return refuse(["approval:unavailable"], m.GATEWAY_APPROVAL_UNAVAILABLE);
	}
	if (gate.action !== "run") {
		if (gate.action === "pending" && gate.created) void notifyApproval(agent.tenantId, gate.rule.channelIds, gate.approval).catch(() => undefined);
		const reason = gate.action === "pending" ? `approval:pending:${gate.approval.id}` : `approval:rejected:${gate.approval.id}`;
		return refuse([reason], "", { status: gate.action === "pending" ? "awaiting_approval" : "denied", approvalId: gate.approval.id, answer: gate.action === "pending" ? pendingResult(gate.approval) : rejectedResult(gate.approval) });
	}

	let actionId: string | null = null;
	try {
		const reserved = await reserveAndOpen({ base, observed, canonical, policy: allowing, approval: gate.approval, limitsObserveOnly: !refuses(mode) }, now);
		actionId = reserved.actionId;
		observed.push(...reserved.limitFindings);
	} catch (error) {
		if (error instanceof LimitExceeded) return refuse([limitReason(error.limit)], isCountLimit(error.limit) ? m.PROTECT_LIMIT_CALLS_EXCEEDED(error.limit.window, error.limit.max) : m.PROTECT_LIMIT_EXCEEDED(error.limit.window, error.limit.max));
		if (error instanceof ApprovalUnavailable) {
			// Used by another retry, lapsed, or gone stale: ask again, which files a fresh request when the first is spent.
			try {
				const again = await lookupApproval(agent, toolName, canonical, binding, new Date());
				if (again.action === "pending") {
					if (again.created) void notifyApproval(agent.tenantId, again.rule.channelIds, again.approval).catch(() => undefined);
					return refuse([`approval:${error.code}`, `approval:pending:${again.approval.id}`], "", { status: "awaiting_approval", approvalId: again.approval.id, answer: pendingResult(again.approval) });
				}
				if (again.action === "rejected") return refuse([`approval:rejected:${again.approval.id}`], "", { approvalId: again.approval.id, answer: rejectedResult(again.approval) });
			} catch {
				/* fall through to the generic refusal */
			}
			return refuse([`approval:${error.code}`], m.PROTECT_APPROVAL_STALE);
		}
		consoleLog(`Shield Protect: the action could not be reserved: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
		if (refuses(mode)) return refuse(["evidence:unavailable"], m.PROTECT_EVIDENCE_UNAVAILABLE);
		observed.push("evidence:unavailable");
	}

	// ---- execute ---------------------------------------------------------
	let result: RunResult;
	try {
		result = await input.execute(canonical, actionId);
	} catch (error) {
		const classified = classify(error);
		await finishAction(actionId, { status: classified === "timeout" ? "unknown" : "failed", error, durationMs: elapsed() }, new Date());
		const message = error instanceof Error ? error.message : String(error);
		const denied = (error as { name?: string })?.name === "DocumentAccessDenied";
		void recordToolCall({ ...audit, args: canonical, outcome: denied ? "denied" : "error", error: message, argsBytes: base.argsBytes, durationMs: elapsed() });
		if (classified === "timeout") return text(m.PROTECT_OUTCOME_UNKNOWN(actionId ?? ""));
		return text(denied ? message : m.GATEWAY_TOOL_FAILED(message.slice(0, 300)));
	}

	// ---- record ----------------------------------------------------------
	const resultCheck = await checkForInjection(injectionPolicy, resultText(result.content), input.resultSource, injectionContext);
	await recordGatewayResult(sequenceCall, sequence.eventId, resultText(result.content), result.isError, resultCheck.action !== "pass");
	// SHIELD: gateway data protection — the result is checked before the action is finished, so its findings are on the action.
	let returned = result.content;
	let redactions = result.redactions ?? 0;
	const resultFindings: string[] = [];
	let withhold: string[] | null = null;
	if (sensitivePolicy) {
		// Observe reports it only; warn masks it all; enforced masks and withholds a result holding blocked data.
		const incoming = protectResult(result.content, sensitivePolicy, mode !== "observe");
		redactions += incoming.masked;
		if (incoming.blocked.length) {
			resultFindings.push(`sensitive:result:${incoming.blocked.join("+")}`.slice(0, 120));
			if (refuses(mode)) withhold = incoming.blocked;
		}
		if (incoming.maskedKinds.length) resultFindings.push(`sensitive:result_mask:${incoming.maskedKinds.join("+")}`.slice(0, 120));
		returned = incoming.content;
	}
	await finishAction(actionId, { status: result.isError ? "failed" : "succeeded", durationMs: elapsed(), findings: resultFindings }, new Date());
	if (withhold) {
		void recordToolCall({ ...audit, args: canonical, outcome: "denied", error: resultFindings[0], argsBytes: base.argsBytes, resultBytes: bytesOf(result.content), durationMs: elapsed(), redactions });
		return text(m.PROTECT_SENSITIVE_RESULT_WITHHELD(withhold.join(", ")));
	}
	if (mode === "warn") observed.push(...resultFindings.filter((f) => f.startsWith("sensitive:result:")));
	if (resultCheck.action === "block") {
		void recordToolCall({ ...audit, args: canonical, outcome: "denied", error: "prompt injection: result withheld", argsBytes: base.argsBytes, resultBytes: bytesOf(result.content), durationMs: elapsed(), redactions: redactions || undefined });
		return withheldResult(resultCheck.result);
	}
	let content = resultCheck.action === "warn" ? annotatedResult(returned, resultCheck.result) : returned;
	if (mode === "warn" && observed.length) content = [{ type: "text", text: m.PROTECT_WARNING(observed.join(", ")) }, ...content];
	void recordToolCall({ ...audit, args: canonical, outcome: result.isError ? "error" : "ok", argsBytes: base.argsBytes, resultBytes: bytesOf(result.content), durationMs: elapsed(), redactions: redactions || undefined });
	return { content, isError: result.isError };
}

/** A timeout may have happened after the request went out: the outcome is unknown, never assumed failed. */
function classify(error: unknown): "timeout" | "failed" {
	const message = (error instanceof Error ? error.message : String(error ?? "")).toLowerCase();
	const name = error instanceof Error ? error.name : "";
	return name === "AbortError" || message.includes("timed out") || message.includes("timeout") || message.includes("did not answer in time") ? "timeout" : "failed";
}
