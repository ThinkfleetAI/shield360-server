import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import type { Baseline, RogueResult } from "./score";
import {
	AID_DEFAULTS,
	AID_LIMITS,
	CHAIN_ACTIONS,
	CONTAIN_MODES,
	CONTAINMENT_STATUSES,
	levelOf,
	type AiDefenseSettingsView,
	type ContainMode,
	type ContainmentStatus,
	type ContainmentView,
	type RogueFactor,
	type RogueHistoryPoint,
	type RogueScoreView,
	type SettingsInput,
} from "./shared";

// SHIELD: AI Defense — storage for settings, scores and containments. Every
// read and write names the environment (databaseConfigId) or organization
// the caller resolved; an id of another is simply not found.

export const HISTORY_STEP = 5;
export const HISTORY_EVERY_MS = 3_600_000;
export const HISTORY_KEEP_MS = 30 * 86_400_000;

// ------------------------------------------------------------ settings

type SettingsRow = Awaited<ReturnType<typeof prisma.aiDefenseSettings.findUniqueOrThrow>>;

const mode = (v: string): ContainMode => ((CONTAIN_MODES as readonly string[]).includes(v) ? (v as ContainMode) : "monitor");

export function toSettingsView(row: SettingsRow | null): AiDefenseSettingsView {
	if (!row) return { ...AID_DEFAULTS, exemptAgentIds: [], updatedAt: null, updatedByUserId: null };
	return {
		agentMode: mode(row.agentMode),
		agentThreshold: row.agentThreshold,
		agentKill: row.agentKill,
		exemptAgentIds: row.exemptAgentIds.slice(0, AID_LIMITS.exemptAgents),
		chainMode: mode(row.chainMode),
		chainThreshold: row.chainThreshold,
		chainAction: (CHAIN_ACTIONS as readonly string[]).includes(row.chainAction) ? (row.chainAction as AiDefenseSettingsView["chainAction"]) : "block",
		chainTtlMinutes: row.chainTtlMinutes,
		maxActionsPerRun: row.maxActionsPerRun,
		updatedAt: row.updatedAt.toISOString(),
		updatedByUserId: row.updatedByUserId,
	};
}

export async function getAiDefenseSettings(organisationId: string): Promise<AiDefenseSettingsView> {
	return toSettingsView(await prisma.aiDefenseSettings.findUnique({ where: { organisationId } }));
}

export async function saveAiDefenseSettings(organisationId: string, userId: string, s: SettingsInput): Promise<AiDefenseSettingsView> {
	const row = await prisma.aiDefenseSettings.upsert({ where: { organisationId }, create: { organisationId, ...s, updatedByUserId: userId }, update: { ...s, updatedByUserId: userId } });
	return toSettingsView(row);
}

// ------------------------------------------------------------ scores

const asFactors = (v: unknown): RogueFactor[] => (Array.isArray(v) ? (v as RogueFactor[]) : []);

type ScoreRow = Awaited<ReturnType<typeof prisma.agentRogueScore.findFirstOrThrow>>;

export const toScoreView = (r: Pick<ScoreRow, "agentId" | "agentName" | "score" | "factors" | "windowStart" | "computedAt" | "baselineReady">): RogueScoreView => ({
	agentId: r.agentId,
	agentName: r.agentName,
	score: r.score,
	level: levelOf(r.score),
	factors: asFactors(r.factors),
	windowStart: r.windowStart.toISOString(),
	computedAt: r.computedAt.toISOString(),
	baselineReady: r.baselineReady,
});

/**
 * Saves an agent's score, and a history point when it moved by HISTORY_STEP
 * or more, or the last point is HISTORY_EVERY_MS old. Answers the previous score.
 */
export async function saveScore(
	tenantId: string,
	agent: { id: string; name: string },
	result: RogueResult,
	windowStart: Date,
	now: Date,
	baseline: { value: Baseline | null; fresh: boolean }
): Promise<number> {
	const before = await prisma.agentRogueScore.findUnique({ where: { databaseConfigId_agentId: { databaseConfigId: tenantId, agentId: agent.id } }, select: { score: true } });
	const data = {
		agentName: agent.name.slice(0, 100),
		score: result.score,
		level: result.level,
		factors: result.factors as unknown as Prisma.InputJsonValue,
		baselineReady: result.baselineReady,
		windowStart,
		computedAt: now,
		...(baseline.fresh ? { baseline: (baseline.value ?? undefined) as unknown as Prisma.InputJsonValue, baselineAt: now } : {}),
	};
	await prisma.agentRogueScore.upsert({
		where: { databaseConfigId_agentId: { databaseConfigId: tenantId, agentId: agent.id } },
		create: { databaseConfigId: tenantId, agentId: agent.id, ...data },
		update: data,
	});
	const last = await prisma.agentRogueScoreHistory.findFirst({ where: { databaseConfigId: tenantId, agentId: agent.id }, orderBy: { computedAt: "desc" }, select: { score: true, computedAt: true } });
	if (!last || Math.abs(last.score - result.score) >= HISTORY_STEP || now.getTime() - last.computedAt.getTime() >= HISTORY_EVERY_MS) {
		await prisma.agentRogueScoreHistory.create({ data: { databaseConfigId: tenantId, agentId: agent.id, score: result.score, computedAt: now } });
	}
	return before?.score ?? 0;
}

export async function listScores(tenantIds: string[], limit: number = AID_LIMITS.listed): Promise<RogueScoreView[]> {
	if (!tenantIds.length) return [];
	const rows = await prisma.agentRogueScore.findMany({ where: { databaseConfigId: { in: tenantIds } }, orderBy: [{ score: "desc" }, { agentName: "asc" }], take: Math.min(Math.max(limit, 1), 500) });
	return rows.map(toScoreView);
}

export async function scoreHistory(tenantId: string, agentId: string, since: Date): Promise<RogueHistoryPoint[]> {
	const rows = await prisma.agentRogueScoreHistory.findMany({ where: { databaseConfigId: tenantId, agentId, computedAt: { gte: since } }, orderBy: { computedAt: "asc" }, take: 1000, select: { score: true, computedAt: true } });
	return rows.map((r) => ({ score: r.score, computedAt: r.computedAt.toISOString() }));
}

/** Drops history past HISTORY_KEEP_MS, a bounded batch at a time. */
export async function pruneHistory(now: Date): Promise<number> {
	const old = await prisma.agentRogueScoreHistory.findMany({ where: { computedAt: { lt: new Date(now.getTime() - HISTORY_KEEP_MS) } }, select: { id: true }, take: 5000 });
	if (!old.length) return 0;
	const { count } = await prisma.agentRogueScoreHistory.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
	return count;
}

// ------------------------------------------------------------ containments

type ContainmentRow = Awaited<ReturnType<typeof prisma.agentContainment.findFirstOrThrow>>;

export function toContainmentView(r: ContainmentRow): ContainmentView {
	return {
		id: r.id,
		agentId: r.agentId,
		agentName: r.agentName,
		status: (CONTAINMENT_STATUSES as readonly string[]).includes(r.status) ? (r.status as ContainmentStatus) : "failed",
		mode: mode(r.mode),
		score: r.score,
		threshold: r.threshold,
		factors: asFactors(r.factors),
		grants: Array.isArray(r.suspendedGrants) ? r.suspendedGrants.length : 0,
		dataAuthorizations: r.suspendedData.length,
		killed: r.killed,
		reason: r.reason,
		decidedBy: r.decidedBy === "person" ? "person" : "system",
		createdAt: r.createdAt.toISOString(),
		releasedAt: r.releasedAt?.toISOString() ?? null,
		timeToContainMs: r.timeToContainMs,
	};
}

export async function listContainments(tenantIds: string[], limit: number = AID_LIMITS.listed): Promise<ContainmentView[]> {
	if (!tenantIds.length) return [];
	const rows = await prisma.agentContainment.findMany({ where: { databaseConfigId: { in: tenantIds } }, orderBy: { createdAt: "desc" }, take: Math.min(Math.max(limit, 1), 200) });
	return rows.map(toContainmentView);
}

/**
 * "Mark normal": a person says the agent's current behavior is expected. The
 * tools, data and destinations it used this hour join its baseline, and no
 * containment starts until its score rises ACK_RISE more (or a day passes).
 * False when the agent has no score in this environment.
 */
export async function markNormal(tenantId: string, agentId: string, userId: string, now = new Date()): Promise<boolean> {
	const row = await prisma.agentRogueScore.findUnique({ where: { databaseConfigId_agentId: { databaseConfigId: tenantId, agentId } }, select: { score: true, baseline: true } });
	if (!row) return false;
	const used = await prisma.agentAuthorizationDecision.groupBy({
		by: ["dimension", "target"],
		where: { databaseConfigId: tenantId, agentId, createdAt: { gte: new Date(now.getTime() - 3_600_000) }, dimension: { in: ["tool", "data", "destination"] } },
		orderBy: { dimension: "asc" },
		take: 200,
	});
	const base = row.baseline && typeof row.baseline === "object" && !Array.isArray(row.baseline) ? (row.baseline as unknown as Baseline) : null;
	const targets = Array.from(new Set([...(base?.targets ?? []), ...used.map((u) => `${u.dimension}:${u.target}`.slice(0, 240))])).sort().slice(0, 700);
	await prisma.agentRogueScore.updateMany({
		where: { databaseConfigId: tenantId, agentId },
		data: {
			acknowledgedAt: now,
			acknowledgedScore: row.score,
			acknowledgedBy: userId,
			...(base ? { baseline: { ...base, targets } as unknown as Prisma.InputJsonValue } : {}),
		},
	});
	return true;
}
