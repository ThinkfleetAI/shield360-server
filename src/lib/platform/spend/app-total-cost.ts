import { dataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { readComputeCosts } from "@/lib/platform/compute-cost/read";
import { UNNAMED_CLUSTER, type ComputeCostReport } from "@/lib/platform/compute-cost/shared";
import { consoleLog } from "@/utils/log";
import { readAppUsage } from "./app-cost";
import { BILL_RATE_DAYS, composeAppTotals, type AiInput, type AppTotalReport, type BillInput, type ComputeInput } from "./app-total-cost-shared";
import { VENDOR_COSTS_TABLE } from "./table-details";
import { CLOUD_AI_SERVICE, CLOUD_SOURCES } from "./types";

// SHIELD: cost to run each app — the reads behind Costs → Apps, from the
// project's own ClickHouse: the Compute ledger (readComputeCosts, the report
// Costs → Compute shows, shared through its cache), each service's priced
// model calls (readAppUsage, the AI ledger's rows) and the cloud bill's lines
// for the period. The arithmetic is app-total-cost-shared.ts.
//
// Every value a caller passes is a bound parameter; the tenant is the data
// source the query runs on and its predicate, checked before each query runs.
// One ledger failing does not blank the page: its part reads as unavailable.

type Window = { start: Date; end: Date };

const DAY_MS = 86_400_000;
const day = (d: Date) => d.toISOString().slice(0, 10);
const num = (v: unknown) => {
	const x = Number(v);
	return Number.isFinite(x) ? x : 0;
};
/** Bill lines one read returns: projects × services. */
const MAX_BILL_LINES = 5000;

/**
 * The bill days a period reads: its own days when it is at least
 * BILL_RATE_DAYS long (as Costs → Cloud reads them), else the last
 * BILL_RATE_DAYS complete days before it ends, whose daily rate is applied
 * to the period (billing lags by about a day, so a 24-hour period may have
 * no bill of its own yet).
 */
export function billDaysOf(window: Window): { from: string; to: string; rate: boolean } {
	const span = window.end.getTime() - window.start.getTime();
	if (span >= BILL_RATE_DAYS * DAY_MS) return { from: day(window.start), to: day(window.end), rate: false };
	const endDay = Date.UTC(window.end.getUTCFullYear(), window.end.getUTCMonth(), window.end.getUTCDate());
	const last = new Date(endDay - DAY_MS);
	return { from: day(new Date(last.getTime() - (BILL_RATE_DAYS - 1) * DAY_MS)), to: day(last), rate: true };
}

async function query(tenantId: string, sql: string, params: Record<string, string>): Promise<Record<string, unknown>[]> {
	if (!sql.includes(tenantPredicate(tenantId))) throw new Error("An app cost bill query was about to run without its tenant filter.");
	const { data, err } = await dataCollector({ query: sql, query_params: params }, "query", tenantId);
	if (err) {
		// A data source with no costs table yet has no bill, not a broken page.
		if (/UNKNOWN_TABLE|doesn't exist/i.test(String(err))) return [];
		consoleLog(`App cost bill query failed: ${String(err).slice(0, 300)}`);
		throw new Error("The cloud bill could not be read.");
	}
	return Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
}

/** The cloud bill's lines for the period, AI services apart. */
export async function readBillForPeriod(tenantId: string, window: Window): Promise<BillInput> {
	const { from, to, rate } = billDaysOf(window);
	const t = tenantPredicate(tenantId);
	const where = `${t} AND ${CLOUD_SOURCES} AND day >= toDate({from:String}) AND day <= toDate({to:String})`;
	const params = { from, to };
	const [lineRows, dayRows] = await Promise.all([
		query(
			tenantId,
			`SELECT project, item, sum(amount) AS amount FROM ${VENDOR_COSTS_TABLE} FINAL WHERE ${where} GROUP BY project, item ORDER BY amount DESC LIMIT ${MAX_BILL_LINES}`,
			params
		),
		query(tenantId, `SELECT uniqExact(day) AS days FROM ${VENDOR_COSTS_TABLE} FINAL WHERE ${where}`, params),
	]);
	const billedDays = num(dayRows[0]?.days);
	const hours = (window.end.getTime() - window.start.getTime()) / 3_600_000;
	// A short period: the days read are a daily rate, applied to its hours.
	const scale = rate ? (billedDays > 0 ? hours / (billedDays * 24) : 0) : 1;
	let aiServices = 0;
	let billedTotal = 0;
	const lines: BillInput["lines"] = [];
	for (const row of lineRows) {
		const amount = num(row.amount);
		const service = String(row.item ?? "") || "(no service)";
		billedTotal += amount;
		if (CLOUD_AI_SERVICE.test(service)) {
			aiServices += amount * scale;
			continue;
		}
		lines.push({ project: String(row.project ?? ""), service, amount: amount * scale });
	}
	return { connected: lineRows.length > 0, lines, aiServices, from, to, billedDays, billedTotal, rate };
}

/** The Compute report's fields the Apps tab uses. */
export function computeInputOf(report: ComputeCostReport): ComputeInput {
	return {
		apps: report.apps.map((a) => ({ app: a.app, namespaces: a.namespaces, pods: a.pods, cost: a.cost, servicesCost: a.servicesCost, serversCost: a.serversCost })),
		clusters: report.clusters.map((c) => ({ cluster: c.cluster, billProject: c.billProject, requestsKnown: c.requestsKnown, capacityKnown: c.capacityKnown, pods: c.pods })),
		hours: report.hours,
		idle: report.totals.idle,
		overhead: report.totals.overhead,
		empty: report.empty,
	};
}

/** Each service's priced model usage in the period: the AI ledger's rows, summed by service. */
export async function readAiByService(tenantId: string, window: Window): Promise<AiInput[]> {
	const rows = await readAppUsage(tenantId, window);
	const by = new Map<string, AiInput>();
	for (const row of rows) {
		const acc = by.get(row.app) ?? { app: row.app, amount: 0, calls: 0 };
		acc.amount += row.amount;
		acc.calls += row.calls;
		by.set(row.app, acc);
	}
	return Array.from(by.values());
}

const settled = <T>(r: PromiseSettledResult<T>, what: string): T | null => {
	if (r.status === "fulfilled") return r.value;
	consoleLog(`App cost: ${what} unavailable: ${String(r.reason).slice(0, 300)}`);
	return null;
};

/** Costs → Apps: what each app costs to run in the period, from the three ledgers. */
export async function readAppTotalCosts(tenantId: string, window: Window): Promise<AppTotalReport> {
	// Checked once up front, so a bad tenant fails the request instead of reading as three empty ledgers.
	tenantPredicate(tenantId);
	const [compute, ai, bill] = await Promise.allSettled([readComputeCosts(tenantId, window), readAiByService(tenantId, window), readBillForPeriod(tenantId, window)]);
	const report = settled(compute, "compute");
	return composeAppTotals({
		window,
		compute: report ? computeInputOf(report) : null,
		ai: settled(ai, "AI spend"),
		bill: settled(bill, "cloud bill"),
		unnamedCluster: UNNAMED_CLUSTER,
	});
}
