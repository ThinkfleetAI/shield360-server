import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { AID_LIMITS, CHAIN_STAGES, FAST_PATHS, type AttackChainView, type ChainEvidence, type ChainPace, type ChainReason, type ChainStage, type FastPath } from "../shared";
import { CHAIN_IDLE_MS, classify, isConfirmed, mergeState, parseState, type ChainState, type Classification } from "./classify";

// SHIELD: AI Defense — attack chains in PostgreSQL. A delta (from ingest's
// rows, a RASP report, the backstop read or a trap hit) is merged into the
// actor's chain under a per-chain advisory lock, so pods adding at once never
// lose counts. A chain quiet for an hour starts again from the delta.

export const MAX_ACTORS_PER_FLUSH = 50;

export type MergedChain = { id: string; actor: string; state: ChainState; c: Classification; confirmed: boolean; detectedAt: Date; responseActionId: string | null; isNew: boolean };

/** Merges one actor's delta into its chain; answers the chain as it now is. */
export async function mergeChain(tenantId: string, actor: string, delta: ChainState, detectedAt: Date, threshold: number, now: Date): Promise<MergedChain> {
	return prisma.$transaction(async (tx) => {
		const key = `shield360.ai-defense.chain.${tenantId}.${actor}`;
		await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
		const row = await tx.attackChain.findUnique({ where: { databaseConfigId_actorKind_actor: { databaseConfigId: tenantId, actorKind: "client_ip", actor } } });
		const stale = !row || now.getTime() - row.lastSeen.getTime() > CHAIN_IDLE_MS;
		const state = mergeState(stale ? parseState(null) : parseState(row?.state), delta);
		const c = classify(state);
		const confirmed = isConfirmed(c, threshold);
		const lastSeen = new Date(Math.max(state.lastMs || 0, stale ? 0 : (row?.lastSeen.getTime() ?? 0)) || now.getTime());
		const data = {
			stage: c.stage,
			stages: c.stages,
			pace: c.pace,
			breadth: c.breadth,
			mutation: c.mutation,
			likelihood: c.likelihood,
			confirmed,
			fastPath: c.fastPath,
			reasons: c.reasons as unknown as Prisma.InputJsonValue,
			evidence: c.evidence as unknown as Prisma.InputJsonValue,
			state: state as unknown as Prisma.InputJsonValue,
			lastSeen,
		};
		const firstSeen = new Date(state.firstMs || now.getTime());
		const saved = stale
			? await tx.attackChain.upsert({
					where: { databaseConfigId_actorKind_actor: { databaseConfigId: tenantId, actorKind: "client_ip", actor } },
					create: { databaseConfigId: tenantId, actorKind: "client_ip", actor, ...data, detectedAt, firstSeen },
					update: { ...data, detectedAt, firstSeen, responseActionId: null, timeToContainMs: null },
				})
			: await tx.attackChain.update({ where: { id: row!.id }, data });
		return { id: saved.id, actor, state, c, confirmed, detectedAt: saved.detectedAt, responseActionId: saved.responseActionId, isNew: stale };
	});
}

export async function linkResponse(tenantId: string, chainId: string, responseActionId: string, timeToContainMs: number | null): Promise<void> {
	await prisma.attackChain.updateMany({ where: { id: chainId, databaseConfigId: tenantId }, data: { responseActionId, timeToContainMs } });
}

const oneOf = <T extends string>(list: readonly T[], v: unknown, fallback: T): T => ((list as readonly string[]).includes(String(v)) ? (v as T) : fallback);

type ChainRow = Awaited<ReturnType<typeof prisma.attackChain.findFirstOrThrow>>;

export function toChainView(r: ChainRow, responseOutcome: string | null = null): AttackChainView {
	return {
		id: r.id,
		actorKind: "client_ip",
		actor: r.actor,
		stage: oneOf(CHAIN_STAGES, r.stage, "recon") as ChainStage,
		stages: r.stages.filter((s): s is ChainStage => (CHAIN_STAGES as readonly string[]).includes(s)),
		pace: oneOf(["machine", "human", "unknown"] as const, r.pace, "unknown") as ChainPace,
		breadth: r.breadth,
		mutation: r.mutation,
		likelihood: r.likelihood,
		confirmed: r.confirmed,
		fastPath: r.fastPath && (FAST_PATHS as readonly string[]).includes(r.fastPath) ? (r.fastPath as FastPath) : null,
		reasons: Array.isArray(r.reasons) ? (r.reasons as unknown as ChainReason[]) : [],
		evidence: Array.isArray(r.evidence) ? (r.evidence as unknown as ChainEvidence[]) : [],
		firstSeen: r.firstSeen.toISOString(),
		lastSeen: r.lastSeen.toISOString(),
		responseActionId: r.responseActionId,
		responseOutcome,
		timeToContainMs: r.timeToContainMs,
	};
}

/** Chains seen within the window (at most an hour back unless asked), most likely attackers first. */
/**
 * SHIELD: AI Defense — chains a response action acted on since `since`, newest
 * first: what "What automatic containment did" lists. It reads the same window
 * as the time-to-contain stat (a day), not the hour "Needs attention" reads.
 */
export async function listContainedChains(tenantIds: string[], since: Date, limit: number = AID_LIMITS.listed): Promise<AttackChainView[]> {
	if (!tenantIds.length) return [];
	return listChainsWhere(tenantIds, { databaseConfigId: { in: tenantIds }, lastSeen: { gte: since }, responseActionId: { not: null } }, [{ lastSeen: "desc" }], limit);
}

export async function listChains(tenantIds: string[], since: Date, limit: number = AID_LIMITS.listed): Promise<AttackChainView[]> {
	if (!tenantIds.length) return [];
	return listChainsWhere(tenantIds, { databaseConfigId: { in: tenantIds }, lastSeen: { gte: since } }, [{ confirmed: "desc" }, { likelihood: "desc" }, { lastSeen: "desc" }], limit);
}

type ChainWhere = NonNullable<Parameters<typeof prisma.attackChain.findMany>[0]>["where"];
type ChainOrder = NonNullable<Parameters<typeof prisma.attackChain.findMany>[0]>["orderBy"];

async function listChainsWhere(tenantIds: string[], where: ChainWhere, orderBy: ChainOrder, limit: number): Promise<AttackChainView[]> {
	const rows = await prisma.attackChain.findMany({ where, orderBy, take: Math.min(Math.max(limit, 1), 200) });
	const ids = rows.map((r) => r.responseActionId).filter((x): x is string => !!x);
	const actions = ids.length ? await prisma.responseAction.findMany({ where: { id: { in: ids }, databaseConfigId: { in: tenantIds } }, select: { id: true, outcome: true, expiresAt: true } }) : [];
	const now = Date.now();
	const outcome = new Map(actions.map((a) => [a.id, (a.outcome === "blocked" || a.outcome === "challenged") && a.expiresAt && a.expiresAt.getTime() <= now ? "expired" : a.outcome]));
	return rows.map((r) => toChainView(r, r.responseActionId ? (outcome.get(r.responseActionId) ?? null) : null));
}
