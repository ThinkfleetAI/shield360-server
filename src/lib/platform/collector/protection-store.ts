import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { DEFAULT_CANARY, storedCanary, storedCollectorRules, type ProtectionSettings } from "@/lib/platform/collector/protection";

// SHIELD: collector protection — one row per environment in Postgres. Read by
// the settings route, the device policy and the ingest alerts; written only by
// the settings route, which checks the settings (protection.ts) and the caller.

export type StoredProtection = ProtectionSettings & { updatedAt: string | null };

/** The environment's settings, or the defaults (no rules, decoys off). */
export async function getProtection(databaseConfigId: string): Promise<StoredProtection> {
	const row = await prisma.collectorProtection.findUnique({ where: { databaseConfigId } });
	if (!row) return { rules: [], canary: { ...DEFAULT_CANARY }, updatedAt: null };
	return { rules: storedCollectorRules(row.rules), canary: storedCanary(row.canaryEnabled, row.canaryLocations), updatedAt: row.updatedAt.toISOString() };
}

/** Saves the settings; returns them before and after, for the audit record. */
export async function saveProtection(databaseConfigId: string, next: ProtectionSettings, userId: string | null): Promise<{ before: ProtectionSettings; after: ProtectionSettings }> {
	const { rules, canary } = await getProtection(databaseConfigId);
	const data = {
		rules: next.rules as unknown as Prisma.InputJsonValue,
		canaryEnabled: next.canary.enabled,
		canaryLocations: { presets: next.canary.presets, envPaths: next.canary.envPaths } as Prisma.InputJsonValue,
		updatedByUserId: userId,
	};
	await prisma.collectorProtection.upsert({ where: { databaseConfigId }, create: { databaseConfigId, ...data }, update: data });
	return { before: { rules, canary }, after: next };
}
