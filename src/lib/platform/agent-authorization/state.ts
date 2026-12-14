import prisma from "@/lib/prisma";
import { isToolAction, RISK_TIERS, type AgentState, type ElevationGrant, type GrantState, type PendingElevation, type ProfileView, type RequestKind, type RiskTier } from "./types";

// SHIELD: agent authorization — everything a decision reads about one agent,
// in one environment, loaded at once. Every read names the environment
// (database config): an agent, grant or elevation of another is never seen.

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export type ProfileRow = {
	agentId: string;
	ownerUserId: string;
	purpose: string;
	riskTier: string;
	models: string[];
	destinations: string[];
	dailySpendUsd: number | null;
	monthlySpendUsd: number | null;
	environments: string[];
	requireKnownDelegator: boolean;
	elevationAllowed: boolean;
	reviewIntervalDays: number;
	lastReviewedAt: Date | null;
	killedAt: Date | null;
	killedByUserId: string | null;
	killReason: string;
	createdAt: Date;
	updatedAt: Date;
};

export function toProfileView(row: ProfileRow): ProfileView {
	return {
		agentId: row.agentId,
		ownerUserId: row.ownerUserId,
		purpose: row.purpose,
		riskTier: (RISK_TIERS as readonly string[]).includes(row.riskTier) ? (row.riskTier as RiskTier) : "medium",
		models: row.models,
		destinations: row.destinations,
		dailySpendUsd: row.dailySpendUsd,
		monthlySpendUsd: row.monthlySpendUsd,
		environments: row.environments,
		requireKnownDelegator: row.requireKnownDelegator,
		elevationAllowed: row.elevationAllowed,
		reviewIntervalDays: row.reviewIntervalDays,
		lastReviewedAt: iso(row.lastReviewedAt),
		killedAt: iso(row.killedAt),
		killedByUserId: row.killedByUserId,
		killReason: row.killReason,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

export type GrantRow = {
	id: string;
	resourceKind: string;
	resourceId: string;
	tools: string[];
	allTools?: boolean | null;
	actions?: string[] | null;
	purpose?: string | null;
	expiresAt: Date | null;
	elevationId?: string | null;
};

export function toGrantState(row: GrantRow, slugs: Map<string, string>): GrantState {
	return {
		id: row.id,
		resourceKind: row.resourceKind,
		resourceId: row.resourceId,
		slug: slugs.get(row.resourceId) ?? null,
		tools: row.tools,
		allTools: row.allTools === true,
		// A grant from before action scopes read as every action (the column default).
		actions: (row.actions ?? ["read", "write", "delete"]).filter(isToolAction),
		purpose: row.purpose ?? "",
		expiresAt: iso(row.expiresAt),
		elevationId: row.elevationId ?? null,
	};
}

const startOfUtcDay = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
const startOfUtcMonth = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

/** The client spend is read through: the shared one, or a transaction holding the agent's lock (enforce.ts). */
type SpendReader = { agentAuthorizationDecision: Pick<typeof prisma.agentAuthorizationDecision, "aggregate"> };

/** Spend counted against an agent's limits: allowed model decisions today and this month (UTC). */
export async function agentSpend(tenantId: string, agentId: string, now = new Date(), db: SpendReader = prisma): Promise<{ todayUsd: number; monthUsd: number }> {
	const base = { databaseConfigId: tenantId, agentId, dimension: "model", outcome: "allow" };
	const [today, month] = await Promise.all([
		db.agentAuthorizationDecision.aggregate({ where: { ...base, createdAt: { gte: startOfUtcDay(now) } }, _sum: { costUsd: true } }),
		db.agentAuthorizationDecision.aggregate({ where: { ...base, createdAt: { gte: startOfUtcMonth(now) } }, _sum: { costUsd: true } }),
	]);
	return { todayUsd: today._sum.costUsd ?? 0, monthUsd: month._sum.costUsd ?? 0 };
}

async function orgModelsOf(tenantId: string): Promise<AgentState["orgModels"]> {
	try {
		const { getApprovedModelsPolicy } = await import("@/lib/platform/governance/approved-models-policy");
		const policy = await getApprovedModelsPolicy(tenantId);
		return { enabled: policy.enabled, providers: policy.providers, models: policy.models };
	} catch {
		// A list that cannot be read is not guessed and never skipped: the decision denies (fails closed).
		return { enabled: true, providers: [], models: [], unavailable: true };
	}
}

/** The agent's state, or null when it is not in this environment. */
export async function loadAgentState(tenantId: string, agentId: string, now = new Date(), options: { withSpend?: boolean; withOrgModels?: boolean } = {}): Promise<AgentState | null> {
	const agent = await prisma.agentIdentity.findFirst({
		where: { id: agentId, databaseConfigId: tenantId },
		select: { id: true, name: true, databaseConfigId: true, revokedAt: true },
	});
	if (!agent) return null;
	const [profile, grants, data, elevations] = await Promise.all([
		prisma.agentAuthorizationProfile.findFirst({ where: { agentId, databaseConfigId: tenantId } }),
		prisma.agentGrant.findMany({ where: { agentId, databaseConfigId: tenantId }, orderBy: { createdAt: "asc" } }),
		prisma.dataAuthorization.findMany({
			where: { agentId, databaseConfigId: tenantId },
			select: { id: true, name: true, tables: true, clearClasses: true, maskedClasses: true, purposes: true, enabled: true },
		}),
		prisma.agentElevationRequest.findMany({
			where: { agentId, databaseConfigId: tenantId, OR: [{ status: "submitted" }, { status: "approved", grantExpiresAt: { gt: now } }] },
			select: { id: true, status: true, dimension: true, resourceId: true, tool: true, action: true, target: true, grantExpiresAt: true },
		}),
	]);
	const resourceIds = grants.filter((g) => g.resourceKind === "tool_resource").map((g) => g.resourceId);
	const resources = resourceIds.length
		? await prisma.toolResource.findMany({ where: { databaseConfigId: tenantId, id: { in: resourceIds } }, select: { id: true, slug: true } })
		: [];
	const slugs = new Map(resources.map((r) => [r.id, r.slug]));
	const approved: ElevationGrant[] = elevations
		.filter((e) => e.status === "approved" && e.grantExpiresAt)
		.map((e) => ({
			id: e.id,
			dimension: e.dimension as RequestKind,
			resourceId: e.resourceId,
			tool: e.tool,
			action: e.action,
			target: e.target,
			expiresAt: e.grantExpiresAt!.toISOString(),
		}));
	const pending: PendingElevation[] = elevations
		.filter((e) => e.status === "submitted")
		.map((e) => ({ id: e.id, dimension: e.dimension as RequestKind, target: e.target, action: e.action }));
	const [spend, orgModels] = await Promise.all([
		options.withSpend && profile ? agentSpend(tenantId, agentId, now) : Promise.resolve({ todayUsd: 0, monthUsd: 0 }),
		options.withOrgModels && profile ? orgModelsOf(tenantId) : Promise.resolve(null),
	]);
	return {
		agent: { id: agent.id, name: agent.name, tenantId: agent.databaseConfigId, revokedAt: iso(agent.revokedAt) },
		profile: profile ? toProfileView(profile) : null,
		grants: grants.map((g) => toGrantState(g, slugs)),
		dataAuthorizations: data,
		elevations: approved,
		pending,
		orgModels,
		spend,
	};
}
