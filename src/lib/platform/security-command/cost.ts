import type { ComputeCostReport } from "@/lib/platform/compute-cost/shared";
import type { Environment } from "@/lib/platform/response-rules/store";
import { sccCache } from "@/lib/platform/security-command/cache";
import { securityCommandSnapshot, type SccAccess } from "@/lib/platform/security-command/read";
import { SCC_CACHE_MS, SCC_WINDOW_MS, type SccWindow } from "@/lib/platform/security-command/shared";

// SHIELD: Security command center — what attacks cost, estimated and labeled
// as such. Each app's compute cost over the window divided by its requests
// (Costs → Compute's split by server time) gives a cost per request; the
// attack requests that reached the app (Edge matches let through plus RASP
// events inside it) are priced at that. Blocked at Edge, a request costs the
// app nothing. Read on page load and window change only, never polled; the
// compute report (many reads) is kept 10 minutes per environment.

export type AttackCost = {
	/** No compute cost reached this environment: nothing to price with. */
	empty: boolean;
	totalUsd: number;
	apps: { app: string; reached: number; perThousandUsd: number; costUsd: number }[];
	/** Apps attacked that have no request split, so are not priced. */
	unpriced: string[];
	/** SHIELD: cost behind everything — the instants the figure covers, for its label. */
	window?: { start: string; end: string };
};

export function attackCost(attacked: { app: string; events: number; blocked: number }[], report: Pick<ComputeCostReport, "empty" | "requests"> | null): AttackCost {
	if (!report || report.empty || !report.requests) return { empty: true, totalUsd: 0, apps: [], unpriced: attacked.map((a) => a.app) };
	const perApp = new Map<string, { cost: number; requests: number }>();
	for (const r of report.requests.routes) {
		const a = perApp.get(r.app) ?? { cost: 0, requests: 0 };
		a.cost += r.cost;
		a.requests += r.requests;
		perApp.set(r.app, a);
	}
	const apps: AttackCost["apps"] = [];
	const unpriced: string[] = [];
	for (const a of attacked) {
		const reached = Math.max(0, a.events - a.blocked);
		const rate = perApp.get(a.app);
		if (!rate || rate.requests <= 0) {
			if (reached > 0) unpriced.push(a.app);
			continue;
		}
		const perRequest = rate.cost / rate.requests;
		apps.push({ app: a.app, reached, perThousandUsd: Math.round(perRequest * 1000 * 10_000) / 10_000, costUsd: Math.round(perRequest * reached * 100) / 100 });
	}
	apps.sort((a, b) => b.costUsd - a.costUsd);
	return { empty: false, totalUsd: Math.round(apps.reduce((s, a) => s + a.costUsd, 0) * 100) / 100, apps, unpriced };
}

export async function readAttackCost(env: Environment, window: SccWindow, access: SccAccess, now = new Date()): Promise<AttackCost> {
	const snapshot = await securityCommandSnapshot(env, window, access);
	const attacked = snapshot.what.state === "ok" ? snapshot.what.data.apps : [];
	const { value: report } = await sccCache.get(`${env.databaseConfigId}|cost|${window}`, SCC_CACHE_MS.cost, async () => {
		const { readComputeCosts } = await import("@/lib/platform/compute-cost/read");
		return readComputeCosts(env.databaseConfigId, { start: new Date(now.getTime() - SCC_WINDOW_MS[window]), end: now });
	});
	return { ...attackCost(attacked, report), window: { start: new Date(now.getTime() - SCC_WINDOW_MS[window]).toISOString(), end: now.toISOString() } };
}
