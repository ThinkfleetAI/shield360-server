// SHIELD: licensing — the rows licensing keeps in Postgres.
//
// Loaded lazily: withAudit imports licensing on every change, and a SaaS
// deployment (where licensing is off) should never touch these tables.

import { DEMO_COLLEAGUE_ID_PREFIX } from "@/lib/demo/config";
import { FIXED_ACCESS_ROLE_KEYS } from "@/lib/rbac/catalog";

const SINGLETON = "singleton";
const db = async () => (await import("@/lib/prisma")).default;

export type StoredLicense = { token: string; licenseId: string; uploadedByUserId: string | null; uploadedAt: Date };

export async function readStoredLicense(): Promise<StoredLicense | null> {
	const prisma = await db();
	const row = await prisma.platformLicense.findUnique({ where: { id: SINGLETON } });
	return row
		? { token: row.token, licenseId: row.licenseId, uploadedByUserId: row.uploadedByUserId, uploadedAt: row.uploadedAt }
		: null;
}

export async function saveStoredLicense(input: { token: string; licenseId: string; uploadedByUserId?: string | null }) {
	const prisma = await db();
	const data = {
		token: input.token,
		licenseId: input.licenseId,
		uploadedByUserId: input.uploadedByUserId ?? null,
		uploadedAt: new Date(),
	};
	await prisma.platformLicense.upsert({ where: { id: SINGLETON }, create: { id: SINGLETON, ...data }, update: data });
}

/** Removes the uploaded licence. True when there was one. */
export async function deleteStoredLicense(): Promise<boolean> {
	const prisma = await db();
	const { count } = await prisma.platformLicense.deleteMany({ where: { id: SINGLETON } });
	return count > 0;
}

// SHIELD: product modules — add-on licences uploaded in Settings → Licence,
// one row per licence id. They stack onto the base licence (modules.ts).

export type StoredAddOn = { token: string; licenseId: string; uploadedByUserId: string | null; uploadedAt: Date };

export async function readStoredAddOns(): Promise<StoredAddOn[]> {
	const prisma = await db();
	const rows = await prisma.platformLicenseAddOn.findMany({ orderBy: { uploadedAt: "asc" }, take: 50 });
	return rows.map((row) => ({ token: row.token, licenseId: row.licenseId, uploadedByUserId: row.uploadedByUserId, uploadedAt: row.uploadedAt }));
}

/** Saves an add-on, replacing one uploaded before under the same licence id. */
export async function saveStoredAddOn(input: { token: string; licenseId: string; uploadedByUserId?: string | null }) {
	const prisma = await db();
	const data = { token: input.token, uploadedByUserId: input.uploadedByUserId ?? null, uploadedAt: new Date() };
	await prisma.platformLicenseAddOn.upsert({
		where: { licenseId: input.licenseId },
		create: { licenseId: input.licenseId, ...data },
		update: data,
	});
}

/** Removes one uploaded add-on. True when there was one. */
export async function deleteStoredAddOn(licenseId: string): Promise<boolean> {
	const prisma = await db();
	const { count } = await prisma.platformLicenseAddOn.deleteMany({ where: { licenseId } });
	return count > 0;
}

// SHIELD: licensing — the newest signed revocation list this install was
// given (uploaded, or fetched when online refresh is on), and the last online
// check. One row; the list in it only ever moves to a higher sequence.

export type StoredRevocations = {
	token: string | null;
	sequence: number | null;
	source: "upload" | "online" | null;
	updatedAt: Date | null;
	refreshedAt: Date | null;
	refreshError: string | null;
};

export async function readStoredRevocations(): Promise<StoredRevocations | null> {
	const prisma = await db();
	const row = await prisma.platformLicenseRevocations.findUnique({ where: { id: SINGLETON } });
	if (!row) return null;
	return {
		token: row.token,
		sequence: row.sequence === null ? null : Number(row.sequence),
		source: row.source === "upload" || row.source === "online" ? row.source : null,
		updatedAt: row.updatedAt,
		refreshedAt: row.refreshedAt,
		refreshError: row.refreshError,
	};
}

async function ensureRevocationsRow() {
	const prisma = await db();
	const existing = await prisma.platformLicenseRevocations.findUnique({ where: { id: SINGLETON }, select: { id: true } });
	if (!existing) await prisma.platformLicenseRevocations.create({ data: { id: SINGLETON } }).catch(() => undefined); // another pod first
	return prisma;
}

/**
 * Saves a verified list when its sequence is higher than the stored one's.
 * Only a row with a lower (or no) sequence is written, so two pods racing, or
 * a replayed old list, never move it backwards. True when it was saved.
 */
export async function saveStoredRevocations(input: {
	token: string;
	sequence: number;
	source: "upload" | "online";
	updatedByUserId?: string | null;
	now?: Date;
}): Promise<boolean> {
	const prisma = await ensureRevocationsRow();
	const { count } = await prisma.platformLicenseRevocations.updateMany({
		where: { id: SINGLETON, OR: [{ sequence: null }, { sequence: { lt: BigInt(input.sequence) } }] },
		data: {
			token: input.token,
			sequence: BigInt(input.sequence),
			source: input.source,
			updatedByUserId: input.updatedByUserId ?? null,
			updatedAt: input.now ?? new Date(),
		},
	});
	return count > 0;
}

/** Records an online check: when, and the problem it found (null when none). */
export async function recordRevocationRefresh(now: Date, error: string | null): Promise<void> {
	const prisma = await ensureRevocationsRow();
	await prisma.platformLicenseRevocations.updateMany({ where: { id: SINGLETON }, data: { refreshedAt: now, refreshError: error } });
}

export type PlatformLicenseState ={ firstStartedWithoutLicenseAt: Date | null; firstLicensedAt: Date | null };

export async function readPlatformState(): Promise<PlatformLicenseState> {
	const prisma = await db();
	const row = await prisma.platformState.findUnique({ where: { id: SINGLETON } });
	return {
		firstStartedWithoutLicenseAt: row?.firstStartedWithoutLicenseAt ?? null,
		firstLicensedAt: row?.firstLicensedAt ?? null,
	};
}

/**
 * Fills one of the set-once timestamps with `now` when it is still empty, and
 * returns whichever value ended up stored. Only an empty column is written,
 * so two pods racing agree on the first value and a restart never resets it.
 */
async function setOnce(field: "firstStartedWithoutLicenseAt" | "firstLicensedAt", now: Date): Promise<Date> {
	const prisma = await db();
	const existing = await prisma.platformState.findUnique({ where: { id: SINGLETON } });
	if (existing?.[field]) return existing[field] as Date;
	if (existing) {
		await prisma.platformState.updateMany({ where: { id: SINGLETON, [field]: null }, data: { [field]: now } });
	} else {
		await prisma.platformState
			.create({ data: { id: SINGLETON, [field]: now } })
			.catch(() => undefined); // another pod created the row first
		await prisma.platformState.updateMany({ where: { id: SINGLETON, [field]: null }, data: { [field]: now } });
	}
	const row = await prisma.platformState.findUnique({ where: { id: SINGLETON } });
	return (row?.[field] as Date | null | undefined) ?? now;
}

/**
 * SHIELD: licensing — this install's deployment id: SHIELD360_DEPLOYMENT_ID
 * when set, else the one generated on first start and kept in platform_state.
 * Generated once and never changed, also when two pods race: only an empty
 * column is written, and everyone reads back what was stored. The customer
 * sends it to Shield360, whose licence for it verifies on this install only.
 */
export async function deploymentIdOf(env: Record<string, string | undefined> = process.env): Promise<string> {
	const configured = (env.SHIELD360_DEPLOYMENT_ID || "").trim();
	if (configured) return configured;
	const prisma = await db();
	const existing = await prisma.platformState.findUnique({ where: { id: SINGLETON }, select: { deploymentId: true } });
	if (existing?.deploymentId) return existing.deploymentId;
	const { randomBytes } = await import("crypto");
	const fresh = `s360d_${randomBytes(15).toString("base64url").replace(/[-_]/g, "x")}`;
	if (existing) {
		await prisma.platformState.updateMany({ where: { id: SINGLETON, deploymentId: null }, data: { deploymentId: fresh } });
	} else {
		await prisma.platformState.create({ data: { id: SINGLETON, deploymentId: fresh } }).catch(() => undefined);
		await prisma.platformState.updateMany({ where: { id: SINGLETON, deploymentId: null }, data: { deploymentId: fresh } });
	}
	const row = await prisma.platformState.findUnique({ where: { id: SINGLETON }, select: { deploymentId: true } });
	return row?.deploymentId ?? fresh;
}

/** SHIELD: licensing — how far back a machine collector's last report keeps it counted. */
export const ACTIVE_COLLECTOR_DAYS = 30;

/**
 * Machine collectors (the desktop/server collector, not browser extensions or
 * AI proxies) active in the last 30 days, across every project of this
 * install: not revoked, and reported (or enrolled, before a first report)
 * within the window. Silent and revoked machines free their place by
 * themselves.
 */
export async function countActiveCollectors(now: Date = new Date()): Promise<number> {
	const prisma = await db();
	const since = new Date(now.getTime() - ACTIVE_COLLECTOR_DAYS * 24 * 60 * 60 * 1000);
	return prisma.collectorDevice.count({
		where: {
			revokedAt: null,
			kind: "machine",
			OR: [{ lastSeenAt: { gte: since } }, { lastSeenAt: null, enrolledAt: { gte: since } }],
		},
	});
}

/** When the platform first ran without a valid licence; the first-install grace starts here. */
export const recordStartedWithoutLicense = (now: Date) => setOnce("firstStartedWithoutLicenseAt", now);

/** When a valid licence was first in force; after this there is no first-install grace. */
export const recordLicensed = (now: Date) => setOnce("firstLicensedAt", now);

/**
 * People holding a seat: every account that belongs to at least one
 * organisation. Dashboard accounts, not monitored people (whose AI use is
 * monitored; counted per module, lib/modules/seats.ts) — the two are separate
 * measures and the licence's `seats` is this one. SHIELD: auditor access — a membership as an Auditor holds no
 * seat (read-only, one environment, at most 180 days, a few per
 * organisation); somebody who is also a member elsewhere still counts once.
 * SHIELD: managed services — nor does a monitoring provider's staff member's.
 */
export async function countSeatsUsed(): Promise<number> {
	const prisma = await db();
	// SHIELD: demo — the demo's synthetic colleague accounts hold no seat (lib/demo/config.ts).
	return prisma.user.count({ where: { organisations: { some: { role: { notIn: FIXED_ACCESS_ROLE_KEYS } } }, NOT: { id: { startsWith: DEMO_COLLEAGUE_ID_PREFIX } } } });
}
