import prisma from "@/lib/prisma";
import { blockRefusal, canonicalAddress } from "@/lib/platform/edge/block-address";

// SHIELD: clients that touched a decoy, shared by an environment's Edge
// instances. An instance reports a hit with its mark's lifetime and reads the
// list every few seconds, so a client flagged on one replica is flagged on all
// of them, and a restarted instance gets its marks back. Rows expire with the
// mark. Whether a flagged client is blocked stays Edge's decoy action.

export const MAX_FLAGGED_BATCH = 100;
export const MAX_FLAGGED_LIST = 5000;
export const MIN_FLAGGED_TTL_SECONDS = 60;
/** The longest the console allows (waf-settings.ts). */
export const MAX_FLAGGED_TTL_SECONDS = 7 * 86_400;

export type FlaggedClient = { address: string; ttlSeconds: number; block?: boolean };

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** A report, checked: public single addresses, the lifetime kept in bounds. Null when malformed. */
export function parseFlaggedReport(raw: unknown): FlaggedClient[] | null {
	if (!isObject(raw) || !Array.isArray(raw.clients) || raw.clients.length > MAX_FLAGGED_BATCH) return null;
	const out = new Map<string, { ttl: number; block: boolean }>();
	for (const entry of raw.clients) {
		if (!isObject(entry) || typeof entry.address !== "string" || entry.address.length > 64 || entry.address.includes("/")) return null;
		if (typeof entry.ttlSeconds !== "number" || !Number.isFinite(entry.ttlSeconds)) return null;
		// One refused address does not cost the rest of the batch.
		if (blockRefusal(entry.address)) continue;
		const ttl = Math.min(MAX_FLAGGED_TTL_SECONDS, Math.max(MIN_FLAGGED_TTL_SECONDS, Math.floor(entry.ttlSeconds)));
		if (entry.block !== undefined && typeof entry.block !== "boolean") return null;
		// SHIELD: protection triangle — block: an app verdict (signed, verified by the instance) blocked it.
		out.set(canonicalAddress(entry.address), { ttl, block: entry.block === true });
	}
	return Array.from(out, ([address, v]) => ({ address, ttlSeconds: v.ttl, ...(v.block ? { block: true } : {}) }));
}

/** Records hits. A repeat never shortens a mark. */
export async function recordFlaggedClients(databaseConfigId: string, clients: FlaggedClient[], now = new Date()): Promise<void> {
	await prisma.edgeFlaggedClient.deleteMany({ where: { databaseConfigId, expiresAt: { lte: now } } });
	for (const client of clients) {
		const expiresAt = new Date(now.getTime() + client.ttlSeconds * 1000);
		const row = await prisma.edgeFlaggedClient.upsert({
			where: { databaseConfigId_address: { databaseConfigId, address: client.address } },
			create: { databaseConfigId, address: client.address, firstSeenAt: now, lastSeenAt: now, expiresAt, block: client.block === true },
			// A block is never lifted by a later mark.
			update: { hits: { increment: 1 }, lastSeenAt: now, ...(client.block ? { block: true } : {}) },
		});
		if (row.expiresAt.getTime() < expiresAt.getTime()) {
			await prisma.edgeFlaggedClient.update({ where: { id: row.id }, data: { expiresAt } });
		}
	}
}

/** The environment's live marks, as seconds left so instance clocks do not matter. */
export async function listFlaggedClients(databaseConfigId: string, now = new Date()): Promise<FlaggedClient[]> {
	const rows = await prisma.edgeFlaggedClient.findMany({
		where: { databaseConfigId, expiresAt: { gt: now } },
		orderBy: { expiresAt: "desc" },
		take: MAX_FLAGGED_LIST,
		select: { address: true, expiresAt: true, block: true },
	});
	return rows.map((r) => ({ address: r.address, ttlSeconds: Math.ceil((r.expiresAt.getTime() - now.getTime()) / 1000), ...(r.block ? { block: true } : {}) }));
}
