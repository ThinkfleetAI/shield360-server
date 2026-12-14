import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { catalogOf } from "@/lib/platform/agent-gateway/resources";
import { actionOfTool } from "./actions";
import { decide } from "./decide";
import { countedCost } from "./spend";
import { resolveDelegator } from "./delegation";
import { resolveToolByName } from "./elevation";
import type { DecisionRow } from "./log";
import { loadAgentState } from "./state";
import { LIMITS, isToolAction, type AgentState, type AuthzTarget, type Decision, type Delegator, type ToolAction } from "./types";

// SHIELD: agent authorization — "what could this agent do?" and "why was
// this denied?". Both run the same decision function the enforcement points
// run, on the agent's state as it is now; neither writes to the decision log.

export type MatrixTool = { name: string; action: ToolAction; allowed: boolean; via: "grant" | "elevation" | null };

export type MatrixService = {
	grantId: string;
	resourceKind: string;
	resourceId: string;
	name: string;
	allTools: boolean;
	actions: ToolAction[];
	purpose: string;
	expiresAt: string | null;
	expired: boolean;
	elevationId: string | null;
	tools: MatrixTool[];
};

export type EffectiveMatrix = {
	enrolled: boolean;
	killed: boolean;
	revoked: boolean;
	/** The person simulated as, when one was given: the actions they may have an agent take. */
	delegator: { known: boolean; actions: ToolAction[] } | null;
	tools: MatrixService[];
	data: AgentState["dataAuthorizations"];
	models: string[];
	orgModels: AgentState["orgModels"];
	destinations: string[];
	spend: { dailyUsd: number | null; monthlyUsd: number | null; todayUsd: number; monthUsd: number };
	environments: string[];
	elevations: AgentState["elevations"];
	pending: AgentState["pending"];
	policyVersion: string;
};

/** Every tool, data scope, model, destination and limit the agent holds, decided as it stands now. */
export async function effectiveMatrix(state: AgentState, delegator: Delegator | null, policy: string, now = new Date()): Promise<EffectiveMatrix> {
	const tenantId = state.agent.tenantId;
	const resourceIds = state.grants.filter((g) => g.resourceKind === "tool_resource").map((g) => g.resourceId);
	const resources = resourceIds.length
		? await prisma.toolResource.findMany({ where: { databaseConfigId: tenantId, id: { in: resourceIds } }, select: { id: true, name: true, slug: true, toolCatalog: true } })
		: [];
	const byId = new Map(resources.map((r) => [r.id, r]));
	const live = (iso: string | null) => !iso || new Date(iso).getTime() > now.getTime();
	// The matrix shows what the agent may do where it may run at all: in its first allowed run context.
	const runAs = state.profile?.environments[0] ?? "";

	const tools: MatrixService[] = state.grants.map((g) => {
		const resource = byId.get(g.resourceId);
		const catalog = resource ? catalogOf(resource) : [];
		const names = g.allTools ? catalog.map((t) => t.name) : g.tools;
		return {
			grantId: g.id,
			resourceKind: g.resourceKind,
			resourceId: g.resourceId,
			name: resource?.name ?? (g.resourceKind === "contexts" ? getMessage().AGENT_AUTHZ_CONTEXTS : g.resourceId),
			allTools: g.allTools,
			actions: g.actions,
			purpose: g.purpose,
			expiresAt: g.expiresAt,
			expired: !live(g.expiresAt),
			elevationId: g.elevationId,
			tools: names.map((name) => {
				const entry = catalog.find((t) => t.name === name);
				const action = g.resourceKind === "tool_resource" ? actionOfTool({ name, http: entry?.http }) : "read";
				const d = decide(state, { target: { kind: "tool", resourceKind: g.resourceKind as "tool_resource", resourceId: g.resourceId, slug: resource?.slug, tool: name, action }, environment: runAs, delegator }, now);
				return { name, action, allowed: d.outcome === "allow", via: d.outcome !== "allow" ? null : d.elevationId ? "elevation" : "grant" };
			}),
		};
	});

	return {
		enrolled: !!state.profile,
		killed: !!state.profile?.killedAt,
		revoked: !!state.agent.revokedAt,
		delegator: delegator ? { known: !!delegator.userId, actions: delegator.actions } : null,
		tools,
		data: state.dataAuthorizations,
		models: state.profile?.models ?? [],
		orgModels: state.orgModels,
		destinations: state.profile?.destinations ?? [],
		spend: { dailyUsd: state.profile?.dailySpendUsd ?? null, monthlyUsd: state.profile?.monthlySpendUsd ?? null, todayUsd: state.spend.todayUsd, monthUsd: state.spend.monthUsd },
		environments: state.profile?.environments ?? [],
		elevations: state.elevations,
		pending: state.pending,
		policyVersion: policy,
	};
}

// ---------------------------------------------------------------- simulate one request

export type SimulateInput = {
	kind: AuthzTarget["kind"];
	/** tool: "<slug>.<tool>"; data: a table; model: a model name; destination: a host. */
	target: string;
	action?: ToolAction;
	dataClasses?: string[];
	estimatedCostUsd?: number;
	onBehalfOf?: string;
	environment?: string;
};

export class SimulateError extends Error {
	constructor(message: string, readonly status: 400 | 404 = 400) {
		super(message);
	}
}

export function parseSimulateInput(body: unknown): SimulateInput {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new SimulateError(m.MALFORMED_INPUTS);
	const raw = body as Record<string, unknown>;
	const kind = ["tool", "data", "model", "destination"].includes(String(raw.kind)) ? (raw.kind as SimulateInput["kind"]) : null;
	if (!kind) throw new SimulateError(m.AGENT_AUTHZ_SIMULATE_KIND);
	const target = typeof raw.target === "string" ? raw.target.trim().slice(0, LIMITS.entry) : "";
	if (!target) throw new SimulateError(m.AGENT_AUTHZ_ELEVATION_TARGET);
	if (raw.action !== undefined && raw.action !== "" && !isToolAction(raw.action)) throw new SimulateError(m.AGENT_AUTHZ_INVALID_ACTION);
	const dataClasses = Array.isArray(raw.dataClasses) ? raw.dataClasses.filter((c): c is string => typeof c === "string").map((c) => c.trim().slice(0, 40)).slice(0, 20) : [];
	const cost = raw.estimatedCostUsd === undefined || raw.estimatedCostUsd === "" ? 0 : Number(raw.estimatedCostUsd);
	if (!Number.isFinite(cost) || cost < 0 || cost > LIMITS.maxSpendUsd) throw new SimulateError(m.AGENT_AUTHZ_INVALID_SPEND);
	const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
	return {
		kind,
		target,
		action: isToolAction(raw.action) ? raw.action : undefined,
		dataClasses,
		estimatedCostUsd: cost,
		onBehalfOf: text(raw.onBehalfOf, 320),
		environment: text(raw.environment, 64),
	};
}

async function targetOf(tenantId: string, input: SimulateInput): Promise<AuthzTarget> {
	if (input.kind === "tool") {
		const tool = await resolveToolByName(tenantId, input.target);
		if (!tool) throw new SimulateError(getMessage().AGENT_AUTHZ_TOOL_NOT_FOUND, 404);
		return { kind: "tool", resourceKind: "tool_resource", resourceId: tool.resourceId, slug: input.target.split(".")[0], tool: tool.tool, action: input.action ?? tool.action };
	}
	if (input.kind === "data") return { kind: "data", table: input.target, dataClasses: input.dataClasses ?? [] };
	// As the check API counts it: a missing or zero estimate is an unknown cost, never free.
	if (input.kind === "model") return { kind: "model", model: input.target, estimatedCostUsd: countedCost(null, input.estimatedCostUsd ?? null) };
	return { kind: "destination", host: input.target.toLowerCase(), action: input.action ?? "read" };
}

export async function simulate(tenantId: string, agentId: string, input: SimulateInput, now = new Date()): Promise<Decision & { fix: string }> {
	const m = getMessage();
	const state = await loadAgentState(tenantId, agentId, now, { withSpend: true, withOrgModels: true });
	if (!state) throw new SimulateError(m.AGENT_AUTHZ_AGENT_NOT_FOUND, 404);
	const [target, delegator] = await Promise.all([targetOf(tenantId, input), resolveDelegator(tenantId, input.onBehalfOf)]);
	const decision = decide(state, { target, environment: input.environment ?? "", delegator }, now);
	return { ...decision, fix: decision.outcome === "allow" ? "" : m.AGENT_AUTHZ_FIX[decision.reason] ?? "" };
}

/** "Why was this denied?": the decision as logged, what it means, and how the same request is decided now. */
export async function explainDecision(tenantId: string, row: DecisionRow, now = new Date()) {
	const m = getMessage();
	let now_: (Decision & { fix: string }) | null = null;
	const kind = row.dimension === "tool" || row.dimension === "data" || row.dimension === "model" || row.dimension === "destination" ? row.dimension : null;
	if (kind && row.target) {
		try {
			now_ = await simulate(tenantId, row.agentId, { kind, target: row.target, action: isToolAction(row.action) ? row.action : undefined, environment: row.environment }, now);
		} catch {
			now_ = null;
		}
	}
	return {
		decision: row,
		meaning: m.AGENT_AUTHZ_REASONS[row.reason as keyof typeof m.AGENT_AUTHZ_REASONS] ?? row.reason,
		fix: row.outcome === "allow" ? "" : (m.AGENT_AUTHZ_FIX[row.reason as keyof typeof m.AGENT_AUTHZ_FIX] ?? ""),
		now: now_,
	};
}

