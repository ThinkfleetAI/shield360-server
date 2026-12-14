import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import { targetName } from "./decide";
import { delegatorRef } from "./delegation";
import { LIMITS, type AuthzRequest, type Decision, type EnforcementPoint, type Outcome } from "./types";

// SHIELD: agent authorization — the decision log. One row per decision an
// enforcement point made: the agent, the person it acted for, what was asked
// for, allow / deny / needs approval, the reason code and the policy version.
// Names and codes only: never arguments, prompts or results, and a person
// Shield360 does not know only by a one-way reference. A failure to write a
// denial is logged and never changes it; an allowed model call's row is the
// spend counted against its limits, so that one is written inside the
// agent's lock and a failure to write it denies the call (enforce.ts).

export type DecisionRow = {
	id: string;
	agentId: string;
	agentName: string;
	point: string;
	dimension: string;
	target: string;
	action: string;
	outcome: Outcome;
	reason: string;
	policyVersion: string;
	onBehalfOfUserId: string | null;
	onBehalfOfRef: string | null;
	environment: string;
	costUsd: number;
	elevationId: string | null;
	/** SHIELD: delegation through hand-offs — the agents before this one, first to last. */
	delegationChain: string[];
	createdAt: string;
};

type DecisionWriter = { agentAuthorizationDecision: Pick<typeof prisma.agentAuthorizationDecision, "create"> };
type AgentRef = { id: string; name: string; tenantId: string };

/** Writes one decision row and returns its id; throws when it cannot. */
export async function writeDecision(db: DecisionWriter, agent: AgentRef, point: EnforcementPoint, request: AuthzRequest, decision: Decision, now = new Date()): Promise<string> {
	const t = request.target;
	const row = await db.agentAuthorizationDecision.create({
		data: {
			databaseConfigId: agent.tenantId,
			agentId: agent.id,
			agentName: agent.name.slice(0, 100),
			point,
			dimension: decision.dimension,
			target: targetName(request).slice(0, 300),
			action: (t.kind === "tool" || t.kind === "destination" || t.kind === "extension" ? t.action : "").slice(0, 64),
			outcome: decision.outcome,
			reason: decision.reason,
			policyVersion: decision.policyVersion,
			onBehalfOfUserId: request.delegator?.userId ?? null,
			onBehalfOfRef: request.delegator && !request.delegator.userId ? delegatorRef(request.delegator.label) : null,
			environment: (request.environment || "").slice(0, 64),
			costUsd: t.kind === "model" && decision.outcome === "allow" ? Math.max(0, t.estimatedCostUsd ?? 0) : 0,
			elevationId: decision.elevationId ?? decision.pendingElevationId ?? null,
			// SHIELD: delegation through hand-offs.
			delegationChain: (request.delegator?.chain ?? []).slice(0, 5).map((n) => n.slice(0, 100)),
			createdAt: now,
		},
		select: { id: true },
	});
	// SHIELD: automatic stop — spend bursts and refusal bursts pull the kill switch. Never awaited, never throws.
	if (point !== "simulate" && (decision.outcome === "deny" || (decision.outcome === "allow" && decision.dimension === "model"))) {
		const costUsd = t.kind === "model" && decision.outcome === "allow" ? Math.max(0, t.estimatedCostUsd ?? 0) : 0;
		void import("./auto-stop")
			.then((mod) => mod.checkAutoStop(agent, { dimension: decision.dimension, outcome: decision.outcome, costUsd }, now))
			.catch(() => undefined);
	}
	// SHIELD: AI Defense — the agent's rogue score is checked shortly after (coalesced). Never awaited, never throws.
	if (point !== "simulate") void import("@/lib/platform/rogue/trigger").then((mod) => mod.noteAgentActivity(agent.tenantId, agent.id)).catch(() => undefined);
	// SHIELD: agent Blueprints — a target outside the approved design raises a drift alert. Never awaited, never throws.
	if (BLUEPRINT_DRIFT_DIMENSIONS.has(decision.dimension)) {
		const target = targetName(request);
		void import("@/lib/platform/agent-blueprints/alerts")
			.then((mod) => mod.checkDecisionDrift(agent, { dimension: decision.dimension, target, outcome: decision.outcome }, now))
			.catch(() => undefined);
	}
	return row.id;
}

const BLUEPRINT_DRIFT_DIMENSIONS = new Set(["model", "tool", "data", "destination"]);

/** Writes one decision row; a failure is logged and answers null. */
export async function recordDecision(agent: AgentRef, point: EnforcementPoint, request: AuthzRequest, decision: Decision, now = new Date()): Promise<string | null> {
	try {
		return await writeDecision(prisma, agent, point, request, decision, now);
	} catch (error) {
		consoleLog(`Agent authorization: a decision could not be recorded: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
		return null;
	}
}

const toRow = (r: Record<string, unknown> & { createdAt: Date }): DecisionRow => ({ ...(r as unknown as DecisionRow), createdAt: r.createdAt.toISOString() });

/** The environment's latest decisions, or one agent's; newest first. */
export async function listDecisions(tenantId: string, options: { agentId?: string; outcome?: Outcome; limit?: number } = {}): Promise<DecisionRow[]> {
	const rows = await prisma.agentAuthorizationDecision.findMany({
		where: { databaseConfigId: tenantId, ...(options.agentId ? { agentId: options.agentId } : {}), ...(options.outcome ? { outcome: options.outcome } : {}) },
		orderBy: { createdAt: "desc" },
		take: Math.min(LIMITS.decisionsShown, Math.max(1, options.limit ?? LIMITS.decisionsShown)),
	});
	return rows.map((r) => toRow(r as never));
}

export async function getDecision(tenantId: string, id: string): Promise<DecisionRow | null> {
	const row = await prisma.agentAuthorizationDecision.findFirst({ where: { id, databaseConfigId: tenantId } });
	return row ? toRow(row as never) : null;
}

/** Counts by outcome per agent since `since`, for the list. */
export async function decisionCounts(tenantId: string, since: Date): Promise<Map<string, Record<Outcome, number>>> {
	const groups = await prisma.agentAuthorizationDecision.groupBy({
		by: ["agentId", "outcome"],
		where: { databaseConfigId: tenantId, createdAt: { gte: since }, point: { not: "simulate" } },
		_count: { _all: true },
	});
	const out = new Map<string, Record<Outcome, number>>();
	for (const g of groups) {
		const counts = out.get(g.agentId) ?? { allow: 0, deny: 0, needs_approval: 0 };
		if (g.outcome === "allow" || g.outcome === "deny" || g.outcome === "needs_approval") counts[g.outcome] += (g._count as { _all: number })._all;
		out.set(g.agentId, counts);
	}
	return out;
}

/** Deletes decisions past the retention, in every environment. Run by the daily job. */
export async function pruneDecisions(now = new Date()): Promise<number> {
	const { count } = await prisma.agentAuthorizationDecision.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - LIMITS.decisionRetentionDays * 86_400_000) } } });
	return count;
}
