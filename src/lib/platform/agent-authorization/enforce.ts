import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import { actionOfTool, type ToolAnnotations } from "./actions";
import { decide } from "./decide";
import { DELEGATION_HEADER, delegatorFromClaims, verifyDelegation } from "./delegation-chain";
import { resolveDelegator } from "./delegation";
import { lockAgent } from "./lock";
import { recordDecision, writeDecision } from "./log";
import { agentSpend, loadAgentState } from "./state";
import type { AgentState, AuthzRequest, AuthzTarget, Decision, Delegator, EnforcementPoint, ToolTarget } from "./types";

// SHIELD: agent authorization — the enforcement points' side.
//
//   MCP gateway (/api/mcp)          every tool call: the tool and its action scope
//   data gateway (data.query)       every governed read: the table and data classes
//   AI proxy (/api/agent-authorization/check)
//                                   a model call (approved models, spend limits)
//                                   or an outbound destination
//
// Each loads the agent's state, resolves the person it acts for, asks the one
// decision function and writes the decision to the log before answering.
// A state that cannot be read fails the call (closed), never open.
//
// A model call is decided and recorded under the agent's lock (lock.ts), with
// its spend so far read inside the lock: the allowed row IS the spend counted
// against the limits, so two calls at once cannot both fit under a limit only
// one fits under, and an allowed call whose row cannot be written is denied
// (spend_unrecorded) rather than spent off the books.

export type CallContext = {
	/** The person the agent acts for: an email or a Shield360 user id. */
	onBehalfOf?: string | null;
	/** The deployment environment the call runs in. */
	environment?: string | null;
	/**
	 * The Shield360 user the caller proved it acts for (an OAuth-verified
	 * caller). Preferred over onBehalfOf, which is only asserted by whoever
	 * holds the agent's token. The MCP gateway sets it from an OAuth access
	 * token's signed-in user.
	 */
	verifiedUserId?: string | null;
	/** SHIELD: a delegation token from the agent that handed the work on (delegation-chain.ts). */
	delegation?: string | null;
	/**
	 * SHIELD: agents to apps — the Shield360 app the call came from
	 * (X-Shield360-App), as whoever holds the agent's token states it. A label
	 * for the live map and the call record; it grants nothing.
	 */
	app?: string | null;
};

export type AgentRef = { id: string; name: string; tenantId: string };

export type EnforcedDecision = Decision & { decisionId: string | null };

const HEADER_VALUE = /^[\x20-\x7e]{1,320}$/;
/** SHIELD: agents to apps — the header naming the app a gateway call came from. */
export const APP_HEADER = "x-shield360-app";
const APP_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;
/** An app name as it may be recorded, or null. */
export function appOf(value: unknown): string | null {
	const v = typeof value === "string" ? value.trim() : "";
	return APP_NAME.test(v) ? v : null;
}

/** The call context an enforcement point reads from request headers. Printable values only, bounded. */
export function callContextFromHeaders(headers: Headers | null | undefined): CallContext {
	const read = (name: string) => {
		const value = headers?.get?.(name)?.trim() ?? "";
		return HEADER_VALUE.test(value) ? value : null;
	};
	const delegation = headers?.get?.(DELEGATION_HEADER)?.trim() ?? "";
	return {
		onBehalfOf: read("x-shield360-on-behalf-of"),
		environment: read("x-shield360-environment")?.slice(0, 64) ?? null,
		// SHIELD: delegation through hand-offs — a compact JWS; anything else is presented as given and fails to verify.
		delegation: delegation ? delegation.slice(0, 8192) : null,
		app: appOf(headers?.get?.(APP_HEADER)),
	};
}

/**
 * The person the agent acts for: the verified user when the caller proved
 * one, else the person the header names, marked unverified.
 */
export async function delegatorOf(tenantId: string, context: CallContext, agentId?: string): Promise<Delegator | null> {
	// SHIELD: a delegation token decides the person, and one that does not verify refuses the call.
	if (context.delegation) {
		const checked = agentId ? await verifyDelegation(tenantId, context.delegation, agentId) : ({ ok: false, reason: "audience" } as const);
		if (!checked.ok) return { label: "", userId: null, actions: [], verified: false, invalid: checked.reason };
		return delegatorFromClaims(tenantId, checked.claims);
	}
	if (context.verifiedUserId) {
		const verified = await resolveDelegator(tenantId, context.verifiedUserId);
		if (verified) return { ...verified, verified: !!verified.userId };
	}
	const asserted = await resolveDelegator(tenantId, context.onBehalfOf);
	return asserted ? { ...asserted, verified: false } : null;
}

const revokedDecision = (): Decision => ({ outcome: "deny", reason: "agent_revoked", dimension: "status", message: getMessage().AGENT_AUTHZ_REASONS.agent_revoked, policyVersion: "none" });

/** Decides one request at one enforcement point and records it. */
export async function authorize(agent: AgentRef, point: EnforcementPoint, target: AuthzTarget, context: CallContext = {}, now = new Date()): Promise<EnforcedDecision> {
	const state = await loadAgentState(agent.tenantId, agent.id, now, { withOrgModels: target.kind === "model" });
	const delegator = await delegatorOf(agent.tenantId, context, agent.id);
	const request: AuthzRequest = { target, environment: (context.environment || "").trim(), delegator };
	if (state && target.kind === "model") return authorizeSpend(agent, point, state, request, now);
	const decision: Decision = state ? decide(state, request, now) : revokedDecision();
	const decisionId = await recordDecision(agent, point, request, decision, now);
	return { ...decision, decisionId };
}

/** A model call: the spend read, the decision and its record, atomically under the agent's lock. */
async function authorizeSpend(agent: AgentRef, point: EnforcementPoint, state: AgentState, request: AuthzRequest, now: Date): Promise<EnforcedDecision> {
	let decided: Decision | null = null;
	try {
		return await prisma.$transaction(async (tx) => {
			await lockAgent(tx, agent.id);
			// Read again under the lock: the spend, and a kill switch pulled since the state was loaded.
			const [spend, profile, identity] = await Promise.all([
				agentSpend(agent.tenantId, agent.id, now, tx),
				state.profile ? tx.agentAuthorizationProfile.findFirst({ where: { agentId: agent.id, databaseConfigId: agent.tenantId }, select: { killedAt: true } }) : Promise.resolve(null),
				tx.agentIdentity.findFirst({ where: { id: agent.id, databaseConfigId: agent.tenantId }, select: { revokedAt: true } }),
			]);
			if (!identity) {
				decided = revokedDecision();
			} else {
				const fresh: AgentState = {
					...state,
					spend,
					agent: { ...state.agent, revokedAt: identity.revokedAt ? identity.revokedAt.toISOString() : null },
					profile: state.profile ? { ...state.profile, killedAt: profile?.killedAt ? profile.killedAt.toISOString() : state.profile.killedAt } : null,
				};
				decided = decide(fresh, request, now);
			}
			const decisionId = await writeDecision(tx, agent, point, request, decided, now);
			return { ...decided, decisionId };
		});
	} catch (error) {
		consoleLog(`Agent authorization: a model decision could not be recorded: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
		// Fail closed: an allowed call that could not be counted is denied; a denial stays a denial.
		const m = getMessage();
		const denial: Decision =
			decided && (decided as Decision).outcome !== "allow"
				? decided
				: { outcome: "deny", reason: "spend_unrecorded", dimension: "spend", message: m.AGENT_AUTHZ_REASONS.spend_unrecorded, policyVersion: (decided as Decision | null)?.policyVersion ?? "none" };
		const decisionId = await recordDecision(agent, point, request, denial, now);
		return { ...denial, decisionId };
	}
}

/** What a gateway catalog tool is, for the decision (agent-gateway/catalog.ts CatalogTool). */
export type GatewayTool = {
	name: string;
	source:
		| { kind: "mcp"; resourceId: string; remoteName: string; annotations?: ToolAnnotations }
		| { kind: "api"; resourceId: string; http: { method?: string }; annotations?: ToolAnnotations }
		| { kind: "docs"; resourceId: string; action: string }
		| { kind: "contexts"; action: string }
		| { kind: "data"; action: string };
};

export function toolTarget(tool: GatewayTool): ToolTarget {
	const s = tool.source;
	const slug = tool.name.includes(".") ? tool.name.split(".")[0] : null;
	const own = tool.name.includes(".") ? tool.name.slice(tool.name.indexOf(".") + 1) : tool.name;
	if (s.kind === "mcp") return { kind: "tool", resourceKind: "tool_resource", resourceId: s.resourceId, slug, tool: s.remoteName, action: actionOfTool({ name: s.remoteName, annotations: s.annotations }) };
	if (s.kind === "api") return { kind: "tool", resourceKind: "tool_resource", resourceId: s.resourceId, slug, tool: own, action: actionOfTool({ name: own, http: s.http, annotations: s.annotations }) };
	if (s.kind === "docs") return { kind: "tool", resourceKind: "documents", resourceId: s.resourceId, slug, tool: own, action: "read" };
	if (s.kind === "contexts") return { kind: "tool", resourceKind: "contexts", resourceId: "*", slug, tool: own, action: "read" };
	return { kind: "tool", resourceKind: "data", resourceId: "data", slug, tool: own, action: "read" };
}

/** The MCP gateway's check before it runs a granted tool. */
export function authorizeGatewayCall(agent: AgentRef, tool: GatewayTool, context: CallContext = {}, now = new Date()) {
	return authorize(agent, "mcp_gateway", toolTarget(tool), context, now);
}

/** The data gateway's check before a governed read: the table and the classes of the fields it would return. */
export function authorizeDataRead(agent: AgentRef, table: string, dataClasses: string[], purpose: string, context: CallContext = {}, now = new Date()) {
	return authorize(agent, "data_gateway", { kind: "data", table, dataClasses: Array.from(new Set(dataClasses)), purpose }, context, now);
}
