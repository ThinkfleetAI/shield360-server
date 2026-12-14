import type { Prisma } from "@prisma/client";
import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import type { Actor, AuditRecord } from "@/lib/audit/record";
import type { AlertEventInput } from "@/lib/alerts/emit";
import { consoleLog } from "@/utils/log";
import type { Environment } from "@/lib/platform/response-rules/store";
import { AID_ROGUE_PATH, type AiDefenseSettingsView, type ContainMode, type RogueFactor } from "./shared";

// SHIELD: AI Defense — automatic containment of an agent whose rogue score
// crossed the organization's threshold (or that touched a trap).
//
// Containment is the kill switch's own mechanism, narrowed so it can be
// undone: under the agent's lock (agent-authorization/lock.ts) every live
// tool grant is expired now and every enabled data authorization disabled,
// and exactly which ones is recorded, so a release restores those and
// nothing else. decide.ts then refuses the agent's tool and data calls at
// once (it reads grants on every decision). The full kill switch (killAgent:
// token, model keys, mandates) is optional (settings.agentKill) and is not
// undone by a release; it is reinstated on the agent's own page, as always.
//
// Modes: monitor (default) records what would have happened, at most once an
// hour per agent; approve records it as waiting, and a person who may pull
// the kill switch approves or rejects it (the AI Defense tab); auto acts at
// once with the authority of whoever last saved the settings, which must
// still include the kill switch's permission in this environment at the
// moment of the run (as detections/contain.ts does for detection rules).
//
// Never: an agent on the exempt list, one already killed, one with an open
// containment, one a person marked normal (until its score rises 10 more, or
// a day passes). A run that would contain more agents than the cap contains
// none, holds them, and raises a critical alert. Every action is audited and
// raises an alert on the organization's channels.

export const MONITOR_EVERY_MS = 3_600_000;
export const ACK_HOLD_MS = 86_400_000;
export const ACK_RISE = 10;
export const AGENT_CONTAINED_ALERT = "ai_security.agent_contained";
export const AGENT_PENDING_ALERT = "ai_security.agent_containment_pending";
export const CONTAIN_HELD_ALERT = "ai_security.containment_held";

export type AgentCandidate = {
	agentId: string;
	agentName: string;
	score: number;
	factors: RogueFactor[];
	/** The first event of the burst that led here (detection time). */
	detectedAt: Date;
	trapHit: boolean;
};

export type AgentFacts = {
	exempt: boolean;
	killed: boolean;
	open: boolean;
	lastMonitoredAt: Date | null;
	acknowledged: { score: number; at: Date } | null;
};

export type AgentStep = { action: "none"; reason: string } | { action: "monitor" | "pending" | "contain" };

/** What to do about one agent. Pure. */
export function decideAgent(c: AgentCandidate, f: AgentFacts, settings: Pick<AiDefenseSettingsView, "agentMode" | "agentThreshold">, now: Date): AgentStep {
	if (!c.trapHit && c.score < settings.agentThreshold) return { action: "none", reason: "below_threshold" };
	if (f.exempt) return { action: "none", reason: "exempt" };
	if (f.killed) return { action: "none", reason: "killed" };
	if (f.open) return { action: "none", reason: "open" };
	if (!c.trapHit && f.acknowledged && now.getTime() - f.acknowledged.at.getTime() < ACK_HOLD_MS && c.score < f.acknowledged.score + ACK_RISE) return { action: "none", reason: "marked_normal" };
	if (settings.agentMode === "monitor") {
		if (f.lastMonitoredAt && now.getTime() - f.lastMonitoredAt.getTime() < MONITOR_EVERY_MS) return { action: "none", reason: "monitored_recently" };
		return { action: "monitor" };
	}
	return { action: settings.agentMode === "approve" ? "pending" : "contain" };
}

export type ContainDeps = {
	mayContain: (userId: string, tenantId: string) => Promise<boolean>;
	audit: (record: AuditRecord, actor: Actor) => Promise<void>;
	emit: (input: AlertEventInput) => Promise<unknown>;
	kill: (tenantId: string, agentId: string, userId: string, reason: string, now: Date) => Promise<unknown>;
};

export const liveContainDeps: ContainDeps = {
	async mayContain(userId, tenantId) {
		const { liveContainDeps: detection } = await import("@/lib/platform/detections/contain");
		return detection.mayContain(userId, tenantId);
	},
	async audit(record, actor) {
		const { writeAuditEvent } = await import("@/lib/audit/record");
		await writeAuditEvent(record, actor);
	},
	async emit(input) {
		const { emitAlertEvent } = await import("@/lib/alerts/emit");
		return emitAlertEvent(input);
	},
	async kill(tenantId, agentId, userId, reason, now) {
		const { killAgent } = await import("@/lib/platform/agent-authorization/profiles");
		return killAgent(tenantId, agentId, userId, reason, now, { trigger: "rogue_score", automatic: true });
	},
};

const systemActor = (env: Environment): Actor => ({ actorType: "system", actorId: "ai-defense", actorEmail: getMessage().AIDR_ACTOR, organisationId: env.organisationId, databaseConfigId: env.databaseConfigId });

/** What each candidate's agent is now, read in a few bounded queries. */
export async function factsFor(env: Environment, ids: string[], settings: Pick<AiDefenseSettingsView, "exemptAgentIds">, now: Date): Promise<Map<string, AgentFacts>> {
	const tenantId = env.databaseConfigId;
	const [profiles, open, monitored, scores] = await Promise.all([
		prisma.agentAuthorizationProfile.findMany({ where: { databaseConfigId: tenantId, agentId: { in: ids } }, select: { agentId: true, killedAt: true }, take: ids.length }),
		prisma.agentContainment.findMany({ where: { databaseConfigId: tenantId, agentId: { in: ids }, status: { in: ["pending_approval", "contained"] } }, select: { agentId: true }, take: ids.length * 2 }),
		prisma.agentContainment.findMany({ where: { databaseConfigId: tenantId, agentId: { in: ids }, status: "monitored", createdAt: { gte: new Date(now.getTime() - MONITOR_EVERY_MS) } }, select: { agentId: true, createdAt: true }, take: ids.length * 2 }),
		prisma.agentRogueScore.findMany({ where: { databaseConfigId: tenantId, agentId: { in: ids } }, select: { agentId: true, acknowledgedAt: true, acknowledgedScore: true }, take: ids.length }),
	]);
	const killed = new Set(profiles.filter((p) => p.killedAt).map((p) => p.agentId));
	const opened = new Set(open.map((o) => o.agentId));
	const lastMon = new Map(monitored.map((m) => [m.agentId, m.createdAt]));
	const ack = new Map(scores.filter((s) => s.acknowledgedAt && s.acknowledgedScore !== null).map((s) => [s.agentId, { score: s.acknowledgedScore as number, at: s.acknowledgedAt as Date }]));
	const exempt = new Set(settings.exemptAgentIds);
	return new Map(ids.map((id) => [id, { exempt: exempt.has(id), killed: killed.has(id), open: opened.has(id), lastMonitoredAt: lastMon.get(id) ?? null, acknowledged: ack.get(id) ?? null }]));
}

type Suspended = { grants: { id: string; expiresAt: string | null }[]; data: string[] };

/** Suspends an agent's live grants and data authorizations under its lock, recording which. Null when it is killed. */
export async function suspendAgent(tenantId: string, agentId: string, now: Date): Promise<Suspended | null> {
	const { lockAgent } = await import("@/lib/platform/agent-authorization/lock");
	return prisma.$transaction(async (tx) => {
		await lockAgent(tx, agentId);
		const profile = await tx.agentAuthorizationProfile.findFirst({ where: { databaseConfigId: tenantId, agentId }, select: { killedAt: true } });
		if (profile?.killedAt) return null;
		const grants = await tx.agentGrant.findMany({ where: { databaseConfigId: tenantId, agentId, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }, select: { id: true, expiresAt: true }, take: 1000 });
		const data = await tx.dataAuthorization.findMany({ where: { databaseConfigId: tenantId, agentId, enabled: true }, select: { id: true }, take: 1000 });
		if (grants.length) await tx.agentGrant.updateMany({ where: { databaseConfigId: tenantId, agentId, id: { in: grants.map((g) => g.id) } }, data: { expiresAt: now } });
		if (data.length) await tx.dataAuthorization.updateMany({ where: { databaseConfigId: tenantId, agentId, id: { in: data.map((d) => d.id) } }, data: { enabled: false } });
		return { grants: grants.map((g) => ({ id: g.id, expiresAt: g.expiresAt?.toISOString() ?? null })), data: data.map((d) => d.id) };
	});
}

/**
 * Restores exactly what a containment suspended: grants still expired at the
 * moment of suspension get their old expiry back (unless that has passed),
 * data authorizations still disabled are enabled. Anything a person changed
 * since is left as they left it.
 */
export async function restoreAgent(tenantId: string, agentId: string, suspended: Suspended, suspendedAt: Date, now: Date): Promise<{ grants: number; data: number }> {
	const { lockAgent } = await import("@/lib/platform/agent-authorization/lock");
	return prisma.$transaction(async (tx) => {
		await lockAgent(tx, agentId);
		let grants = 0;
		for (const g of suspended.grants.slice(0, 1000)) {
			const before = g.expiresAt ? new Date(g.expiresAt) : null;
			if (before && before <= now) continue;
			const { count } = await tx.agentGrant.updateMany({ where: { id: g.id, databaseConfigId: tenantId, agentId, expiresAt: suspendedAt }, data: { expiresAt: before } });
			grants += count;
		}
		const { count: data } = suspended.data.length
			? await tx.dataAuthorization.updateMany({ where: { databaseConfigId: tenantId, agentId, id: { in: suspended.data.slice(0, 1000) }, enabled: false }, data: { enabled: true } })
			: { count: 0 };
		return { grants, data };
	});
}

const suspendedOf = (row: { suspendedGrants: unknown; suspendedData: string[] }): Suspended => ({
	grants: Array.isArray(row.suspendedGrants) ? (row.suspendedGrants as Suspended["grants"]).filter((g) => g && typeof g.id === "string") : [],
	data: row.suspendedData,
});

async function alertFor(env: Environment, deps: ContainDeps, kind: string, severity: "warning" | "critical", title: string, body: string, dedupe: string, attributes: Record<string, string | number | boolean>) {
	await deps
		.emit({ organisationId: env.organisationId, projectId: env.projectId, databaseConfigId: env.databaseConfigId, kind, severity, title, body, link: AID_ROGUE_PATH, dedupeKey: dedupe, attributes })
		.catch(() => undefined);
}

export type AgentRunSummary = { monitored: number; pending: number; contained: number; held: number; failed: number; skipped: number };

/**
 * Applies the decisions for these candidates in one environment. `room` is
 * how many containments this run may still take (the cap is shared with
 * external actors); more than that and none are taken: each is recorded as
 * held, with one critical alert.
 */
export async function containAgents(
	env: Environment,
	candidates: AgentCandidate[],
	settings: AiDefenseSettingsView,
	now: Date,
	room: number,
	deps: ContainDeps = liveContainDeps
): Promise<AgentRunSummary> {
	const summary: AgentRunSummary = { monitored: 0, pending: 0, contained: 0, held: 0, failed: 0, skipped: 0 };
	if (!candidates.length) return summary;
	const m = getMessage();
	const facts = await factsFor(env, candidates.map((c) => c.agentId), settings, now);
	const steps = candidates.map((c) => ({ c, step: decideAgent(c, facts.get(c.agentId) ?? { exempt: false, killed: false, open: false, lastMonitoredAt: null, acknowledged: null }, settings, now) }));
	const acting = steps.filter((s) => s.step.action === "pending" || s.step.action === "contain");
	const held = acting.length > room;
	const base = (c: AgentCandidate, mode: ContainMode) => ({
		organisationId: env.organisationId,
		projectId: env.projectId,
		databaseConfigId: env.databaseConfigId,
		agentId: c.agentId,
		agentName: c.agentName.slice(0, 100),
		mode,
		score: c.score,
		threshold: settings.agentThreshold,
		factors: c.factors as unknown as Prisma.InputJsonValue,
		detectedAt: c.detectedAt,
		actingUserId: settings.updatedByUserId,
	});
	if (held) {
		for (const { c } of acting) await prisma.agentContainment.create({ data: { ...base(c, settings.agentMode), status: "held", reason: "cap" } });
		summary.held = acting.length;
		await alertFor(env, deps, CONTAIN_HELD_ALERT, "critical", m.AIDR_HELD_TITLE(acting.length, room), m.AIDR_HELD_BODY, `aid-held:${env.databaseConfigId}:${Math.floor(now.getTime() / 600_000)}`, { agents: acting.length, cap: room });
		await deps.audit({ category: "change", action: "ai_defense.containment_held", outcome: "denied", targetType: "database_config", targetId: env.databaseConfigId, metadata: { agents: acting.length, cap: room } }, systemActor(env)).catch(() => undefined);
	}
	for (const { c, step } of steps) {
		if (step.action === "none") {
			summary.skipped += 1;
			continue;
		}
		if (step.action === "monitor") {
			await prisma.agentContainment.create({ data: { ...base(c, "monitor"), status: "monitored" } });
			summary.monitored += 1;
			continue;
		}
		if (held) continue;
		if (step.action === "pending") {
			const row = await prisma.agentContainment.create({ data: { ...base(c, "approve"), status: "pending_approval" } });
			summary.pending += 1;
			await deps.audit({ category: "change", action: "ai_defense.agent_containment_pending", outcome: "success", targetType: "agent_identity", targetId: c.agentId, metadata: { tenantId: env.databaseConfigId, containmentId: row.id, score: c.score } }, systemActor(env)).catch(() => undefined);
			await alertFor(env, deps, AGENT_PENDING_ALERT, "warning", m.AIDR_PENDING_TITLE(c.agentName.slice(0, 80), c.score), m.AIDR_PENDING_BODY, `aid-pending:${row.id}`, { score: c.score, mode: "approve" });
			continue;
		}
		// auto: the saver's authority, checked now.
		const userId = settings.updatedByUserId;
		if (!userId || !(await deps.mayContain(userId, env.databaseConfigId).catch(() => false))) {
			await prisma.agentContainment.create({ data: { ...base(c, "auto"), status: "held", reason: "authority_lapsed" } });
			summary.held += 1;
			await alertFor(env, deps, CONTAIN_HELD_ALERT, "critical", m.AIDR_AUTHORITY_TITLE(c.agentName.slice(0, 80)), m.AIDR_AUTHORITY_BODY, `aid-authority:${env.databaseConfigId}:${c.agentId}:${Math.floor(now.getTime() / 3_600_000)}`, { score: c.score });
			continue;
		}
		const done = await applyContainment(env, { ...base(c, "auto") }, settings.agentKill, userId, "system", now, deps);
		if (done) summary.contained += 1;
		else summary.failed += 1;
	}
	return summary;
}

/**
 * Suspends (and optionally kills) one agent and records it as contained.
 * Used by auto mode and by a person's approval. Never throws.
 */
export async function applyContainment(
	env: Environment,
	record: { agentId: string; agentName: string; score: number; threshold: number; detectedAt: Date; mode: ContainMode; [k: string]: unknown },
	kill: boolean,
	userId: string,
	decidedBy: "system" | "person",
	now: Date,
	deps: ContainDeps,
	existingId?: string
): Promise<boolean> {
	const m = getMessage();
	const actor: Actor = decidedBy === "person" ? { actorType: "user", actorId: userId, organisationId: env.organisationId, databaseConfigId: env.databaseConfigId } : systemActor(env);
	try {
		const suspended = await suspendAgent(env.databaseConfigId, record.agentId, now);
		if (!suspended) {
			if (existingId) await prisma.agentContainment.updateMany({ where: { id: existingId, databaseConfigId: env.databaseConfigId }, data: { status: "failed", reason: "killed" } });
			return false;
		}
		let killed = false;
		if (kill) {
			await deps.kill(env.databaseConfigId, record.agentId, userId, m.AIDR_KILL_REASON(record.score, record.threshold), now);
			killed = true;
		}
		const ttc = Math.max(0, now.getTime() - record.detectedAt.getTime());
		const data = {
			status: "contained",
			suspendedGrants: suspended.grants as unknown as Prisma.InputJsonValue,
			suspendedData: suspended.data,
			suspendedAt: now,
			killed,
			decidedBy,
			decidedByUserId: decidedBy === "person" ? userId : null,
			timeToContainMs: Math.min(ttc, 2_147_000_000),
		};
		const id = existingId
			? (await prisma.agentContainment.updateMany({ where: { id: existingId, databaseConfigId: env.databaseConfigId, status: "pending_approval" }, data })).count
				? existingId
				: null
			: (await prisma.agentContainment.create({ data: { ...(record as Prisma.AgentContainmentUncheckedCreateInput), ...data } })).id;
		if (!id) {
			// Someone else decided it first: put back what this call suspended.
			await restoreAgent(env.databaseConfigId, record.agentId, suspended, now, now);
			return false;
		}
		consoleLog(`AI Defense: agent contained in ${ttc} ms (detection to containment).`);
		await deps
			.audit(
				{ category: "change", action: "ai_defense.agent_contained", outcome: "success", targetType: "agent_identity", targetId: record.agentId, metadata: { tenantId: env.databaseConfigId, containmentId: id, score: record.score, threshold: record.threshold, grants: suspended.grants.length, dataAuthorizations: suspended.data.length, killed, decidedBy, authorisedBy: userId, timeToContainMs: ttc } },
				actor
			)
			.catch(() => undefined);
		await alertFor(env, deps, AGENT_CONTAINED_ALERT, "critical", m.AIDR_CONTAINED_TITLE(record.agentName.slice(0, 80), record.score), m.AIDR_CONTAINED_BODY(suspended.grants.length, suspended.data.length, killed), `aid-contained:${id}`, { score: record.score, grants: suspended.grants.length, killed, timeToContainMs: ttc });
		return true;
	} catch (err) {
		consoleLog(`AI Defense could not contain an agent: ${err instanceof Error ? err.name : "error"}`);
		await deps.audit({ category: "change", action: "ai_defense.agent_contained", outcome: "failed", targetType: "agent_identity", targetId: record.agentId, metadata: { tenantId: env.databaseConfigId } }, actor).catch(() => undefined);
		if (existingId) await prisma.agentContainment.updateMany({ where: { id: existingId, databaseConfigId: env.databaseConfigId, status: "pending_approval" }, data: { status: "failed", reason: "error" } }).catch(() => undefined);
		return false;
	}
}

export type OpResult = { ok: true } | { ok: false; reason: "not_found" | "conflict" | "killed" };

/** A person's decision on a containment of their environment: approve, reject or release. The route has checked who may. */
export async function actOnContainment(env: Environment, id: string, op: "approve" | "reject" | "release", userId: string, settings: AiDefenseSettingsView, now = new Date(), deps: ContainDeps = liveContainDeps): Promise<OpResult> {
	const row = await prisma.agentContainment.findFirst({ where: { id, databaseConfigId: env.databaseConfigId } });
	if (!row) return { ok: false, reason: "not_found" };
	const actor: Actor = { actorType: "user", actorId: userId, organisationId: env.organisationId, databaseConfigId: env.databaseConfigId };
	if (op === "reject") {
		const { count } = await prisma.agentContainment.updateMany({ where: { id, databaseConfigId: env.databaseConfigId, status: "pending_approval" }, data: { status: "rejected", decidedBy: "person", decidedByUserId: userId } });
		if (!count) return { ok: false, reason: "conflict" };
		await deps.audit({ category: "change", action: "ai_defense.agent_containment_rejected", outcome: "success", targetType: "agent_identity", targetId: row.agentId, metadata: { tenantId: env.databaseConfigId, containmentId: id } }, actor).catch(() => undefined);
		return { ok: true };
	}
	if (op === "approve") {
		if (row.status !== "pending_approval") return { ok: false, reason: "conflict" };
		const done = await applyContainment(env, { agentId: row.agentId, agentName: row.agentName, score: row.score, threshold: row.threshold, detectedAt: row.detectedAt, mode: "approve" }, settings.agentKill, userId, "person", now, deps, row.id);
		return done ? { ok: true } : { ok: false, reason: "conflict" };
	}
	// release
	if (row.status !== "contained" || !row.suspendedAt) return { ok: false, reason: "conflict" };
	const profile = await prisma.agentAuthorizationProfile.findFirst({ where: { databaseConfigId: env.databaseConfigId, agentId: row.agentId }, select: { killedAt: true } });
	if (profile?.killedAt) return { ok: false, reason: "killed" };
	const { count } = await prisma.agentContainment.updateMany({ where: { id, databaseConfigId: env.databaseConfigId, status: "contained" }, data: { status: "released", releasedAt: now, releasedByUserId: userId } });
	if (!count) return { ok: false, reason: "conflict" };
	const restored = await restoreAgent(env.databaseConfigId, row.agentId, suspendedOf(row), row.suspendedAt, now);
	await deps.audit({ category: "change", action: "ai_defense.agent_released", outcome: "success", targetType: "agent_identity", targetId: row.agentId, metadata: { tenantId: env.databaseConfigId, containmentId: id, grants: restored.grants, dataAuthorizations: restored.data } }, actor).catch(() => undefined);
	return { ok: true };
}

/** A person's "contain" on a scored agent: suspends its grants now with their authority (kill stays a separate, deliberate step). */
export async function containNow(env: Environment, agentId: string, userId: string, now = new Date(), deps: ContainDeps = liveContainDeps): Promise<OpResult> {
	const row = await prisma.agentRogueScore.findUnique({ where: { databaseConfigId_agentId: { databaseConfigId: env.databaseConfigId, agentId } }, select: { agentName: true, score: true, factors: true, computedAt: true } });
	if (!row) return { ok: false, reason: "not_found" };
	const open = await prisma.agentContainment.findFirst({ where: { databaseConfigId: env.databaseConfigId, agentId, status: { in: ["pending_approval", "contained"] } }, select: { id: true } });
	if (open) return { ok: false, reason: "conflict" };
	const done = await applyContainment(
		env,
		{ organisationId: env.organisationId, projectId: env.projectId, databaseConfigId: env.databaseConfigId, agentId, agentName: row.agentName, score: row.score, threshold: row.score, factors: row.factors as Prisma.InputJsonValue, detectedAt: row.computedAt, mode: "approve", actingUserId: userId },
		false,
		userId,
		"person",
		now,
		deps
	);
	return done ? { ok: true } : { ok: false, reason: "killed" };
}
