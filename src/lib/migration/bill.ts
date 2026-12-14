// A namespace import: plans.ts is a table of prices and allowances, not of pages.
import * as plans from "@/lib/base316/plans";
import type { SaasTier } from "@/lib/base316/plans";

const { MODULE_LIST_PRICES, SAAS_ADD_ONS, SAAS_ALLOWANCES, SAAS_TIERS, SAAS_TIER_ORDER } = plans;

// SHIELD: migration — "your bill": what they pay Datadog now, against what
// the same footprint costs on Shield360 Cloud's published plans (base tier
// plus add-ons, lib/base316/plans.ts).
//
// The Datadog side is the monthly amount they enter, or, failing that, an
// estimate from list prices (DATADOG_LIST_PRICES: public on-demand list
// prices, annual commitments and contracts are lower) for the hosts, APM
// hosts, custom metrics and log volume they enter. The Shield360 side is the
// cheapest tier whose allowances plus add-ons cover the footprint. Both are
// estimates and labeled so: list prices change, and the Observability
// module's own list price is still a placeholder (MODULE_LIST_PRICES). Pure.

export type BillInput = {
	/** What they pay Datadog a month, USD; when given it is used as is. */
	monthlyBill?: number | null;
	hosts?: number | null;
	apmHosts?: number | null;
	customMetrics?: number | null;
	logGb?: number | null;
	/** Production apps (services) to monitor; defaults to the APM hosts. */
	apps?: number | null;
	/** Spans a month, in millions. */
	spansMillions?: number | null;
};

/** Datadog's public list prices, USD a month (on demand). Estimates, labeled as such. */
export const DATADOG_LIST_PRICES = Object.freeze({
	infraPerHost: 18,
	apmPerHost: 36,
	/** Custom metrics included per infrastructure host. */
	customMetricsPerHost: 100,
	/** Per custom metric above the included ones. */
	customMetricOverage: 0.05,
	/** Ingest plus 15-day indexing, per GB (about a million events). */
	logsPerGb: 1.8,
	asOf: "2026-11",
});

export type BillLine = { key: "infra" | "apm" | "custom_metrics" | "logs" | "base" | "apps" | "computers" | "spans" | "logs_addon"; quantity: number; monthly: number };

export type BillEstimate = {
	datadog: { monthly: number; source: "entered" | "estimated"; lines: BillLine[] };
	shield360: { tier: SaasTier; tierName: string; monthly: number; lines: BillLine[]; retentionDays: number | null };
	savings: number;
	savingsPercent: number | null;
	/** True while the Observability module's list price is a placeholder (equal to Developer's). */
	observabilityPricePlaceholder: boolean;
	pricesAsOf: string;
};

const n = (v: number | null | undefined, max = 1e9) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(v, max) : 0);
const round2 = (v: number) => Math.round(v * 100) / 100;

/** The Datadog side: entered, or estimated from list prices. */
export function datadogMonthly(input: BillInput): BillEstimate["datadog"] {
	const hosts = Math.ceil(n(input.hosts, 1e6));
	const apmHosts = Math.ceil(n(input.apmHosts, 1e6));
	const custom = Math.ceil(n(input.customMetrics, 1e9));
	const logGb = n(input.logGb, 1e9);
	const included = hosts * DATADOG_LIST_PRICES.customMetricsPerHost;
	const lines: BillLine[] = [
		{ key: "infra", quantity: hosts, monthly: round2(hosts * DATADOG_LIST_PRICES.infraPerHost) },
		{ key: "apm", quantity: apmHosts, monthly: round2(apmHosts * DATADOG_LIST_PRICES.apmPerHost) },
		{ key: "custom_metrics", quantity: custom, monthly: round2(Math.max(0, custom - included) * DATADOG_LIST_PRICES.customMetricOverage) },
		{ key: "logs", quantity: logGb, monthly: round2(logGb * DATADOG_LIST_PRICES.logsPerGb) },
	];
	const entered = n(input.monthlyBill, 1e9);
	if (entered > 0) return { monthly: round2(entered), source: "entered", lines };
	return { monthly: round2(lines.reduce((s, l) => s + l.monthly, 0)), source: "estimated", lines };
}

function tierCost(tier: SaasTier, need: { apps: number; computers: number; spans: number; logGb: number }): { monthly: number; lines: BillLine[] } {
	const a = SAAS_ALLOWANCES[tier];
	const over = (needed: number, allowed: number | null, unit: number) => (allowed === null ? 0 : Math.max(0, Math.ceil((needed - allowed) / unit)));
	const apps = over(need.apps, a.productionApps, SAAS_ADD_ONS.apps.unitAmount);
	const computers = over(need.computers, a.computers, SAAS_ADD_ONS.computers.unitAmount);
	const spans = over(need.spans, a.telemetrySpansPerMonth, SAAS_ADD_ONS.spans.unitAmount);
	const logs = over(need.logGb, a.logGbPerMonth, SAAS_ADD_ONS.logs.unitAmount);
	const lines: BillLine[] = [
		{ key: "base", quantity: 1, monthly: SAAS_TIERS[tier].monthlyBase },
		{ key: "apps", quantity: apps, monthly: apps * SAAS_ADD_ONS.apps.monthlyPerUnit },
		{ key: "computers", quantity: computers, monthly: computers * SAAS_ADD_ONS.computers.monthlyPerUnit },
		{ key: "spans", quantity: spans * SAAS_ADD_ONS.spans.unitAmount, monthly: spans * SAAS_ADD_ONS.spans.monthlyPerUnit },
		{ key: "logs_addon", quantity: logs * SAAS_ADD_ONS.logs.unitAmount, monthly: logs * SAAS_ADD_ONS.logs.monthlyPerUnit },
	];
	return { monthly: round2(lines.reduce((s, l) => s + l.monthly, 0)), lines };
}

/** The cheapest Shield360 Cloud tier (with add-ons) for the footprint. */
export function shield360Monthly(input: BillInput): BillEstimate["shield360"] {
	const need = {
		apps: Math.max(1, Math.ceil(n(input.apps, 1e6) || n(input.apmHosts, 1e6) || 1)),
		computers: Math.ceil(n(input.hosts, 1e6)),
		spans: Math.ceil(n(input.spansMillions, 1e6) * 1_000_000),
		logGb: n(input.logGb, 1e9),
	};
	let best: BillEstimate["shield360"] | null = null;
	for (const tier of SAAS_TIER_ORDER) {
		const cost = tierCost(tier, need);
		if (!best || cost.monthly < best.monthly) best = { tier, tierName: SAAS_TIERS[tier].name, monthly: cost.monthly, lines: cost.lines, retentionDays: SAAS_ALLOWANCES[tier].retentionDays };
	}
	return best as BillEstimate["shield360"];
}

export function estimateBill(input: BillInput): BillEstimate {
	const datadog = datadogMonthly(input);
	const shield360 = shield360Monthly(input);
	const savings = round2(datadog.monthly - shield360.monthly);
	return {
		datadog,
		shield360,
		savings,
		savingsPercent: datadog.monthly > 0 ? Math.round((savings / datadog.monthly) * 1000) / 10 : null,
		observabilityPricePlaceholder: MODULE_LIST_PRICES.observability.perUnitMonthly === MODULE_LIST_PRICES.developer.perUnitMonthly,
		pricesAsOf: DATADOG_LIST_PRICES.asOf,
	};
}
