import prisma from "@/lib/prisma";
import { allows } from "@/lib/rbac/permissions";
import { mayContain } from "@/lib/platform/detections/contain-access";
import type { Environment } from "@/lib/platform/response-rules/store";
import { signalGaps, summarizeTtc } from "./api";
import { listChains, listContainedChains } from "./chains/store";
import { getAiDefenseSettings, listContainments, listScores } from "./store";
import type { AiDefenseOverview, SignalGap } from "./shared";

// SHIELD: AI Defense — what the AI Defense tab reads: one environment (the
// caller's current one), PostgreSQL only. A part the role does not reach is
// left out and said so; a part that fails is a gap, never a silent zero.

export const AGENT_READ = "agent_authorization.read";
export const RESPONSE_MANAGE = "collector.manage";

type Principal = { permissions: Set<string>; auditor?: unknown };

export async function buildOverview(env: Environment, principal: Principal, now = new Date()): Promise<AiDefenseOverview> {
	const canSeeAgents = allows(principal.permissions, AGENT_READ);
	const tenants = [env.databaseConfigId];
	const gaps: SignalGap[] = [];
	const settled = async <T>(p: Promise<T>, gap: SignalGap, fallback: T): Promise<[T, boolean]> => {
		try {
			return [await p, true];
		} catch {
			gaps.push(gap);
			return [fallback, false];
		}
	};
	const day = new Date(now.getTime() - 86_400_000);
	const [settings, [scores, scoresOk], [containments, containOk], [chains, chainsOk], [containedChains, containedOk], [found, ttcRows]] = await Promise.all([
		getAiDefenseSettings(env.organisationId),
		canSeeAgents ? settled(listScores(tenants), "scores_unreadable", []) : Promise.resolve([[], true] as [never[], boolean]),
		canSeeAgents ? settled(listContainments(tenants), "containments_unreadable", []) : Promise.resolve([[], true] as [never[], boolean]),
		settled(listChains(tenants, new Date(now.getTime() - 3_600_000)), "chains_unreadable", []),
		// SHIELD: AI Defense — the containment list reads the stat's day, not the attention hour.
		settled(listContainedChains(tenants, day), "chains_unreadable", []),
		Promise.all([
			signalGaps(tenants).catch(() => [] as SignalGap[]),
			Promise.all([
				prisma.agentContainment.findMany({ where: { databaseConfigId: env.databaseConfigId, createdAt: { gte: day }, timeToContainMs: { not: null } }, select: { timeToContainMs: true }, take: 1000 }),
				prisma.attackChain.findMany({ where: { databaseConfigId: env.databaseConfigId, lastSeen: { gte: day }, timeToContainMs: { not: null } }, select: { timeToContainMs: true }, take: 1000 }),
			]).catch(() => [[], []] as { timeToContainMs: number | null }[][]),
		]),
	]);
	return {
		settings,
		gaps: [...found, ...gaps],
		timeToContain: summarizeTtc(ttcRows.flat().map((r) => r.timeToContainMs as number)),
		scores,
		containments,
		chains,
		containedChains,
		canManage: !principal.auditor && allows(principal.permissions, RESPONSE_MANAGE),
		canContain: mayContain(principal),
		canSeeAgents,
		parts: { scores: scoresOk, containments: containOk, chains: chainsOk && containedOk },
	};
}
