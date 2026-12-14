import prisma from "@/lib/prisma";
import { withLease } from "@/lib/scheduler/lease";
import { parseObject } from "./secrets";
import type { PullRow } from "./crud";

// Running scheduled connectors: each family registers how to sync one of its
// connectors; the scheduled tick runs whichever are due (per connector:
// hourly, 6-hourly or daily), each on exactly one pod.

export type SyncOutcome = { ok: boolean; message: string; [key: string]: unknown };
type Syncer = (row: PullRow) => Promise<SyncOutcome>;

const syncers = new Map<string, Syncer>();

export function registerSyncer(category: string, syncer: Syncer) {
	syncers.set(category, syncer);
}

/** The tenants a connector serves: its project and environment's database configs. */
export async function tenantsOf(row: { projectId: string | null; environment: string }): Promise<string[]> {
	if (!row.projectId) return [];
	const configs = await prisma.databaseConfig.findMany({
		where: { projectId: row.projectId, environment: row.environment },
		select: { id: true },
	});
	return configs.map((c) => c.id);
}

/** Keeps the latest run's result on the connector, for the Connectors page. */
export async function recordOutcome(row: { id: string }, outcome: SyncOutcome) {
	const latest = await prisma.connectorInstance.findUnique({ where: { id: row.id }, select: { metadata: true } });
	await prisma.connectorInstance.update({
		where: { id: row.id },
		data: {
			metadata: JSON.stringify({ ...parseObject(latest?.metadata), lastSync: { at: new Date().toISOString(), ...outcome } }),
			status: outcome.ok ? "active" : "error",
		},
	});
}

/** Runs one connector now, recording how it went. */
export async function syncNow(row: PullRow & { category?: string }, category: string): Promise<SyncOutcome> {
	const syncer = syncers.get(category);
	if (!syncer) return { ok: false, message: `Nothing syncs ${category} connectors.` };
	let outcome: SyncOutcome;
	try {
		outcome = await syncer(row);
	} catch (error) {
		outcome = { ok: false, message: (error as Error).message.slice(0, 500) };
	}
	await recordOutcome(row, outcome);
	return outcome;
}

/** The scheduled run: every registered connector whose interval has passed. */
export async function runDueSyncs(now = new Date()): Promise<{ ran: string[]; skipped: number }> {
	const categories = Array.from(syncers.keys());
	const rows = await prisma.connectorInstance.findMany({ where: { category: { in: categories }, status: { not: "disabled" } } });
	const ran: string[] = [];
	let skipped = 0;
	for (const row of rows) {
		const lastSync = parseObject(row.metadata).lastSync as { at?: string; ok?: boolean } | undefined;
		// A failed run is retried within the hour rather than after the full interval.
		// SHIELD: cloud metrics — a connector may run every 5, 15 or 60 minutes (syncMinutes).
		const settings = parseObject(row.settings);
		const minutes = Number(settings.syncMinutes);
		const intervalMs = [5, 15, 60].includes(minutes) ? minutes * 60_000 : (Number(settings.syncHours) || 6) * 3_600_000;
		const waitMs = lastSync?.ok === false ? Math.min(3_600_000, intervalMs) : intervalMs;
		const last = lastSync?.at;
		if (last && now.getTime() - new Date(last).getTime() < waitMs - 60_000) {
			skipped++;
			continue;
		}
		const outcome = await withLease(`connector-sync:${row.id}`, 30 * 60_000, () => syncNow(row, row.category));
		if (outcome.ran) ran.push(row.id);
	}
	return { ran, skipped };
}
