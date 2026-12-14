import { dataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { consoleLog } from "@/utils/log";
import { actualSpend, type ActualSpend } from "./actuals";
import { VENDOR_COSTS_TABLE } from "./table-details";
import { BILL_COVERS_VENDOR, CLOUD_AI_SERVICE, CLOUD_SOURCES, PLAN_USAGE_BILLED_TYPES, USAGE_BILLED_SOURCES, billingVendorOf } from "./types";
// SHIELD: cost per app — application usage is the app cost read, summed by vendor.
import { appUsageByVendor, readAppUsage, splitByApp, splitByCustomer, type AppUsageRow } from "./app-cost";

// SHIELD: total AI cost for a window, the one figure Home, Costs and
// Executive all show.
//
//   seats (prorated to the window)
//   + API use: what each vendor with a connected bill billed, plus, for
//     every other vendor, metered usage the collector and instrumented
//     applications saw, priced at list rates and labelled an estimate
//   + AI services on the cloud bill that no AI vendor connector already
//     bills above (Bedrock through its own connector is not counted twice)
//
// The arithmetic is `actualSpend`; this reads its inputs. Anything narrower
// (seats and usage only, or the API bill alone) is labelled as such where it
// is shown.

export type AiCostReport = ActualSpend & {
	/** Whether any per-token vendor billing is connected. */
	apiConnected: boolean;
	/** Whether any cloud bill is connected. */
	cloudConnected: boolean;
	/** The cloud AI part by day, for the daily chart. */
	cloudDaily: { day: string; amount: number }[];
	/** SHIELD: the cloud bill's AI services in the window, by cloud and service. */
	cloudAiLines: { source: string; item: string; amount: number }[];
	/** Cloud AI lines left out because an AI vendor connector already bills them. */
	cloudBilledElsewhere: { source: string; item: string; amount: number }[];
	/** SHIELD: what each per-token bill charged in the window. */
	apiBySource: { source: string; amount: number }[];
	/**
	 * Priced usage by billing vendor, from the collector (`endpoints`) and
	 * instrumented applications (`apps`), and whether the vendor's bill is
	 * connected — in which case the bill counts and this usage does not.
	 */
	usageByVendor: { vendor: string; endpoints: number; apps: number; billed: boolean }[];
	/**
	 * SHIELD: cost per app — the same application usage split by the app
	 * (service) that made the calls: `amount` is its priced usage, `counted`
	 * the part on vendors with no connected bill (inside `estimated`), the rest
	 * is inside a connected bill. The amounts add up to usageByVendor's `apps`.
	 */
	usageByApplication: { app: string; amount: number; counted: number; calls: number; tokens: number }[];
	/**
	 * SHIELD: cost per end customer — the same application usage split by the
	 * customer the calls were tagged with ("" = untagged). The largest
	 * LEDGER_CUSTOMERS customers each have a row; the rest are one row marked
	 * `other`. The amounts add up to usageByApplication's.
	 */
	usageByCustomer: { customer: string; other?: true; amount: number; counted: number; calls: number; tokens: number }[];
};

/** SHIELD: cost per end customer — customers named one by one in the headline and the ledger. */
export const LEDGER_CUSTOMERS = 100;

/** SHIELD: cost per end customer — the customer split of the application usage, the long tail as one row. */
export function customerRowsOf(rows: AppUsageRow[], billed: Set<string>): AiCostReport["usageByCustomer"] {
	const split = splitByCustomer(rows, billed).map((row) => ({ customer: row.customer, amount: row.amount, counted: row.counted, calls: row.calls, tokens: row.tokens }));
	// The untagged bucket always has its own row, whatever its size.
	const untagged = split.filter((row) => row.customer === "");
	const tagged = split.filter((row) => row.customer !== "");
	const named = tagged.slice(0, LEDGER_CUSTOMERS);
	const rest = tagged.slice(LEDGER_CUSTOMERS);
	const out: AiCostReport["usageByCustomer"] = [...named, ...untagged];
	if (rest.length) {
		const add = (pick: (r: (typeof rest)[number]) => number) => rest.reduce((t, r) => t + pick(r), 0);
		out.push({ customer: "", other: true, amount: Math.round(add((r) => r.amount) * 1e6) / 1e6, counted: Math.round(add((r) => r.counted) * 1e6) / 1e6, calls: add((r) => r.calls), tokens: add((r) => r.tokens) });
	}
	return out;
}

/**
 * Cloud services an AI vendor connector already bills, by the connector that
 * bills them. Their lines on the cloud bill are left out of the cloud AI part.
 */
export const BILLED_ELSEWHERE: Record<string, { cloud: string; service: RegExp }> = {
	aws_bedrock: { cloud: "aws_costs", service: /bedrock/i },
	azure_openai: { cloud: "azure_costs", service: /azure openai|openai/i },
};

type Row = { source: string; item?: string; day?: string; amount: unknown };

async function read(query: string, tenantId: string): Promise<Row[]> {
	if (!query.includes(tenantPredicate(tenantId))) throw new Error("An AI cost query was about to run without its tenant filter.");
	const { data, err } = await dataCollector({ query }, "query", tenantId);
	if (err) {
		if (!/UNKNOWN_TABLE|doesn't exist/i.test(String(err))) consoleLog(`AI cost query failed: ${String(err).slice(0, 300)}`);
		return [];
	}
	return (Array.isArray(data) ? data : []) as Row[];
}

const day = (d: Date) => d.toISOString().slice(0, 10);
const DAY_MS = 86_400_000;

/**
 * SHIELD: how much of a billing day (a UTC date) the window covers, 0 to 1.
 * Bills come by the day; a window that starts or ends inside one counts that
 * day's bill in proportion, so a 24-hour window holds one day of bills, not
 * two. A row with no day counts whole.
 */
export function dayShare(billDay: string | undefined, window: { start: Date; end: Date }): number {
	if (!billDay) return 1;
	const start = Date.parse(`${billDay.slice(0, 10)}T00:00:00Z`);
	if (Number.isNaN(start)) return 1;
	const overlap = Math.min(start + DAY_MS, window.end.getTime()) - Math.max(start, window.start.getTime());
	return Math.max(0, Math.min(1, overlap / DAY_MS));
}
const n = (v: unknown) => Number(v) || 0;

/**
 * The cloud bill's AI services, less those an AI vendor connector bills.
 * `apiSources`: the per-token sources with rows in the window.
 */
export function cloudAiAmount(cloudRows: { source: string; item: string; amount: number }[], apiSources: Iterable<string>): number {
	return cloudAiRows(cloudRows, apiSources).reduce((sum, row) => sum + row.amount, 0);
}

function cloudAiRows<T extends { source: string; item: string; amount: number }>(cloudRows: T[], apiSources: Iterable<string>): T[] {
	const skip = Array.from(apiSources)
		.map((source) => BILLED_ELSEWHERE[source])
		.filter(Boolean);
	return cloudRows.filter((row) => CLOUD_AI_SERVICE.test(row.item) && !skip.some((s) => s.cloud === row.source && s.service.test(row.item)));
}

/**
 * SHIELD: the per-token sources with a connected bill, whether or not the
 * window holds spend: $0 billed is a fact, not a gap. Shared with the Costs →
 * Apps tab, so the apps' "inside a bill" split is the headline's.
 */
export async function connectedBillSources(tenantId: string): Promise<string[]> {
	const rows = await read(`SELECT source, count() AS amount FROM ${VENDOR_COSTS_TABLE} FINAL WHERE ${tenantPredicate(tenantId)} AND ${USAGE_BILLED_SOURCES} GROUP BY source`, tenantId);
	return rows.filter((row) => n(row.amount) > 0).map((row) => String(row.source));
}

const UNSPLIT = "unknown";

/** Which vendors' usage a connected bill covers. */
export function vendorsBilled(connectedSources: Iterable<string>): Set<string> {
	const out = new Set<string>();
	for (const source of Array.from(connectedSources)) {
		const vendor = BILL_COVERS_VENDOR[source];
		if (vendor) out.add(vendor);
	}
	return out;
}

/** Usage by vendor, and the part of it no connected bill covers. */
export function usageAgainstBills(
	endpoints: Record<string, number>,
	apps: { vendor: string; amount: number }[],
	billed: Set<string>
): { usageByVendor: AiCostReport["usageByVendor"]; unbilled: number } {
	const byVendor = new Map<string, { endpoints: number; apps: number }>();
	for (const [vendor, amount] of Object.entries(endpoints)) {
		const row = byVendor.get(vendor) ?? { endpoints: 0, apps: 0 };
		row.endpoints += amount;
		byVendor.set(vendor, row);
	}
	for (const { vendor, amount } of apps) {
		const row = byVendor.get(vendor) ?? { endpoints: 0, apps: 0 };
		row.apps += amount;
		byVendor.set(vendor, row);
	}
	const usageByVendor = Array.from(byVendor.entries())
		.map(([vendor, row]) => ({ vendor, endpoints: Math.round(row.endpoints * 100) / 100, apps: Math.round(row.apps * 100) / 100, billed: billed.has(vendor) }))
		.sort((a, b) => b.endpoints + b.apps - (a.endpoints + a.apps));
	const unbilled = usageByVendor.filter((row) => !row.billed).reduce((sum, row) => sum + row.endpoints + row.apps, 0);
	return { usageByVendor, unbilled };
}

/**
 * SHIELD: the total for a person or a machine: their seats and charges (extra
 * usage included) plus their metered usage priced, from the scoped report's
 * totals. Vendor and cloud bills cannot be split by person, so they are not
 * part of it (basis "scoped").
 */
export function scopedAiCost(totals: { seatCost: number; chargedCost: number }): AiCostReport {
	return {
		...actualSpend({ seatCost: totals.seatCost, chargedCost: totals.chargedCost, apiBilled: null, scoped: true }),
		apiConnected: false,
		cloudConnected: false,
		cloudDaily: [],
		cloudAiLines: [],
		cloudBilledElsewhere: [],
		apiBySource: [],
		usageByVendor: [],
		usageByApplication: [],
		usageByCustomer: [],
	};
}

export async function readAiCost(
	tenantId: string,
	window: { start: Date; end: Date },
	totals: { seatCost: number; chargedCost: number; chargedByVendor?: Record<string, number> }
): Promise<AiCostReport> {
	const t = tenantPredicate(tenantId);
	const range = `day >= '${day(window.start)}' AND day <= '${day(window.end)}'`;
	const [api, connectedSources, cloud, appRows] = await Promise.all([
		read(`SELECT source, toString(day) AS day, sum(amount) AS amount FROM ${VENDOR_COSTS_TABLE} FINAL WHERE ${t} AND ${USAGE_BILLED_SOURCES} AND ${range} GROUP BY source, day`, tenantId),
		// Connected even when the window holds no spend: $0 billed is a fact, not a gap.
		connectedBillSources(tenantId),
		read(
			`SELECT source, item, toString(day) AS day, sum(amount) AS amount FROM ${VENDOR_COSTS_TABLE} FINAL WHERE ${t} AND ${CLOUD_SOURCES} AND ${range} GROUP BY source, item, day`,
			tenantId
		),
		// SHIELD: cost per end customer — read by customer too, so the apps and the customers are the same rows.
		readAppUsage(tenantId, window, { byCustomer: true }).catch((): AppUsageRow[] => []),
	]);
	const apps = appUsageByVendor(appRows);
	// Each bill line weighted by the share of its day the window covers.
	const apiBySourceMap = new Map<string, number>();
	for (const row of api) {
		const source = String(row.source);
		apiBySourceMap.set(source, (apiBySourceMap.get(source) ?? 0) + n(row.amount) * dayShare(row.day, window));
	}
	const apiRows = Array.from(apiBySourceMap.entries()).map(([source, amount]) => ({ source, amount }));
	const cloudWeighted = cloud.map((row) => ({ ...row, amount: n(row.amount) * dayShare(row.day, window) }));
	const apiConnected = connectedSources.length > 0;
	// Endpoint usage by vendor. A report without the split counts its usage as
	// one vendor that any connected bill covers, as before the split existed.
	const billedVendors = vendorsBilled(connectedSources);
	const endpoints = totals.chargedByVendor ?? (totals.chargedCost > 0 ? { [UNSPLIT]: totals.chargedCost } : {});
	// SHIELD: a plan-usage bill (Claude Enterprise) bills no metered usage, so it alone covers none of it.
	const meteredBillConnected = connectedSources.some((source) => !(PLAN_USAGE_BILLED_TYPES as readonly string[]).includes(source));
	if (!totals.chargedByVendor && meteredBillConnected) billedVendors.add(UNSPLIT);
	const { usageByVendor, unbilled } = usageAgainstBills(endpoints, apps, billedVendors);
	const cloudConnected = cloud.length > 0;
	const apiBilled = apiConnected ? apiRows.reduce((sum, row) => sum + row.amount, 0) : null;
	const aiRows = cloudAiRows(
		cloudWeighted.map((row) => ({ source: String(row.source), item: String(row.item ?? ""), day: String(row.day ?? ""), amount: n(row.amount) })),
		connectedSources
	);
	const cloudAi = cloudConnected ? aiRows.reduce((sum, row) => sum + row.amount, 0) : null;
	const byItem = (rows: { source: string; item: string; amount: number }[]) => {
		const map = new Map<string, { source: string; item: string; amount: number }>();
		for (const row of rows) {
			const key = `${row.source}|${row.item}`;
			const line = map.get(key) ?? { source: row.source, item: row.item, amount: 0 };
			line.amount += row.amount;
			map.set(key, line);
		}
		return Array.from(map.values())
			.map((line) => ({ ...line, amount: Math.round(line.amount * 100) / 100 }))
			.sort((a, b) => b.amount - a.amount);
	};
	const aiKeys = new Set(aiRows.map((row) => `${row.source}|${row.item}|${row.day}`));
	const billedElsewhere = cloudWeighted
		.map((row) => ({ source: String(row.source), item: String(row.item ?? ""), day: String(row.day ?? ""), amount: n(row.amount) }))
		.filter((row) => CLOUD_AI_SERVICE.test(row.item) && !aiKeys.has(`${row.source}|${row.item}|${row.day}`));

	const byDay = new Map<string, number>();
	for (const row of aiRows) byDay.set(row.day, (byDay.get(row.day) ?? 0) + row.amount);
	return {
		...actualSpend({
			seatCost: totals.seatCost,
			// With no bill connected, every vendor's priced usage is the estimate.
			chargedCost: usageByVendor.reduce((sum, row) => sum + row.endpoints + row.apps, 0),
			apiBilled,
			unbilledEstimate: unbilled,
			scoped: false,
			cloudAi,
		}),
		cloudAiLines: byItem(aiRows),
		cloudBilledElsewhere: byItem(billedElsewhere),
		apiBySource: apiRows.map((row) => ({ source: row.source, amount: Math.round(row.amount * 100) / 100 })).filter((row) => row.amount !== 0),
		usageByVendor,
		usageByApplication: splitByApp(appRows, billedVendors).map((row) => ({
			app: row.app,
			amount: row.amount,
			counted: row.counted,
			calls: row.calls,
			tokens: row.tokens,
		})),
		usageByCustomer: customerRowsOf(appRows, billedVendors),
		apiConnected,
		cloudConnected,
		cloudDaily: Array.from(byDay.entries())
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([d, amount]) => ({ day: d, amount: Math.round(amount * 100) / 100 })),
	};
}
