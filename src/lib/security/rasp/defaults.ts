/**
 * SHIELD: RASP environment defaults — the store (defaults-shared.ts says what
 * the defaults are and how an app follows them).
 */
import prisma from "@/lib/prisma";
import { attackModesOf, defaultsOfRow, isAutoPatchMode, isAutoPromoteMode, type AutoPatchMode, type AutoPromoteMode, type RaspDefaults, type StoredRaspDefaults } from "./defaults-shared";
import { RASP_ATTACK_TYPES, type RaspAttackType } from "./types";

export * from "./defaults-shared";

export async function getRaspDefaults(databaseConfigId: string): Promise<StoredRaspDefaults> {
	const row = await prisma.raspEnvironmentDefaults.findUnique({ where: { databaseConfigId } });
	return { defaults: defaultsOfRow(row), saved: !!row, updatedAt: row?.updatedAt.toISOString() ?? null };
}

export async function saveRaspDefaults(databaseConfigId: string, defaults: RaspDefaults, userId: string | null): Promise<{ before: RaspDefaults | null; after: RaspDefaults }> {
	const existing = await prisma.raspEnvironmentDefaults.findUnique({ where: { databaseConfigId } });
	const data = { mode: defaults.mode, attacks: defaults.attacks, iast: defaults.iast, updatedByUserId: userId };
	const row = await prisma.raspEnvironmentDefaults.upsert({ where: { databaseConfigId }, create: { databaseConfigId, ...data }, update: data });
	return { before: existing ? defaultsOfRow(existing) : null, after: defaultsOfRow(row) };
}

/** Which saved apps use their own settings, and which following apps change an attack type's mode for themselves. */
export async function raspDefaultsUsage(databaseConfigId: string, limit = 500): Promise<{ own: string[]; overrides: { app: string; attacks: RaspAttackType[] }[] }> {
	const rows = await prisma.raspSetting.findMany({ where: { databaseConfigId }, select: { app: true, followDefaults: true, attacks: true }, orderBy: { app: "asc" }, take: limit });
	const own = rows.filter((r) => !r.followDefaults).map((r) => r.app);
	const overrides = rows
		.filter((r) => r.followDefaults)
		.map((r) => ({ app: r.app, attacks: RASP_ATTACK_TYPES.filter((a) => attackModesOf(r.attacks)[a]) }))
		.filter((o) => o.attacks.length > 0);
	return { own, overrides };
}

/** Switches every app in the environment that uses its own settings to the defaults; returns which ones. */
export async function followDefaultsEverywhere(databaseConfigId: string, userId: string | null): Promise<string[]> {
	const rows = await prisma.raspSetting.findMany({ where: { databaseConfigId, followDefaults: false }, select: { app: true } });
	if (!rows.length) return [];
	await prisma.raspSetting.updateMany({ where: { databaseConfigId, followDefaults: false }, data: { followDefaults: true, updatedByUserId: userId } });
	return rows.map((r) => r.app);
}

// SHIELD: virtual patching — automatic protection (lib/security/patch-feed/auto-protect.ts).
/** The environment's automatic virtual patching mode; monitor when never saved. */
export async function getAutoPatch(databaseConfigId: string): Promise<{ mode: AutoPatchMode; updatedAt: string | null }> {
	const row = await prisma.raspEnvironmentDefaults.findUnique({ where: { databaseConfigId }, select: { autoPatch: true, updatedAt: true } });
	return { mode: isAutoPatchMode(row?.autoPatch) ? row.autoPatch : "monitor", updatedAt: row?.updatedAt.toISOString() ?? null };
}

/** Saves the mode; the environment's other defaults are left as they are (created with their defaults when none are saved). */
export async function saveAutoPatch(databaseConfigId: string, mode: AutoPatchMode, userId: string | null): Promise<{ before: AutoPatchMode; after: AutoPatchMode }> {
	const before = (await getAutoPatch(databaseConfigId)).mode;
	await prisma.raspEnvironmentDefaults.upsert({
		where: { databaseConfigId },
		create: { databaseConfigId, autoPatch: mode, updatedByUserId: userId },
		update: { autoPatch: mode, updatedByUserId: userId },
	});
	return { before, after: mode };
}

// SHIELD: virtual patching — automatic promotion (lib/security/patch-feed/promote.ts). Opt-in: off when never saved.
export async function getAutoPromote(databaseConfigId: string): Promise<{ mode: AutoPromoteMode; updatedAt: string | null }> {
	const row = await prisma.raspEnvironmentDefaults.findUnique({ where: { databaseConfigId }, select: { autoPromote: true, updatedAt: true } });
	return { mode: isAutoPromoteMode(row?.autoPromote) ? row.autoPromote : "off", updatedAt: row?.updatedAt.toISOString() ?? null };
}

/** Saves the promotion mode; the environment's other defaults are left as they are. */
export async function saveAutoPromote(databaseConfigId: string, mode: AutoPromoteMode, userId: string | null): Promise<{ before: AutoPromoteMode; after: AutoPromoteMode }> {
	const before = (await getAutoPromote(databaseConfigId)).mode;
	await prisma.raspEnvironmentDefaults.upsert({
		where: { databaseConfigId },
		create: { databaseConfigId, autoPromote: mode, updatedByUserId: userId },
		update: { autoPromote: mode, updatedByUserId: userId },
	});
	return { before, after: mode };
}
