import prisma from "@/lib/prisma";
import { buildBaseline, BASELINE_DAYS, ROGUE_WINDOW_MS, type Baseline, type RogueInput } from "./score";
import { trapHitSource } from "./traps";

// SHIELD: AI Defense — what one agent's rogue score reads. PostgreSQL only,
// every read bounded and on an existing index ([databaseConfigId, agentId,
// createdAt]); no ClickHouse at all.
//
//   window     the last hour of decisions and gateway actions (each capped)
//   baseline   seven days of decisions as aggregates (a count, the first
//              time, the targets, calls per hour of day), cached on the score
//              row and read again only every BASELINE_TTL_MS
//   limits     the agent's daily spend limit and what it spent today
//   risk       the existing entity risk score of the agent (lib/security/risk)
//   traps      the trap source's hits (empty until Defend registers one)

export const WINDOW_ROWS = 2000;
export const BASELINE_TARGETS = 500;
export const BASELINE_TTL_MS = 6 * 3_600_000;
export const TRAP_ROWS = 50;

const DAY_MS = 86_400_000;

export type AgentRef = { id: string; name: string };

/** The seven-day baseline as aggregates: three grouped reads over one index. */
export async function readBaseline(tenantId: string, agentId: string, windowStart: Date): Promise<Baseline | null> {
	const since = new Date(windowStart.getTime() - BASELINE_DAYS * DAY_MS);
	const where = { databaseConfigId: tenantId, agentId, createdAt: { gte: since, lt: windowStart }, NOT: { point: "simulate" } };
	const [agg, targets, hours] = await Promise.all([
		prisma.agentAuthorizationDecision.aggregate({ where, _count: { _all: true }, _min: { createdAt: true } }),
		prisma.agentAuthorizationDecision.groupBy({ by: ["dimension", "target"], where: { ...where, dimension: { in: ["tool", "data", "destination"] } }, orderBy: { dimension: "asc" }, take: BASELINE_TARGETS }),
		prisma.$queryRaw<{ hour: number; calls: bigint | number }[]>`
			SELECT EXTRACT(HOUR FROM created_at AT TIME ZONE 'UTC')::int AS hour, COUNT(*) AS calls
			FROM agent_authorization_decision
			WHERE database_config_id = ${tenantId} AND agent_id = ${agentId} AND created_at >= ${since} AND created_at < ${windowStart} AND point <> 'simulate'
			GROUP BY 1`,
	]);
	return buildBaseline(
		{
			calls: agg._count._all,
			firstAt: agg._min.createdAt,
			targets: targets.map((t) => `${t.dimension}:${t.target}`.slice(0, 240)),
			hours: hours.map((h) => ({ hour: Number(h.hour), calls: Number(h.calls) })),
		},
		windowStart
	);
}

const isBaseline = (v: unknown): v is Baseline => {
	const b = v as Baseline;
	return !!b && typeof b === "object" && typeof b.calls === "number" && typeof b.hours === "number" && Array.isArray(b.targets) && Array.isArray(b.hourHistogram);
};

/** The cached baseline when fresh, else a new read. Answers it and whether it was read now. */
export async function baselineFor(tenantId: string, agentId: string, windowStart: Date, now: Date): Promise<{ baseline: Baseline | null; fresh: boolean }> {
	const cached = await prisma.agentRogueScore.findUnique({ where: { databaseConfigId_agentId: { databaseConfigId: tenantId, agentId } }, select: { baseline: true, baselineAt: true } });
	if (cached?.baselineAt && now.getTime() - cached.baselineAt.getTime() < BASELINE_TTL_MS && (cached.baseline === null || isBaseline(cached.baseline))) {
		const b = cached.baseline as Baseline | null;
		// The baseline's span grows with time even when its rows are cached.
		return { baseline: b ? { ...b, hours: b.hours + (now.getTime() - cached.baselineAt.getTime()) / 3_600_000 } : null, fresh: false };
	}
	return { baseline: await readBaseline(tenantId, agentId, windowStart), fresh: true };
}

/** Everything one agent's score needs. */
export async function readAgentInput(tenantId: string, agent: AgentRef, now: Date): Promise<{ input: RogueInput; baseline: Baseline | null; baselineFresh: boolean; trapsAvailable: boolean }> {
	const windowStart = new Date(now.getTime() - ROGUE_WINDOW_MS);
	const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
	const traps = trapHitSource();
	const [decisions, actions, profile, spent, risk, base, hits] = await Promise.all([
		prisma.agentAuthorizationDecision.findMany({
			where: { databaseConfigId: tenantId, agentId: agent.id, createdAt: { gt: windowStart, lte: now } },
			select: { id: true, point: true, dimension: true, target: true, outcome: true, costUsd: true, createdAt: true },
			orderBy: { createdAt: "desc" },
			take: WINDOW_ROWS,
		}),
		prisma.gatewayAction.findMany({
			where: { databaseConfigId: tenantId, agentId: agent.id, createdAt: { gt: windowStart, lte: now } },
			select: { id: true, tool: true, status: true, reasonCodes: true, createdAt: true },
			orderBy: { createdAt: "desc" },
			take: WINDOW_ROWS,
		}),
		prisma.agentAuthorizationProfile.findFirst({ where: { databaseConfigId: tenantId, agentId: agent.id }, select: { dailySpendUsd: true } }),
		prisma.agentAuthorizationDecision.aggregate({ where: { databaseConfigId: tenantId, agentId: agent.id, outcome: "allow", dimension: "model", createdAt: { gte: dayStart } }, _sum: { costUsd: true } }),
		prisma.securityEntityRisk.findFirst({ where: { databaseConfigId: tenantId, entityType: "agent", entityKey: { in: [agent.id, agent.name] } }, select: { id: true, score: true }, orderBy: { score: "desc" } }),
		baselineFor(tenantId, agent.id, windowStart, now),
		traps.available ? traps.agentHits(tenantId, agent.id, windowStart, now, TRAP_ROWS).catch(() => []) : Promise.resolve([]),
	]);
	return {
		input: {
			now,
			decisions,
			actions,
			baseline: base.baseline,
			dailySpendUsd: profile?.dailySpendUsd ?? null,
			spentTodayUsd: spent._sum.costUsd ?? 0,
			risk: risk ? { id: risk.id, score: risk.score } : null,
			traps: hits.map((h) => ({ id: h.id, trap: h.trap, kind: h.kind, at: h.at })),
		},
		baseline: base.baseline,
		baselineFresh: base.fresh,
		trapsAvailable: traps.available,
	};
}

/** Agents with activity since `since` (decisions or gateway actions), at most `limit`. */
export async function activeAgents(tenantId: string, since: Date, limit: number): Promise<string[]> {
	const [d, a] = await Promise.all([
		prisma.agentAuthorizationDecision.findMany({ where: { databaseConfigId: tenantId, createdAt: { gte: since } }, select: { agentId: true }, distinct: ["agentId"], take: limit }),
		prisma.gatewayAction.findMany({ where: { databaseConfigId: tenantId, createdAt: { gte: since } }, select: { agentId: true }, distinct: ["agentId"], take: limit }),
	]);
	return Array.from(new Set([...d.map((r) => r.agentId), ...a.map((r) => r.agentId)])).slice(0, limit);
}
