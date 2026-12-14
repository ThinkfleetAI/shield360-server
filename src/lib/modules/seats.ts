import type { ModuleId } from "@/lib/modules/catalog";
import type { ModuleGrantView } from "@/lib/modules/entitlements";

// SHIELD: product modules — per-module seats: warn, never enforce (yet).
//
// A module's seats are what its subscription, add-on, manual grant or
// licence names (entitlements.ts grants; the largest when several do).
// What uses them:
//
//   developer               developers: distinct people on the organisation's
//                           enrolled collectors (machines), where coding
//                           agents report from
//   finance, security       monitored employees: distinct people on any
//                           enrolled collector or browser extension
//   compliance              per organisation; no seats
//   observability           none counted yet: its apps report through the
//                           SDK, not from enrolled devices (app limits come
//                           with the Apps plans)
//
// Devices revoked, or not seen for SEAT_ACTIVE_DAYS, do not count. An
// organisation over a module's seats keeps everything working; its owners and
// admins see a banner (components/module-seat-banner.tsx) until it is back
// under or buys more. Nothing here refuses anything.

export const SEAT_ACTIVE_DAYS = 30;

export type SeatUsage = Partial<Record<ModuleId, number>>;

export type SeatWarning = { module: ModuleId; seats: number; used: number };

/** What each module's seats count, per seatedModules in plans.ts' units. */
export const SEAT_DEVICE_KINDS: Readonly<Partial<Record<ModuleId, readonly string[]>>> = Object.freeze({
	developer: ["machine"],
	finance: ["machine", "browser"],
	security: ["machine", "browser"],
});

/** The seats each held module has: the largest any grant names, or none. */
export function seatsByModule(grants: ModuleGrantView[]): Partial<Record<ModuleId, number>> {
	const seats: Partial<Record<ModuleId, number>> = {};
	for (const grant of grants) {
		if (typeof grant.seats === "number" && grant.seats > 0) seats[grant.module] = Math.max(seats[grant.module] ?? 0, grant.seats);
	}
	return seats;
}

/**
 * The modules using more seats than they have. A module whose grants name no
 * seats is never over, nor is one with a grant that is unlimited: a
 * grandfathered, manual or licence grant naming no seats. (A subscription's
 * grant names none when its quantity counts something else — Complete's
 * developers are counted by their addon_developer subscription.)
 */
export function seatWarnings(grants: ModuleGrantView[], usage: SeatUsage): SeatWarning[] {
	const unlimited = new Set(grants.filter((grant) => grant.seats === null && grant.source !== "subscription").map((grant) => grant.module));
	const seats = seatsByModule(grants);
	const warnings: SeatWarning[] = [];
	for (const [module, allowed] of Object.entries(seats) as [ModuleId, number][]) {
		if (unlimited.has(module)) continue;
		const used = usage[module];
		if (typeof used === "number" && used > allowed) warnings.push({ module, seats: allowed, used });
	}
	return warnings;
}

type DeviceRow = { username: string; hostname: string; kind: string };

/** Distinct people among device rows (the user name; the host when it has none), per module. */
export function countSeatUsage(rows: DeviceRow[], modules: Iterable<ModuleId>): SeatUsage {
	const usage: SeatUsage = {};
	for (const id of Array.from(modules)) {
		const kinds = SEAT_DEVICE_KINDS[id];
		if (!kinds) continue;
		const people = new Set<string>();
		for (const row of rows) {
			if (!kinds.includes(row.kind)) continue;
			const who = (row.username || "").trim().toLowerCase() || `host:${(row.hostname || "").trim().toLowerCase()}`;
			if (who !== "host:") people.add(who);
		}
		usage[id] = people.size;
	}
	return usage;
}

// ------------------------------------------------------------------ cache

const CACHE_MS = 5 * 60_000;
const cache = new Map<string, { at: number; value: Promise<SeatUsage> }>();

/** Seats in use for the modules given, from the organisation's enrolled devices. Cached five minutes. */
export async function seatUsage(organisationId: string, modules: ModuleId[]): Promise<SeatUsage> {
	const key = `${organisationId}:${[...modules].sort().join(",")}`;
	const hit = cache.get(key);
	if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
	const value = (async () => {
		const { default: prisma } = await import("@/lib/prisma");
		const since = new Date(Date.now() - SEAT_ACTIVE_DAYS * 86_400_000);
		const rows = (await prisma.collectorDevice.findMany({
			where: { revokedAt: null, lastSeenAt: { gte: since }, databaseConfig: { project: { organisationId } } },
			select: { username: true, hostname: true, kind: true },
		})) as DeviceRow[];
		return countSeatUsage(rows, modules);
	})();
	cache.set(key, { at: Date.now(), value });
	value.catch(() => cache.delete(key));
	return value;
}

/** The seat warnings for an organisation's grants. Never throws: an unreadable count warns about nothing. */
export async function seatWarningsFor(organisationId: string, grants: ModuleGrantView[]): Promise<SeatWarning[]> {
	const seated = Object.keys(seatsByModule(grants)) as ModuleId[];
	if (!seated.length) return [];
	try {
		return seatWarnings(grants, await seatUsage(organisationId, seated));
	} catch {
		return [];
	}
}

/** Test hook. */
export function resetSeatUsageCache() {
	cache.clear();
}
