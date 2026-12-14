import { dataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { consoleLog } from "@/utils/log";
import { VENDOR_COSTS_TABLE } from "./table-details";
import { CLOUD_AI_SERVICE, CLOUD_SOURCES } from "./types";
import { CLOUD_RANGES, DEFAULT_CLOUD_RANGE, cloudRangeOf, cloudRangeWindow } from "./cloud-range";

export { CLOUD_RANGES, DEFAULT_CLOUD_RANGE, cloudRangeOf, cloudRangeWindow };

// What the clouds billed over a window, for Costs → Cloud: by provider, by
// service, by project (a tag, an account, a resource group or a Google
// project) and by day, with the share that is AI services.

export type CloudSpend = {
	connected: boolean;
	currency: string;
	total: number;
	ai: { amount: number; share: number | null };
	byProvider: { source: string; product: string; amount: number; aiAmount: number }[];
	byService: { product: string; service: string; amount: number; ai: boolean }[];
	byProject: { product: string; project: string; amount: number }[];
	byDay: { day: string; amount: number; aiAmount: number }[];
};

async function read<T>(query: string, tenantId: string): Promise<T[]> {
	if (!query.includes(tenantPredicate(tenantId))) throw new Error("A cloud spend query was about to run without its tenant filter.");
	const { data, err } = await dataCollector({ query }, "query", tenantId);
	if (err) {
		if (!/UNKNOWN_TABLE|doesn't exist/i.test(String(err))) consoleLog(`Cloud spend query failed: ${String(err).slice(0, 300)}`);
		return [];
	}
	return (Array.isArray(data) ? data : []) as T[];
}

const day = (d: Date) => d.toISOString().slice(0, 10);
const n = (v: unknown) => Number(v) || 0;
const round = (v: number) => Math.round(v * 100) / 100;

export const isAiService = (service: string) => CLOUD_AI_SERVICE.test(service);

export async function cloudSpend(tenantId: string, window: { start: Date; end: Date }): Promise<CloudSpend> {
	const t = tenantPredicate(tenantId);
	const range = `${t} AND ${CLOUD_SOURCES} AND day >= '${day(window.start)}' AND day <= '${day(window.end)}'`;
	const [byService, byProject, byDayItem] = await Promise.all([
		read<{ source: string; product: string; item: string; currency: string; amount: unknown }>(
			`SELECT source, product, item, any(currency) AS currency, sum(amount) AS amount FROM ${VENDOR_COSTS_TABLE} FINAL WHERE ${range}
			GROUP BY source, product, item ORDER BY amount DESC`,
			tenantId
		),
		read<{ product: string; project: string; amount: unknown }>(
			`SELECT product, project, sum(amount) AS amount FROM ${VENDOR_COSTS_TABLE} FINAL WHERE ${range}
			GROUP BY product, project ORDER BY amount DESC LIMIT 50`,
			tenantId
		),
		read<{ day: string; item: string; amount: unknown }>(
			`SELECT toString(day) AS day, item, sum(amount) AS amount FROM ${VENDOR_COSTS_TABLE} FINAL WHERE ${range}
			GROUP BY day, item ORDER BY day`,
			tenantId
		),
	]);

	let total = 0;
	let aiAmount = 0;
	let currency = "USD";
	const providers = new Map<string, { source: string; product: string; amount: number; aiAmount: number }>();
	const services: CloudSpend["byService"] = [];
	for (const row of byService) {
		const amount = n(row.amount);
		const ai = isAiService(row.item);
		total += amount;
		if (ai) aiAmount += amount;
		if (row.currency) currency = row.currency;
		const provider = providers.get(row.source) || { source: row.source, product: row.product, amount: 0, aiAmount: 0 };
		provider.amount += amount;
		if (ai) provider.aiAmount += amount;
		providers.set(row.source, provider);
		services.push({ product: row.product, service: row.item || "(no service)", amount: round(amount), ai });
	}

	const days = new Map<string, { amount: number; aiAmount: number }>();
	for (const row of byDayItem) {
		const entry = days.get(row.day) || { amount: 0, aiAmount: 0 };
		const amount = n(row.amount);
		entry.amount += amount;
		if (isAiService(row.item)) entry.aiAmount += amount;
		days.set(row.day, entry);
	}

	return {
		connected: byService.length > 0,
		currency,
		total: round(total),
		ai: { amount: round(aiAmount), share: total > 0 ? Math.round((aiAmount / total) * 1000) / 1000 : null },
		byProvider: Array.from(providers.values())
			.map((p) => ({ ...p, amount: round(p.amount), aiAmount: round(p.aiAmount) }))
			.sort((a, b) => b.amount - a.amount),
		byService: services.slice(0, 40),
		byProject: byProject.map((row) => ({ product: row.product, project: row.project || "(none)", amount: round(n(row.amount)) })),
		byDay: Array.from(days.entries())
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(([d, v]) => ({ day: d, amount: round(v.amount), aiAmount: round(v.aiAmount) })),
	};
}

// SHIELD: the cloud bill over time, independent of the page's time filter:
// this month so far and where it is heading, last month, the last 90 days
// day by day, and whether the last 30 days cost more or less than the 30
// before. Cloud billing lags by about a day, so today is shown but the pace
// and the comparison use complete days only.

export type CloudTrendDay = { day: string; amount: number; aiAmount: number };

export type CloudTrend = {
	/** The latest complete day: yesterday, UTC. */
	asOf: string;
	currency: string;
	/** How many complete days the chart and `totalRange` cover. */
	rangeDays: number;
	/** `rangeDays` complete days ending `asOf`, plus today so far; days with no bill are zero. */
	days: CloudTrendDay[];
	totalRange: number;
	monthToDate: { month: string; amount: number; projected: number | null };
	lastMonth: { month: string; amount: number };
	last30: number;
	prior30: number;
	/** last30 / prior30 - 1, or null when there is nothing to compare with. */
	change: number | null;
	direction: "up" | "down" | "flat" | null;
};

/** Within ±5% is "flat": cloud bills wobble by that much from day to day. */
const FLAT = 0.05;

const addDays = (d: Date, days: number) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + days));
const monthOf = (d: Date) => d.toISOString().slice(0, 7);


/** The trend from daily totals. Pure, so the arithmetic can be tested. */
export function summarizeCloudTrend(rows: CloudTrendDay[], now: Date, currency = "USD", rangeDays = DEFAULT_CLOUD_RANGE): CloudTrend {
	const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
	const asOf = addDays(today, -1);
	const byDay = new Map(rows.map((r) => [r.day, r]));
	const at = (d: Date) => byDay.get(day(d)) ?? { day: day(d), amount: 0, aiAmount: 0 };
	const sum = (from: Date, to: Date) => {
		let total = 0;
		for (let d = from; d <= to; d = addDays(d, 1)) total += at(d).amount;
		return round(total);
	};

	const days: CloudTrendDay[] = [];
	for (let d = addDays(asOf, -(rangeDays - 1)); d <= today; d = addDays(d, 1)) {
		const r = at(d);
		days.push({ day: day(d), amount: round(r.amount), aiAmount: round(r.aiAmount) });
	}

	const monthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
	const daysInMonth = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 0)).getUTCDate();
	const completeDays = today.getUTCDate() - 1;
	const completeSoFar = completeDays > 0 ? sum(monthStart, asOf) : 0;
	const prevMonthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));

	const last30 = sum(addDays(asOf, -29), asOf);
	const prior30 = sum(addDays(asOf, -59), addDays(asOf, -30));
	const change = prior30 > 0 ? Math.round((last30 / prior30 - 1) * 1000) / 1000 : null;

	return {
		asOf: day(asOf),
		currency,
		rangeDays,
		days,
		totalRange: sum(addDays(asOf, -(rangeDays - 1)), asOf),
		monthToDate: {
			month: monthOf(today),
			amount: sum(monthStart, today),
			projected: completeDays > 0 ? round((completeSoFar / completeDays) * daysInMonth) : null,
		},
		lastMonth: { month: monthOf(prevMonthStart), amount: sum(prevMonthStart, addDays(monthStart, -1)) },
		last30,
		prior30,
		change,
		direction: change === null ? null : Math.abs(change) < FLAT ? "flat" : change > 0 ? "up" : "down",
	};
}

export async function cloudTrend(tenantId: string, now = new Date(), rangeDays = DEFAULT_CLOUD_RANGE): Promise<CloudTrend> {
	const t = tenantPredicate(tenantId);
	// Enough for the chart, the two 30-day spans and last month.
	const from = day(addDays(now, -(Math.max(rangeDays, 62) + 2)));
	const rows = await read<{ day: string; item: string; currency: string; amount: unknown }>(
		`SELECT toString(day) AS day, item, any(currency) AS currency, sum(amount) AS amount FROM ${VENDOR_COSTS_TABLE} FINAL
		WHERE ${t} AND ${CLOUD_SOURCES} AND day >= '${from}'
		GROUP BY day, item`,
		tenantId
	);
	const days = new Map<string, CloudTrendDay>();
	let currency = "USD";
	for (const row of rows) {
		const entry = days.get(row.day) || { day: row.day, amount: 0, aiAmount: 0 };
		const amount = n(row.amount);
		entry.amount += amount;
		if (isAiService(row.item)) entry.aiAmount += amount;
		if (row.currency) currency = row.currency;
		days.set(row.day, entry);
	}
	return summarizeCloudTrend(Array.from(days.values()), now, currency, rangeDays);
}
