import { isCloudEdition } from "@/lib/edition";

// SHIELD: marketplace metering — usage of Edge instances launched from a
// cloud marketplace image (cli/internal/edge/metering.go).
//
//   - A heartbeat from a marketplace install (billing: marketplace) marks
//     the instance running in the current UTC hour and adds the bytes it
//     proxied since its last heartbeat (recordEdgeMeteringBeat).
//   - Every hour (POST /api/edge/metering/cron) the closed hours are summed
//     per organization and sent to Base316 as two usage events, which
//     Base316 forwards to the cloud's metering API for the marketplace
//     subscription:
//
//       shield360.edge_instance_hours  { value: instances seen that hour, hour }
//       shield360.edge_gb_proxied      { value: GB proxied that hour, hour }
//
//     Idempotent per organization, hour and meter; Base316 meters must SUM.
//   - BYOL instances, self-hosted Shield360 (not the cloud edition) and Edge
//     outside a marketplace record nothing: they are licensed, not metered.
//     Protection never depends on a count.

export const EDGE_USAGE_EVENTS = Object.freeze({ instanceHours: "shield360.edge_instance_hours", gbProxied: "shield360.edge_gb_proxied" });

/** Bytes one heartbeat may add (10 Gbit/s for 2 minutes): a bound, never a quota. */
export const MAX_BEAT_BYTES = 150 * 1024 ** 3;
const CLOUDS = new Set(["aws", "azure", "gcp", "kubernetes"]);

export type EdgeMetering = { cloud: string; billing: "marketplace" | "byol"; bytesSinceLast: number };

/** The heartbeat's metering section, or null when absent or not what Edge sends. */
export function parseEdgeMetering(raw: unknown): EdgeMetering | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const r = raw as Record<string, unknown>;
	if (typeof r.cloud !== "string" || !CLOUDS.has(r.cloud)) return null;
	if (r.billing !== "marketplace" && r.billing !== "byol") return null;
	const bytes = r.bytesSinceLast ?? 0;
	if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0) return null;
	return { cloud: r.cloud, billing: r.billing, bytesSinceLast: Math.min(bytes, MAX_BEAT_BYTES) };
}

/** The UTC hour a moment falls in. */
export function hourOf(d: Date): Date {
	const h = new Date(d);
	h.setUTCMinutes(0, 0, 0);
	return h;
}

/** Records one heartbeat of a marketplace install. Never throws; cloud edition only. */
export async function recordEdgeMeteringBeat(instance: { databaseConfigId: string; instanceId: string }, m: EdgeMetering | null, now = new Date()): Promise<void> {
	if (!m || m.billing !== "marketplace" || !isCloudEdition()) return;
	try {
		const prisma = (await import("@/lib/prisma")).default;
		const hour = hourOf(now);
		await prisma.edgeUsageHour.upsert({
			where: { instanceId_hour: { instanceId: instance.instanceId, hour } },
			create: { databaseConfigId: instance.databaseConfigId, instanceId: instance.instanceId, hour, cloud: m.cloud, bytes: BigInt(m.bytesSinceLast) },
			update: { bytes: { increment: BigInt(m.bytesSinceLast) } },
		});
	} catch {
		// metering never fails a heartbeat
	}
}

export type EdgeUsageRow = { databaseConfigId: string; hour: Date; bytes: bigint };
export type EdgeUsageEvent = { organisationId: string; hour: Date; instanceHours: number; gb: number };

/** Sums closed hours per organization and hour. Pure. */
export function summarizeEdgeUsage(rows: EdgeUsageRow[], orgOf: Map<string, string>): EdgeUsageEvent[] {
	const out = new Map<string, EdgeUsageEvent>();
	for (const r of rows) {
		const org = orgOf.get(r.databaseConfigId);
		if (!org) continue;
		const key = `${org}|${r.hour.toISOString()}`;
		const e = out.get(key) ?? { organisationId: org, hour: r.hour, instanceHours: 0, gb: 0 };
		e.instanceHours += 1;
		e.gb += Number(r.bytes) / 1e9;
		out.set(key, e);
	}
	return [...out.values()].map((e) => ({ ...e, gb: Math.round(e.gb * 1000) / 1000 })).sort((a, b) => a.hour.getTime() - b.hour.getTime() || a.organisationId.localeCompare(b.organisationId));
}

export type EdgeMeteringDeps = {
	now?: Date;
	enabled?: () => boolean;
	record?: (input: import("@/lib/base316/api").Base316UsageEvent) => Promise<{ id: string; duplicate: boolean }>;
};

/** Reports every closed, unreported hour of the last two days. Idempotent. */
export async function reportEdgeMarketplaceUsage(deps: EdgeMeteringDeps = {}): Promise<{ hours: number; events: number; failed: number }> {
	const enabled = deps.enabled ?? (await import("@/lib/base316/config")).usesBase316;
	if (!enabled()) return { hours: 0, events: 0, failed: 0 };
	const prisma = (await import("@/lib/prisma")).default;
	const record = deps.record ?? (await import("@/lib/base316/api")).recordUsageEvent;
	const { organisationOfConfig } = await import("@/lib/audit/record");
	const now = deps.now ?? new Date();
	const current = hourOf(now);
	const since = new Date(current.getTime() - 48 * 3600_000);
	const rows = await prisma.edgeUsageHour.findMany({ where: { reportedAt: null, hour: { lt: current, gte: since } }, select: { id: true, databaseConfigId: true, hour: true, bytes: true }, take: 50_000 });
	const orgOf = new Map<string, string>();
	for (const id of new Set(rows.map((r) => r.databaseConfigId))) {
		const org = await organisationOfConfig(id).catch(() => undefined);
		if (org) orgOf.set(id, org);
	}
	let events = 0;
	let failed = 0;
	const done = new Set<string>();
	for (const e of summarizeEdgeUsage(rows, orgOf)) {
		const hour = e.hour.toISOString();
		try {
			await record({ event: EDGE_USAGE_EVENTS.instanceHours, idempotencyKey: `edge-hours:${e.organisationId}:${hour}`, externalId: e.organisationId, payload: { value: e.instanceHours, hour }, occurredAt: hour });
			await record({ event: EDGE_USAGE_EVENTS.gbProxied, idempotencyKey: `edge-gb:${e.organisationId}:${hour}`, externalId: e.organisationId, payload: { value: e.gb, hour }, occurredAt: hour });
			events += 2;
			done.add(`${e.organisationId}|${hour}`);
		} catch {
			failed += 1;
		}
	}
	const reported = rows.filter((r) => done.has(`${orgOf.get(r.databaseConfigId)}|${r.hour.toISOString()}`)).map((r) => r.id);
	if (reported.length) await prisma.edgeUsageHour.updateMany({ where: { id: { in: reported } }, data: { reportedAt: now } });
	return { hours: reported.length, events, failed };
}
