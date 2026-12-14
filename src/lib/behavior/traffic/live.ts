import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { isOverload } from "@/lib/behavior/io";
import { learnEnvironment, type Env, type LearnDeps, type RecordedAnomaly } from "@/lib/behavior/traffic/learn";
import { notifySubscribers, protectAnomalies, PROTECT_TRIGGER, type ProtectDeps } from "@/lib/behavior/traffic/protect";
import { READ_LIMITS, READ_SETTINGS } from "@/lib/behavior/traffic/sql";
import { claimLearning, getAutoAct, liveLearnStore, recordProtect, releaseLearning } from "@/lib/behavior/traffic/store";
import type { RuleForDecision } from "@/lib/platform/response-rules/decide";

// SHIELD: behavior learning — the live run over every environment and the
// live protect hook. Called by the behavior engine's scheduled route after
// its own run, so it adds no scheduler of its own.

export const TRAFFIC_RUN_LIMITS = {
	/** The run stops starting environments after this long. */
	timeBudgetMs: 2 * 60_000,
	/** One environment is abandoned after this long. */
	environmentTimeoutMs: 45_000,
	environmentsPerRun: 300,
} as const;

let running = false;
let resumeAfter: string | null = null;

export const liveProtectDeps: ProtectDeps = {
	async rules(databaseConfigId) {
		const { getRuleSet } = await import("@/lib/security/rules/store");
		return (await getRuleSet(databaseConfigId)).set.rules;
	},
	autoAct: getAutoAct,
	async guard(env, now) {
		const { guardFor } = await import("@/lib/platform/response-rules/store");
		return guardFor(env, now);
	},
	async lastActionAt(databaseConfigId, ruleId, target) {
		const row = await prisma.responseAction.findFirst({ where: { databaseConfigId, ruleId, target }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
		return row?.createdAt ?? null;
	},
	act: writeResponseAction,
	async record(databaseConfigId, anomalyId, record, blocked) {
		await recordProtect(databaseConfigId, anomalyId, record, blocked ? "blocked" : undefined);
	},
};

/**
 * One response action on the shared block path: the same table, TTL, undo,
 * audit trail and Edge delivery as a response rule's. `decidedBy: "person"`
 * for the view's block button.
 */
export async function writeResponseAction(
	env: Env,
	rule: RuleForDecision,
	target: string,
	observed: number,
	outcome: string,
	action: string,
	reason: string | null,
	decidedBy: "rule" | "person",
	now: Date,
	summary: Record<string, number>,
	userId: string | null = null
): Promise<string> {
	const active = outcome === "blocked" || outcome === "challenged";
	const row = await prisma.responseAction.create({
		data: {
			organisationId: env.organisationId,
			projectId: env.projectId,
			databaseConfigId: env.databaseConfigId,
			ruleId: rule.id,
			ruleName: rule.name,
			targetKind: "client_ip",
			target,
			trigger: PROTECT_TRIGGER,
			observed,
			threshold: rule.threshold,
			windowSeconds: rule.windowSeconds,
			summary,
			intended: action,
			ttlMinutes: rule.blockTtlMinutes,
			mode: rule.mode,
			outcome,
			reason,
			decidedBy,
			decidedByUserId: userId,
			expiresAt: active ? new Date(now.getTime() + rule.blockTtlMinutes * 60_000) : null,
		},
		select: { id: true },
	});
	if (active) {
		const { invalidateDelivery } = await import("@/lib/platform/response-rules/delivery-cache");
		invalidateDelivery(env.databaseConfigId);
	}
	if (decidedBy === "rule") {
		const { writeAuditEvent } = await import("@/lib/audit/record");
		await writeAuditEvent(
			{
				category: "change",
				action: `behavior.protect.${outcome}`,
				outcome: "success",
				targetType: "response_action",
				targetId: row.id,
				metadata: { ruleId: rule.id, databaseConfigId: env.databaseConfigId, projectId: env.projectId, target, action, mode: rule.mode, reason: reason ?? undefined, confidence: observed, expiresInMinutes: active ? rule.blockTtlMinutes : undefined },
			},
			{ actorType: "system", organisationId: env.organisationId }
		).catch(() => undefined);
	}
	return row.id;
}

async function onAnomalies(env: Env, anomalies: RecordedAnomaly[]) {
	await protectAnomalies(env, anomalies, liveProtectDeps).catch(() => undefined);
	await notifySubscribers(env, anomalies);
}

function withTimeout<T>(work: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			controller.abort(new Error("timeout"));
			reject(new Error("timeout"));
		}, ms);
	});
	return Promise.race([work(controller.signal), timeout]).finally(() => {
		clearTimeout(timer);
		controller.abort();
	});
}

export type TrafficRunSummary = { skipped?: "running"; environments: number; learned: number; anomalies: number; failed: number; outOfTime: boolean };

/**
 * Every environment whose organisation has the behavior engine on and holds
 * Observability, one after another within the time budget, starting after
 * the last one the previous run reached. Never throws.
 */
export async function runTrafficLearning(now: () => number = Date.now): Promise<TrafficRunSummary> {
	const summary: TrafficRunSummary = { environments: 0, learned: 0, anomalies: 0, failed: 0, outOfTime: false };
	if (running) return { ...summary, skipped: "running" };
	running = true;
	try {
		const started = now();
		const rows = await prisma.databaseConfig.findMany({ where: { projectId: { not: null } }, select: { id: true, projectId: true, project: { select: { organisationId: true } } } });
		const envs: Env[] = rows
			.map((r) => ({ databaseConfigId: r.id, projectId: r.projectId ?? "", organisationId: r.project?.organisationId ?? "" }))
			.filter((e) => isValidTenantId(e.databaseConfigId) && e.projectId && e.organisationId)
			.sort((a, b) => a.databaseConfigId.localeCompare(b.databaseConfigId));
		summary.environments = envs.length;
		if (!envs.length) return summary;
		const at = resumeAfter ? Math.max(0, envs.findIndex((e) => e.databaseConfigId > resumeAfter!)) : 0;
		const ordered = [...envs.slice(at), ...envs.slice(0, at)].slice(0, TRAFFIC_RUN_LIMITS.environmentsPerRun);
		const { settingsByOrganisation } = await import("@/lib/behavior/store");
		const settings = await settingsByOrganisation(Array.from(new Set(envs.map((e) => e.organisationId))));
		const { moduleJobGate } = await import("@/lib/modules/jobs");
		const gate = moduleJobGate("observability");
		const allowed = new Map<string, Promise<boolean>>();
		const { liveTenantIO } = await import("@/lib/behavior/clickhouse");
		for (const env of ordered) {
			if (now() - started >= TRAFFIC_RUN_LIMITS.timeBudgetMs) {
				summary.outOfTime = true;
				break;
			}
			resumeAfter = env.databaseConfigId;
			if (!settings.get(env.organisationId)?.enabled) continue;
			if (!allowed.has(env.organisationId)) allowed.set(env.organisationId, gate.allows(env.organisationId).catch(() => true));
			if (!(await allowed.get(env.organisationId))) continue;
			if (!(await claimLearning(env.databaseConfigId, now()))) continue;
			try {
				const outcome = await withTimeout(async (signal) => {
					const io = await liveTenantIO(env.databaseConfigId, signal, READ_LIMITS.queriesPerRun, READ_SETTINGS);
					const deps: LearnDeps = { store: liveLearnStore, io, onAnomalies, clock: now };
					return learnEnvironment(env, deps);
				}, TRAFFIC_RUN_LIMITS.environmentTimeoutMs);
				if (outcome.status === "ok") summary.learned++;
				summary.anomalies += outcome.anomalies;
			} catch (err) {
				summary.failed++;
				await releaseLearning(env.databaseConfigId);
				// The kind only: a driver message can carry a host or a query.
				consoleLog(`Behavior learning: skipped ${env.databaseConfigId} this run (${isOverload(err) ? "overload" : err instanceof Error && err.message === "timeout" ? "timeout" : "error"})`);
			}
		}
		return summary;
	} finally {
		running = false;
	}
}
