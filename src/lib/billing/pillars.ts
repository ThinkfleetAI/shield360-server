import type { ModuleId } from "@/lib/modules/catalog";
import {
	COVERED_TYPE_ORDER,
	COVERED_TYPES,
	PILLAR_OVERAGE_RATES,
	SAAS_MODULE_ADD_ONS,
	SECURITY_UNIT_PRICES,
	type SaasCatalog,
	type SaasMeterId,
	type SaasModuleAddOn,
	type SaasTier,
} from "@/lib/base316/plans";

// SHIELD: four-pillar billing — what Settings → Billing shows per pillar:
// included against used, and the overage the month is heading for, in
// dollars. Pure and client-safe: the server builds the view
// (lib/base316/pillar-usage.ts), the page renders it.
//
// The dollars are estimates (the bill is Base316's invoice): SUM meters are
// projected to the period's end at the rate so far; MAX meters (protected apps,
// computers) are the count so far. Free is hard-capped, so it never has an
// overage, only a cap.
//
// Annual subscriptions (OWNER: 2026-11-18) are billed for usage once, at the
// end of the year: the SUM meters are measured year to date against the
// year's allowance (monthly × 12) and projected to the year's end, with the
// month to date beside them, and the page warns at 80% / 100% of the year's
// allowance, so the year-end bill is never a surprise. Counted units are a
// month's count, at a year's price per unit.

export type PillarId = "engineering" | "security" | "finance" | "compliance_risk";
export const PILLAR_ORDER: readonly PillarId[] = Object.freeze(["engineering", "security", "finance", "compliance_risk"] as PillarId[]);

export const PILLARS: Readonly<Record<PillarId, { addOn: SaasModuleAddOn; modules: readonly ModuleId[]; meters: readonly SaasMeterId[] }>> = Object.freeze({
	engineering: { addOn: "engineering", modules: SAAS_MODULE_ADD_ONS.engineering.modules, meters: ["spans", "logGb", "metricSamples"] },
	security: { addOn: "security", modules: SAAS_MODULE_ADD_ONS.security.modules, meters: ["protectedApps"] },
	finance: { addOn: "cost", modules: SAAS_MODULE_ADD_ONS.cost.modules, meters: [] },
	compliance_risk: { addOn: "compliance_risk", modules: SAAS_MODULE_ADD_ONS.compliance_risk.modules, meters: ["computers"] },
});

/**
 * SHIELD: security-first pricing (OWNER 2026-11-20) — on the security plans
 * Security is the core every tier holds, counting the six covered types; the
 * Engineering plugin carries the usage meters; Finance and Compliance & Risk
 * are flat (Compliance & Risk reuses the computers Security counts).
 */
export const SECURITY_PILLARS: Readonly<Record<PillarId, { addOn: SaasModuleAddOn | null; modules: readonly ModuleId[]; meters: readonly SaasMeterId[] }>> = Object.freeze({
	engineering: { addOn: "plugin_engineering", modules: SAAS_MODULE_ADD_ONS.plugin_engineering.modules, meters: ["spans", "logGb", "metricSamples"] },
	security: { addOn: null, modules: ["security"], meters: COVERED_TYPE_ORDER.map((type) => COVERED_TYPES[type].meter) },
	finance: { addOn: "plugin_finance", modules: SAAS_MODULE_ADD_ONS.plugin_finance.modules, meters: [] },
	compliance_risk: { addOn: "plugin_compliance_risk", modules: SAAS_MODULE_ADD_ONS.plugin_compliance_risk.modules, meters: [] },
});

/** USD per unit above the included amount (the legacy plans' rates). */
export const METER_UNIT_PRICE: Readonly<Record<SaasMeterId, number>> = Object.freeze({
	spans: PILLAR_OVERAGE_RATES.spansPerMillion / 1_000_000,
	logGb: PILLAR_OVERAGE_RATES.logsPerGb,
	metricSamples: PILLAR_OVERAGE_RATES.metricSamplesPerMillion / 1_000_000,
	protectedApps: PILLAR_OVERAGE_RATES.protectedApp,
	computers: PILLAR_OVERAGE_RATES.computer,
	// SHIELD: security-first pricing — never billed on a legacy plan; listed at the security rate.
	hosts: Number(SECURITY_UNIT_PRICES.hosts),
	mailboxes: Number(SECURITY_UNIT_PRICES.mailboxes),
	edgeInstances: Number(SECURITY_UNIT_PRICES.edgeInstances),
	aiAgents: Number(SECURITY_UNIT_PRICES.aiAgents),
});

/** SHIELD: security-first pricing — USD per unit above the included amount on a catalog's plans. */
export const meterUnitPrice = (id: SaasMeterId, catalog: SaasCatalog = "legacy"): number => (catalog === "security" ? Number(SECURITY_UNIT_PRICES[id]) : METER_UNIT_PRICE[id]);

/** USD per counted unit (protected app, computer) on an annual plan: a year of it, as the add-ons are priced. */
export const ANNUAL_UNIT_MONTHS = 10;

/** Meters counted as the month's distinct count so far, not a running sum. */
export const COUNT_METERS: readonly SaasMeterId[] = Object.freeze(["protectedApps", "computers", "hosts", "mailboxes", "edgeInstances", "aiAgents"] as SaasMeterId[]);

export type MeterState = "ok" | "warning" | "reached" | "over";

export type MeterView = {
	id: SaasMeterId;
	used: number;
	/** Null: unlimited. */
	included: number | null;
	/** The month's end at the rate so far (SUM meters), or the count (MAX meters); null before there is a rate. */
	projected: number | null;
	percent: number | null;
	/** SHIELD: annual plans — the month so far, shown beside the year to date (`used`). */
	monthToDate?: number;
	/** Units above the included amount at the projection, and what they would cost (estimated). Free: always 0. */
	overageUnits: number;
	overageUsd: number;
	state: MeterState;
};

export type PillarView = { id: PillarId; held: boolean; meters: MeterView[]; overageUsd: number };

export type PillarBanner =
	| "free_cap_warning"
	| "free_cap_reached"
	| "protected_apps_over"
	| "computers_over"
	| "annual_allowance_warning"
	| "annual_allowance_reached"
	| "ceiling_warning"
	| "ceiling_reached"
	// SHIELD: security-first pricing — a covered type past its included count on a paid plan (billed, never stopped).
	| "covered_over";

/** SHIELD: four-pillar billing — a paid plan's abuse ceiling for one signal this period (logs in GB). */
export type CeilingView = { signal: "spans" | "logs" | "metrics"; ceiling: number; used: number; percent: number; reached: boolean; periodEnd: string };

export type PillarUsageView =
	| { mode: "self_hosted" }
	| {
			mode: "saas";
			/** SHIELD: security-first pricing — which catalog's plan the view is of. */
			catalog: SaasCatalog;
			month: string;
			tier: SaasTier | null;
			free: boolean;
			/** The subscription's billing interval: annual usage is measured and billed over the year. */
			interval: "monthly" | "annual";
			/** The period the usage is measured over (annual: the subscription year), ISO dates. */
			periodStart: string | null;
			periodEnd: string | null;
			/** Always true until Base316 invoices the period. */
			estimated: true;
			pillars: PillarView[];
			totalOverageUsd: number;
			banners: PillarBanner[];
			protectedApps: string[];
			/** SHIELD: four-pillar billing — the abuse ceilings at 50% or more; data past a reached one is dropped. */
			ceilings: CeilingView[];
	  };

/** `used`, `included` and `projected` are over the period (annual: the year); `monthToDate` is shown beside them. */
export type MeterInput = { used: number; included: number | null; projected: number | null; monthToDate?: number };

const WARN_PERCENT = 80;
const cents = (usd: number) => Math.round(usd * 100) / 100;

/** One meter's view. Pure. */
export function meterView(id: SaasMeterId, input: MeterInput, free: boolean, annual = false, catalog: SaasCatalog = "legacy"): MeterView {
	const { used, included } = input;
	const projected = COUNT_METERS.includes(id) ? used : input.projected;
	const percent = included === null ? null : included > 0 ? Math.round((used / included) * 1000) / 10 : used > 0 ? 100 : 0;
	const basis = Math.max(used, projected ?? used);
	const overageUnits = free || included === null ? 0 : Math.max(0, basis - included);
	const unitPrice = annual && COUNT_METERS.includes(id) ? meterUnitPrice(id, catalog) * ANNUAL_UNIT_MONTHS : meterUnitPrice(id, catalog);
	const overageUsd = cents(overageUnits * unitPrice);
	const state: MeterState =
		percent === null ? "ok" : !free && used > (included ?? 0) ? "over" : percent >= 100 ? "reached" : percent >= WARN_PERCENT ? "warning" : "ok";
	return { id, used, included, projected, percent, ...(input.monthToDate === undefined ? {} : { monthToDate: input.monthToDate }), overageUnits, overageUsd, state };
}

/** Which pillars the organization holds, from its modules. Pure. */
export function heldPillars(modules: readonly ModuleId[], catalog: SaasCatalog = "legacy"): Set<PillarId> {
	const pillars = catalog === "security" ? SECURITY_PILLARS : PILLARS;
	return new Set(PILLAR_ORDER.filter((id) => pillars[id].modules.some((m) => modules.includes(m))));
}

/** The whole view. Pure. */
export function buildPillarUsageView(input: {
	month: string;
	tier: SaasTier | null;
	free: boolean;
	modules: readonly ModuleId[];
	/** SHIELD: security-first pricing — a meter not given is not shown (the legacy view has five). */
	meters: Partial<Record<SaasMeterId, MeterInput>>;
	protectedApps?: string[];
	interval?: "monthly" | "annual";
	periodStart?: string | null;
	periodEnd?: string | null;
	ceilings?: CeilingView[];
	/** SHIELD: security-first pricing — the catalog (default legacy). */
	catalog?: SaasCatalog;
}): PillarUsageView {
	const catalog = input.catalog ?? "legacy";
	const definitions = catalog === "security" ? SECURITY_PILLARS : PILLARS;
	const held = heldPillars(input.modules, catalog);
	const annual = input.interval === "annual" && !input.free;
	const pillars = PILLAR_ORDER.map((id): PillarView => {
		// SHIELD: security-first pricing — Engineering usage is billed only with the plugin (lib/billing/usage-recorder.ts).
		const unbilled = input.free || (catalog === "security" && id === "engineering" && !held.has("engineering"));
		const meters = definitions[id].meters.flatMap((meter) => {
			const given = input.meters[meter];
			return given ? [meterView(meter, given, unbilled, annual, catalog)] : [];
		});
		return { id, held: held.has(id), meters, overageUsd: cents(meters.reduce((sum, m) => sum + m.overageUsd, 0)) };
	});
	const all = pillars.flatMap((p) => p.meters);
	const banners: PillarBanner[] = [];
	if (input.free) {
		// SHIELD: security-first pricing — on the security Free, the covered types are hard caps too.
		const capped = catalog === "security" ? all : pillars[0].meters;
		if (capped.some((m) => m.state === "reached")) banners.push("free_cap_reached");
		else if (capped.some((m) => m.state === "warning")) banners.push("free_cap_warning");
	} else if (catalog === "security") {
		if (all.some((m) => COUNT_METERS.includes(m.id) && m.state === "over")) banners.push("covered_over");
	} else {
		if (all.some((m) => m.id === "protectedApps" && m.state === "over")) banners.push("protected_apps_over");
		if (all.some((m) => m.id === "computers" && m.state === "over")) banners.push("computers_over");
	}
	if (!input.free) {
		// The year's usage is billed once, at its end: say so as it nears the allowance.
		if (annual) {
			const yearly = all.filter((m) => !COUNT_METERS.includes(m.id));
			if (yearly.some((m) => (m.percent ?? 0) >= 100)) banners.push("annual_allowance_reached");
			else if (yearly.some((m) => (m.percent ?? 0) >= WARN_PERCENT)) banners.push("annual_allowance_warning");
		}
	}
	const ceilings = input.ceilings ?? [];
	if (ceilings.some((c) => c.reached)) banners.unshift("ceiling_reached");
	else if (ceilings.some((c) => c.percent >= 90)) banners.unshift("ceiling_warning");
	return {
		mode: "saas",
		catalog,
		month: input.month,
		tier: input.tier,
		free: input.free,
		interval: annual ? "annual" : "monthly",
		periodStart: input.periodStart ?? null,
		periodEnd: input.periodEnd ?? null,
		estimated: true,
		pillars,
		totalOverageUsd: cents(pillars.reduce((sum, p) => sum + p.overageUsd, 0)),
		banners,
		protectedApps: input.protectedApps ?? [],
		ceilings: input.ceilings ?? [],
	};
}
