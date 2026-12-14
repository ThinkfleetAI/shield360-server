import prisma from "@/lib/prisma";
import { listChains } from "./chains/store";
import { trapHitSource } from "./traps";
import { listContainments, listScores } from "./store";
import { AID_LIMITS, type AttackChainView, type ContainmentView, type RogueLevel, type RogueScoreView, type SignalGap, type TimeToContain } from "./shared";

// SHIELD: AI Defense — what other parts read (the AI Defense command center,
// phase 2, among them). Small typed functions over PostgreSQL only: every
// figure was computed when its events arrived, so a screen polling these
// costs ClickHouse nothing.
//
// They do not authorize: the caller has checked the person may see the
// project (and, for scores and containments, agent authorization). Each
// takes the project and, optionally, one of its environments.

export type Scope = { projectId: string; databaseConfigId?: string };

/** The project's environments (or the one named, if it is the project's). */
export async function environmentsOf(scope: Scope): Promise<string[]> {
	const rows = await prisma.databaseConfig.findMany({ where: { projectId: scope.projectId, ...(scope.databaseConfigId ? { id: scope.databaseConfigId } : {}) }, select: { id: true }, take: 50 });
	return rows.map((r) => r.id);
}

/** Every scored agent of the project, highest first. */
export async function rogueScores(projectId: string, options: { databaseConfigId?: string; limit?: number } = {}): Promise<RogueScoreView[]> {
	return listScores(await environmentsOf({ projectId, databaseConfigId: options.databaseConfigId }), options.limit ?? (AID_LIMITS.listed as number));
}

/** Attack chains seen within the window (at most the last hour unless the window says otherwise; at most a day). */
export async function attackChains(projectId: string, window: { start: Date; end?: Date } = { start: new Date(Date.now() - 3_600_000) }, options: { databaseConfigId?: string; limit?: number } = {}): Promise<AttackChainView[]> {
	const floor = Date.now() - 86_400_000;
	const since = new Date(Math.max(floor, window.start.getTime()));
	const chains = await listChains(await environmentsOf({ projectId, databaseConfigId: options.databaseConfigId }), since, options.limit ?? (AID_LIMITS.listed as number));
	return window.end ? chains.filter((c) => new Date(c.firstSeen) <= window.end!) : chains;
}

export async function containments(projectId: string, options: { databaseConfigId?: string; limit?: number } = {}): Promise<ContainmentView[]> {
	return listContainments(await environmentsOf({ projectId, databaseConfigId: options.databaseConfigId }), options.limit ?? (AID_LIMITS.listed as number));
}

/** Detection to containment over the last day: agent containments and attacker blocks together. */
export async function timeToContain(tenantIds: string[], now = new Date()): Promise<TimeToContain> {
	if (!tenantIds.length) return { count: 0, medianMs: null, p95Ms: null };
	const since = new Date(now.getTime() - 86_400_000);
	const [agents, chains] = await Promise.all([
		prisma.agentContainment.findMany({ where: { databaseConfigId: { in: tenantIds }, createdAt: { gte: since }, timeToContainMs: { not: null } }, select: { timeToContainMs: true }, take: 1000 }),
		prisma.attackChain.findMany({ where: { databaseConfigId: { in: tenantIds }, lastSeen: { gte: since }, timeToContainMs: { not: null } }, select: { timeToContainMs: true }, take: 1000 }),
	]);
	return summarizeTtc([...agents, ...chains].map((r) => r.timeToContainMs as number));
}

export function summarizeTtc(values: number[]): TimeToContain {
	const v = values.filter((n) => Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
	if (!v.length) return { count: 0, medianMs: null, p95Ms: null };
	const at = (q: number) => v[Math.min(v.length - 1, Math.floor(q * (v.length - 1) + 0.5))];
	return { count: v.length, medianMs: at(0.5), p95Ms: at(0.95) };
}

/**
 * Signals that are not reporting, each with its fix (the screen says so
 * instead of showing a zero): no agent through the gateway, no Edge, no RASP
 * app, traps not available yet.
 */
export async function signalGaps(tenantIds: string[]): Promise<SignalGap[]> {
	if (!tenantIds.length) return ["no_gateway", "no_edge"];
	const [agents, edge, rasp] = await Promise.all([
		prisma.agentIdentity.count({ where: { databaseConfigId: { in: tenantIds }, revokedAt: null } }),
		prisma.edgeSettings.count({ where: { databaseConfigId: { in: tenantIds } } }),
		prisma.raspSetting.count({ where: { databaseConfigId: { in: tenantIds } } }).catch(() => 0),
	]);
	const gaps: SignalGap[] = [];
	if (!agents) gaps.push("no_gateway");
	if (!edge) gaps.push("no_edge");
	if (!rasp) gaps.push("no_rasp");
	if (!trapHitSource().available) gaps.push("no_traps");
	return gaps;
}

/**
 * The shape the AI Defense command center's RogueProvider expects (phase 2,
 * lib/platform/ai-defense/providers.ts). register.ts registers it.
 */
export const rogueProvider = {
	available: true as const,
	async scores(scope: { databaseConfigId: string }, agentIds: string[]): Promise<Map<string, { score: number; level: RogueLevel }>> {
		const ids = agentIds.slice(0, 500);
		if (!ids.length) return new Map();
		const rows = await prisma.agentRogueScore.findMany({ where: { databaseConfigId: scope.databaseConfigId, agentId: { in: ids } }, select: { agentId: true, score: true, level: true }, take: ids.length });
		return new Map(rows.map((r) => [r.agentId, { score: r.score, level: r.level as RogueLevel }]));
	},
	async contained(scope: { databaseConfigId: string }): Promise<number | null> {
		return prisma.agentContainment.count({ where: { databaseConfigId: scope.databaseConfigId, status: "contained" } });
	},
};
