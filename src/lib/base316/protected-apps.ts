import prisma from "@/lib/prisma";
import { usesBase316 } from "@/lib/base316/config";
import { organisationIdOf, usagePeriod } from "@/lib/base316/fair-use";
import type { ProtectedAppSource } from "@/lib/billing/protected-apps";
import { consoleLog } from "@/utils/log";

// SHIELD: four-pillar billing (SaaS) — protected apps per organization and
// calendar month (UTC), for the Security add-on: an app or service with an
// Edge route or a RASP SDK reporting in the month. Counted by name (trimmed,
// lower-cased), so replicas, pods and Edge instances of one app are one app.
// One protected_app_months row per app and month; this pod remembers what it
// wrote, so a config poll costs a database write once a month per app.

const CONFIG_CACHE_MS = 5 * 60_000;
const MAX_REMEMBERED = 50_000;
const MAX_NAME = 256;

const configOrganisation = new Map<string, { organisationId: string | null; at: number }>();
const written = new Set<string>();

export const appKeyOf = (name: string) => name.trim().toLowerCase().slice(0, MAX_NAME);

async function organisationOfConfig(databaseConfigId: string): Promise<string | null> {
	const hit = configOrganisation.get(databaseConfigId);
	if (hit && Date.now() - hit.at < CONFIG_CACHE_MS) return hit.organisationId;
	const config = await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId }, select: { projectId: true } });
	const organisationId = config?.projectId ? await organisationIdOf(config.projectId) : null;
	configOrganisation.set(databaseConfigId, { organisationId, at: Date.now() });
	return organisationId;
}

/** Counts the apps as protected this month. Never throws. */
export async function recordProtectedApps(databaseConfigId: string, apps: readonly string[], source: ProtectedAppSource, now = new Date()): Promise<number> {
	if (!usesBase316()) return 0;
	try {
		const organisationId = await organisationOfConfig(databaseConfigId);
		if (!organisationId) return 0;
		const month = usagePeriod(now);
		const fresh = new Map<string, string>();
		for (const raw of apps) {
			const name = typeof raw === "string" ? raw.trim().slice(0, MAX_NAME) : "";
			const appKey = name ? appKeyOf(name) : "";
			if (!appKey || written.has(`${organisationId}:${month}:${appKey}`)) continue;
			fresh.set(appKey, name);
		}
		if (!fresh.size) return 0;
		const { count } = await prisma.protectedAppMonth.createMany({
			data: Array.from(fresh.entries()).map(([appKey, name]) => ({ organisationId, month, appKey, name, source })),
			skipDuplicates: true,
		});
		if (written.size > MAX_REMEMBERED) written.clear();
		for (const appKey of Array.from(fresh.keys())) written.add(`${organisationId}:${month}:${appKey}`);
		return count;
	} catch (err) {
		consoleLog(`Protected apps were not counted: ${err instanceof Error ? err.name : "error"}`);
		return 0;
	}
}

/** The organization's protected apps this month, in the order first seen. */
export async function protectedAppsThisMonth(organisationId: string, now = new Date()): Promise<{ name: string; source: string; firstSeenAt: Date }[]> {
	return prisma.protectedAppMonth.findMany({
		where: { organisationId, month: usagePeriod(now) },
		select: { name: true, source: true, firstSeenAt: true },
		orderBy: { firstSeenAt: "asc" },
		take: 10_000,
	});
}

/** Tests only. */
export function resetProtectedAppState() {
	configOrganisation.clear();
	written.clear();
}
