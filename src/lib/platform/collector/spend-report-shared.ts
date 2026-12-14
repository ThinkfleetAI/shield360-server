import { getSpendReport, type SpendReport } from "@/lib/platform/collector/spend-report";
import type { Window } from "@/lib/platform/collector/queries";
import { readAiCost, type AiCostReport } from "@/lib/platform/spend/ai-cost";

// SHIELD: Home asks for the same window's spend report twice at once — the
// summary at the top and the Cost card below it — and each read is about
// seventeen ClickHouse queries. Requests for the same tenant, window and zone
// that arrive within a few seconds of each other share one read. Only Home
// uses this; Costs reads afresh so an edited subscription shows at once.

const TTL_MS = 15_000;
const MAX_ENTRIES = 50;

type Entry<T> = { at: number; value: Promise<T> };

const reports = new Map<string, Entry<SpendReport>>();
const costs = new Map<string, Entry<AiCostReport>>();

function shared<T>(cache: Map<string, Entry<T>>, key: string, read: () => Promise<T>, now = Date.now()): Promise<T> {
	const hit = cache.get(key);
	if (hit && now - hit.at < TTL_MS) return hit.value;
	for (const [k, entry] of Array.from(cache.entries())) {
		if (now - entry.at >= TTL_MS) cache.delete(k);
	}
	while (cache.size >= MAX_ENTRIES) {
		const oldest = cache.keys().next().value;
		if (oldest === undefined) break;
		cache.delete(oldest);
	}
	const value = read();
	cache.set(key, { at: now, value });
	// A failed read is not kept: the next caller tries again.
	value.catch(() => {
		if (cache.get(key)?.value === value) cache.delete(key);
	});
	return value;
}

const keyOf = (tenantId: string, window: Window, zone: string) => `${tenantId}|${window.start.toISOString()}|${window.end.toISOString()}|${zone}`;

/** The whole-project spend report for a window, shared by reads that arrive together. */
export function sharedSpendReport(window: Window, tenantId: string, zone = "UTC"): Promise<SpendReport> {
	return shared(reports, keyOf(tenantId, window, zone), () => getSpendReport(window, tenantId, {}, zone));
}

/** The window's total AI cost (see ai-cost.ts), shared the same way. */
export function sharedAiCost(window: Window, tenantId: string, zone = "UTC"): Promise<AiCostReport> {
	return shared(costs, keyOf(tenantId, window, zone), () =>
		sharedSpendReport(window, tenantId, zone).then((report) => readAiCost(tenantId, window, report.totals))
	);
}

/** For tests. */
export function clearSharedSpend() {
	reports.clear();
	costs.clear();
}
