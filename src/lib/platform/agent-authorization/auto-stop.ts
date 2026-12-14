import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import { AuthorizationError, killAgent } from "./profiles";

// SHIELD: automatic stop. An enrolled agent's owner can have the kill switch
// pulled by itself when the agent's allowed model calls cost more than an
// amount within a window (a runaway loop or a stolen key), or when it is
// refused too often within 10 minutes (an agent probing beyond its
// permissions). Checked as decisions are recorded; the stop is the kill
// switch itself, recorded with its trigger and no person as its actor.

export const AUTO_STOP_ACTOR = "shield360:auto-stop";
export const REFUSAL_WINDOW_MINUTES = 10;
export const AUTO_STOP_LIMITS = { spendUsd: 1_000_000, minutes: 1440, refusalsMin: 3, refusalsMax: 10_000 } as const;

export type AutoStopSettings = { spendUsd: number | null; spendMinutes: number; refusals: number | null; onDrift: boolean };

/** Settings from a request body; throws an AuthorizationError when malformed. */
export function parseAutoStop(body: unknown): AutoStopSettings {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new AuthorizationError(m.MALFORMED_INPUTS);
	const b = body as Record<string, unknown>;
	const spendUsd = b.spendUsd ?? null;
	const spendMinutes = b.spendMinutes ?? 60;
	const refusals = b.refusals ?? null;
	const onDrift = b.onDrift ?? false;
	if (typeof onDrift !== "boolean") throw new AuthorizationError(m.MALFORMED_INPUTS);
	if (spendUsd !== null && (typeof spendUsd !== "number" || !Number.isFinite(spendUsd) || spendUsd <= 0 || spendUsd > AUTO_STOP_LIMITS.spendUsd)) throw new AuthorizationError(m.AGENT_AUTO_STOP_SPEND_INVALID);
	if (typeof spendMinutes !== "number" || !Number.isInteger(spendMinutes) || spendMinutes < 1 || spendMinutes > AUTO_STOP_LIMITS.minutes) throw new AuthorizationError(m.AGENT_AUTO_STOP_SPEND_INVALID);
	if (refusals !== null && (typeof refusals !== "number" || !Number.isInteger(refusals) || refusals < AUTO_STOP_LIMITS.refusalsMin || refusals > AUTO_STOP_LIMITS.refusalsMax)) throw new AuthorizationError(m.AGENT_AUTO_STOP_REFUSALS_INVALID);
	return { spendUsd: spendUsd === null ? null : Math.round(spendUsd * 100) / 100, spendMinutes, refusals, onDrift };
}

export async function getAutoStop(tenantId: string, agentId: string): Promise<AutoStopSettings | null> {
	const p = await prisma.agentAuthorizationProfile.findFirst({ where: { agentId, databaseConfigId: tenantId }, select: { autoStopSpendUsd: true, autoStopSpendMinutes: true, autoStopRefusals: true, autoStopOnDrift: true } });
	return p ? { spendUsd: p.autoStopSpendUsd, spendMinutes: p.autoStopSpendMinutes, refusals: p.autoStopRefusals, onDrift: p.autoStopOnDrift } : null;
}

/** Saves the agent's rules. Only an enrolled agent has them. */
export async function setAutoStop(tenantId: string, agentId: string, userId: string, body: unknown): Promise<AutoStopSettings> {
	const settings = parseAutoStop(body);
	const { count } = await prisma.agentAuthorizationProfile.updateMany({
		where: { agentId, databaseConfigId: tenantId },
		data: { autoStopSpendUsd: settings.spendUsd, autoStopSpendMinutes: settings.spendMinutes, autoStopRefusals: settings.refusals, autoStopOnDrift: settings.onDrift, updatedByUserId: userId },
	});
	if (!count) throw new AuthorizationError(getMessage().AGENT_AUTO_STOP_NOT_ENROLLED, 409);
	cache.delete(agentId);
	return settings;
}

const CACHE_MS = 60_000;
const cache = new Map<string, { settings: AutoStopSettings | null; at: number }>();

async function settingsCached(tenantId: string, agentId: string, now: number): Promise<AutoStopSettings | null> {
	const hit = cache.get(agentId);
	if (hit && now - hit.at < CACHE_MS) return hit.settings;
	const p = await prisma.agentAuthorizationProfile.findFirst({
		where: { agentId, databaseConfigId: tenantId, killedAt: null },
		select: { autoStopSpendUsd: true, autoStopSpendMinutes: true, autoStopRefusals: true, autoStopOnDrift: true },
	});
	const settings =
		p && (p.autoStopSpendUsd || p.autoStopRefusals || p.autoStopOnDrift) ? { spendUsd: p.autoStopSpendUsd, spendMinutes: p.autoStopSpendMinutes, refusals: p.autoStopRefusals, onDrift: p.autoStopOnDrift } : null;
	if (cache.size > 5000) cache.clear();
	cache.set(agentId, { settings, at: now });
	return settings;
}

type Stop = (tenantId: string, agentId: string, reason: string, trigger: "spend_burn" | "refusal_burst" | "drift", now: Date) => Promise<void>;

const liveStop: Stop = async (tenantId, agentId, reason, trigger, now) => {
	// Read again, uncached: a stop already pulled is not pulled twice.
	const live = await prisma.agentAuthorizationProfile.findFirst({ where: { agentId, databaseConfigId: tenantId, killedAt: null }, select: { id: true } });
	if (!live) return;
	cache.delete(agentId);
	await killAgent(tenantId, agentId, AUTO_STOP_ACTOR, reason, now, { trigger, automatic: true });
};

/**
 * Called after a decision is written; never throws and never delays it.
 * Answers the trigger that stopped the agent, or null.
 */
export async function checkAutoStop(
	agent: { id: string; tenantId: string },
	decision: { dimension: string; outcome: string; costUsd: number },
	now = new Date(),
	stop: Stop = liveStop
): Promise<"spend_burn" | "refusal_burst" | null> {
	try {
		const settings = await settingsCached(agent.tenantId, agent.id, now.getTime());
		if (!settings) return null;
		const m = getMessage();
		if (settings.spendUsd && decision.outcome === "allow" && decision.dimension === "model" && decision.costUsd > 0) {
			const since = new Date(now.getTime() - settings.spendMinutes * 60_000);
			const sum = await prisma.agentAuthorizationDecision.aggregate({
				where: { databaseConfigId: agent.tenantId, agentId: agent.id, outcome: "allow", dimension: "model", createdAt: { gte: since } },
				_sum: { costUsd: true },
			});
			const spent = sum._sum.costUsd ?? 0;
			if (spent > settings.spendUsd) {
				await stop(agent.tenantId, agent.id, m.AGENT_AUTO_STOP_SPEND_REASON(spent.toFixed(2), settings.spendUsd, settings.spendMinutes), "spend_burn", now);
				return "spend_burn";
			}
		}
		if (settings.refusals && decision.outcome === "deny") {
			const since = new Date(now.getTime() - REFUSAL_WINDOW_MINUTES * 60_000);
			const refused = await prisma.agentAuthorizationDecision.count({
				where: { databaseConfigId: agent.tenantId, agentId: agent.id, outcome: "deny", createdAt: { gte: since }, NOT: { point: "simulate" } },
			});
			if (refused >= settings.refusals) {
				await stop(agent.tenantId, agent.id, m.AGENT_AUTO_STOP_REFUSALS_REASON(refused, REFUSAL_WINDOW_MINUTES), "refusal_burst", now);
				return "refusal_burst";
			}
		}
		return null;
	} catch (err) {
		consoleLog(`Automatic stop check failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return null;
	}
}

/**
 * SHIELD: automatic stop on Blueprint drift — called when an allowed decision
 * used something the agent's approved Blueprint does not include. Never throws.
 */
export async function stopOnDrift(agent: { id: string; tenantId: string }, dimension: string, target: string, now = new Date(), stop: Stop = liveStop): Promise<boolean> {
	try {
		const settings = await settingsCached(agent.tenantId, agent.id, now.getTime());
		if (!settings?.onDrift) return false;
		await stop(agent.tenantId, agent.id, getMessage().AGENT_AUTO_STOP_DRIFT_REASON(dimension, target.slice(0, 200)), "drift", now);
		return true;
	} catch (err) {
		consoleLog(`Automatic stop on drift failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return false;
	}
}
