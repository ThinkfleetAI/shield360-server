import prisma from "@/lib/prisma";
import type { LogMetricDeps } from "@/lib/platform/logs/metrics/run";
import { CLAIM_MS } from "@/lib/platform/logs/metrics/run";

// SHIELD: log-based metrics — the run's live dependencies (Postgres for the
// definitions, the tenant's ClickHouse through the behavior engine's bounded
// background reader, the Observability module gate).

export const liveLogMetricDeps: LogMetricDeps = {
	clock: () => Date.now(),
	async due(now, limit) {
		return prisma.logMetric.findMany({
			where: { enabled: true, OR: [{ lastRunAt: null }, { lastRunAt: { lt: new Date(now.getTime() - 30_000) } }] },
			orderBy: [{ lastRunAt: { sort: "asc", nulls: "first" } }],
			take: limit,
			select: {
				id: true,
				key: true,
				organisationId: true,
				databaseConfigId: true,
				aggregation: true,
				attribute: true,
				conditions: true,
				groupBy: true,
				intervalSec: true,
				computedUntil: true,
				lastRunAt: true,
				createdAt: true,
			},
		});
	},
	async claim(id, now) {
		const { count } = await prisma.logMetric.updateMany({
			where: { id, enabled: true, OR: [{ lastRunAt: null }, { lastRunAt: { lt: new Date(now.getTime() - CLAIM_MS) } }] },
			data: { lastRunAt: now },
		});
		return count === 1;
	},
	async finish(id, outcome) {
		await prisma.logMetric.updateMany({
			where: { id },
			data: "computedUntil" in outcome ? { computedUntil: outcome.computedUntil, lastError: null } : { lastError: outcome.error },
		});
	},
	async allowsModule(organisationId) {
		const { moduleJobGate } = await import("@/lib/modules/jobs");
		return moduleJobGate("observability").allows(organisationId);
	},
	async io(tenantId, signal, budget) {
		const { liveTenantIO } = await import("@/lib/behavior/clickhouse");
		return liveTenantIO(tenantId, signal, budget);
	},
};
