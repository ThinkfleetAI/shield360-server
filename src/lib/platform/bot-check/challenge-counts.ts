import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";

// SHIELD: Shield360 Bot Check — challenges issued, per site and UTC hour, for
// the completion rate on the analytics tab. The challenge route is public and
// busy, so each pod adds its challenges up in memory and writes them at most
// every FLUSH_MS or FLUSH_COUNT, one upsert per site and hour; a pod that
// stops loses at most that many. Counting never slows or fails a challenge.

const FLUSH_MS = 30_000;
const FLUSH_COUNT = 500;
const HOUR_MS = 3_600_000;

type Key = string; // `${siteId}|${databaseConfigId}|${hourMs}`
let pending = new Map<Key, number>();
let total = 0;
let lastFlush = Date.now();
let flushing: Promise<void> | null = null;

const hourOf = (at: Date) => Math.floor(at.getTime() / HOUR_MS) * HOUR_MS;

/** Writes what this pod has counted. Never throws; a failed write is counted again next time. */
export async function flushChallengeCounts(): Promise<void> {
	if (!pending.size) return;
	const batch = pending;
	pending = new Map();
	total = 0;
	lastFlush = Date.now();
	const rows = Array.from(batch, ([key, issued]) => {
		const [siteId, databaseConfigId, hour] = key.split("|");
		return Prisma.sql`(${siteId}, ${databaseConfigId}, ${new Date(Number(hour))}, ${issued})`;
	});
	try {
		await prisma.$executeRaw`
			INSERT INTO "bot_check_challenge_counts" ("site_id", "database_config_id", "hour", "issued")
			SELECT v.site_id, v.database_config_id, v.hour, v.issued
			FROM (VALUES ${Prisma.join(rows)}) AS v(site_id, database_config_id, hour, issued)
			-- A site deleted since: nothing to count against.
			WHERE EXISTS (SELECT 1 FROM "bot_check_sites" s WHERE s.id = v.site_id)
			ON CONFLICT ("site_id", "hour") DO UPDATE SET "issued" = "bot_check_challenge_counts"."issued" + EXCLUDED."issued"`;
	} catch (err) {
		for (const [key, issued] of batch) pending.set(key, (pending.get(key) ?? 0) + issued);
		total += Array.from(batch.values()).reduce((a, b) => a + b, 0);
		consoleLog(`Bot Check: challenge counts not written: ${err instanceof Error ? err.name : "error"}`);
	}
}

/** Counts one challenge issued for a site. Not awaited by the route. */
export function countChallenge(site: { id: string; databaseConfigId: string }, now = new Date()): void {
	const key = `${site.id}|${site.databaseConfigId}|${hourOf(now)}`;
	pending.set(key, (pending.get(key) ?? 0) + 1);
	total += 1;
	if (!flushing && (total >= FLUSH_COUNT || Date.now() - lastFlush >= FLUSH_MS)) {
		flushing = flushChallengeCounts().finally(() => (flushing = null));
	}
}

/** Test hook. */
export function resetChallengeCounts() {
	pending = new Map();
	total = 0;
	lastFlush = Date.now();
	flushing = null;
}

/** Test hook: what this pod has not written yet. */
export const pendingChallengeCounts = () => new Map(pending);
