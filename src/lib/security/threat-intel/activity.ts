import prisma from "@/lib/prisma";
import type { Environment } from "@/lib/platform/response-rules/store";
import { listMatches } from "./store";
import { isInvolvedKind, THREAT_INTEL_ALERT_KIND, type MatchActivity, type MatchView, type ThreatIntelActivity } from "./shared";

// SHIELD: threat intel outcome-first — "Seen in your traffic": the
// environment's indicator matches of the last 30 days, each joined to the
// detection it raised (an alert of kind threat_intel.match, whose attributes
// name the match, what was involved and how many were blocked). Two indexed
// Postgres reads of rows the match pass already wrote, never a read of raw
// spans, cached briefly per environment. Every read names the organisation
// and environment the route resolved for the caller.

const DAY_MS = 86_400_000;
const WINDOW_DAYS = 30;
/** Detections read to join matches to; a match without one in it just has no detail link. */
const ALERTS_READ = 1000;
export const ACTIVITY_CACHE_MS = 30_000;
const CACHE_LIMIT = 500;

type Cached = { at: number; value: ThreatIntelActivity };
const cache = new Map<string, Cached>();

/** For tests, and after a change that should show at once. */
export function clearThreatIntelActivityCache(databaseConfigId?: string) {
	if (!databaseConfigId) return cache.clear();
	cache.forEach((_, key) => {
		if (key.endsWith(`|${databaseConfigId}`)) cache.delete(key);
	});
}

type AlertRow = { id: string; attributes: unknown; lastSeenAt: Date };

/** A match with what its detection says. Pure. */
export function withDetection(match: MatchView, alert: AlertRow | undefined): MatchActivity {
	const a = alert && alert.attributes && typeof alert.attributes === "object" && !Array.isArray(alert.attributes) ? (alert.attributes as Record<string, unknown>) : {};
	const involved = typeof a.involved === "string" && a.involved ? a.involved : null;
	const seen = typeof a.seen === "number" ? a.seen : null;
	const blocked = typeof a.blocked === "number" ? a.blocked : null;
	return {
		...match,
		alertId: alert?.id ?? null,
		involved,
		involvedKind: involved && isInvolvedKind(a.involvedKind) ? a.involvedKind : null,
		blocked: blocked === null || seen === null || seen <= 0 ? null : blocked >= seen,
	};
}

async function read(env: Environment, now: Date): Promise<ThreatIntelActivity> {
	const since = (days: number) => new Date(now.getTime() - days * DAY_MS);
	const live = { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] };
	const [matches, day, week, month, indicatorsChecked, feedsOn, alerts] = await Promise.all([
		listMatches(env.databaseConfigId, WINDOW_DAYS, now),
		prisma.threatIntelMatch.count({ where: { databaseConfigId: env.databaseConfigId, lastAt: { gte: since(1) } } }),
		prisma.threatIntelMatch.count({ where: { databaseConfigId: env.databaseConfigId, lastAt: { gte: since(7) } } }),
		prisma.threatIntelMatch.count({ where: { databaseConfigId: env.databaseConfigId, lastAt: { gte: since(WINDOW_DAYS) } } }),
		prisma.threatIntelIndicator.count({ where: { databaseConfigId: env.databaseConfigId, AND: [live, { OR: [{ feedId: null }, { feed: { enabled: true } }] }] } }),
		prisma.threatIntelFeed.count({ where: { databaseConfigId: env.databaseConfigId, enabled: true } }),
		prisma.alertEvent.findMany({
			where: { organisationId: env.organisationId, projectId: env.projectId, databaseConfigId: env.databaseConfigId, kind: THREAT_INTEL_ALERT_KIND, firedAt: { gte: since(WINDOW_DAYS + 1) } },
			select: { id: true, attributes: true, lastSeenAt: true },
			orderBy: { firedAt: "desc" },
			take: ALERTS_READ,
		}) as Promise<AlertRow[]>,
	]);
	// The newest detection of each match.
	const byMatch = new Map<string, AlertRow>();
	for (const alert of alerts) {
		const attrs = alert.attributes && typeof alert.attributes === "object" ? (alert.attributes as Record<string, unknown>) : {};
		const id = typeof attrs.matchId === "string" ? attrs.matchId : "";
		const prior = byMatch.get(id);
		if (id && (!prior || alert.lastSeenAt > prior.lastSeenAt)) byMatch.set(id, alert);
	}
	return {
		counts: { day, week, month },
		items: matches.map((match) => withDetection(match, byMatch.get(match.id))),
		indicatorsChecked,
		feedsOn,
		generatedAt: now.toISOString(),
	};
}

/** The environment's matches of the last 30 days with their detections, cached for ACTIVITY_CACHE_MS. */
export async function threatIntelActivity(env: Environment, now = new Date()): Promise<ThreatIntelActivity> {
	const key = `${env.organisationId}|${env.databaseConfigId}`;
	const hit = cache.get(key);
	if (hit && now.getTime() - hit.at < ACTIVITY_CACHE_MS) return hit.value;
	const value = await read(env, now);
	if (cache.size >= CACHE_LIMIT) cache.clear();
	cache.set(key, { at: now.getTime(), value });
	return value;
}
