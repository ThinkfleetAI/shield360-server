import prisma from "@/lib/prisma";

// SHIELD: Investigate an issue — the environment's app names, for the plan to
// match a question against. From Postgres first (error groups and behavior
// findings name their apps), then, for a role that may read telemetry, the
// trace list of the last day: one bounded read, kept for five minutes per
// environment.

const TTL_MS = 5 * 60_000;
const MAX_APPS = 200;
const cache = new Map<string, { at: number; apps: string[] }>();

export const clearKnownAppsCache = () => cache.clear();

export async function knownApps(organisationId: string, databaseConfigId: string, canReadTraces: boolean, now = Date.now()): Promise<string[]> {
	const key = `${databaseConfigId}:${canReadTraces ? 1 : 0}`;
	const hit = cache.get(key);
	if (hit && now - hit.at < TTL_MS) return hit.apps;
	const [issues, findings] = await Promise.all([
		prisma.errorIssue.findMany({ where: { organisationId, databaseConfigId }, distinct: ["service"], select: { service: true }, take: MAX_APPS }).catch(() => []),
		prisma.behaviorFinding.findMany({ where: { organisationId, databaseConfigId }, distinct: ["entity"], select: { entity: true }, take: MAX_APPS }).catch(() => []),
	]);
	const names = new Set<string>([...issues.map((r) => r.service), ...findings.map((r) => r.entity)].filter((n): n is string => typeof n === "string" && !!n.trim()));
	if (canReadTraces) {
		try {
			const { servicesOverview } = await import("@/lib/apm/read");
			for (const s of (await servicesOverview(databaseConfigId, "24h", new Date(now))).services) if (s.service) names.add(s.service);
		} catch {
			// No traces yet, or ClickHouse is busy: the stored names still help.
		}
	}
	const apps = [...names].sort().slice(0, MAX_APPS);
	cache.set(key, { at: now, apps });
	return apps;
}
