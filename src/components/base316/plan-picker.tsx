"use client";

import { useMemo, useState } from "react";
import { usePlans } from "@base316/react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import getMessage from "@/constants/messages";
import {
	SAAS_ALLOWANCE_FEATURES,
	SAAS_ALLOWANCE_KEYS,
	SAAS_ANNUAL_MONTHS,
	SAAS_TIER_ORDER,
	saasPlanKey,
	type BillingInterval,
	type SaasAllowanceKey,
	type SaasAllowances,
	type SaasTier,
	// SHIELD: security-first pricing.
	COVERED_TYPES,
	COVERED_TYPE_ORDER,
	LEGACY_SAAS_ALLOWANCE_KEYS,
	allowancesOfCatalog,
	securityPlanKey,
	tiersOfCatalog,
	type SaasCatalog,
} from "@/lib/base316/plans";
import type { ModuleId } from "@/lib/modules/catalog";
import AddOns, { allowanceText, formatMoney as money } from "./add-ons";
import { choosePlan } from "./choose-plan";

/**
 * SHIELD: plans (SaaS base + add-ons) — what the Billing page sells: Free,
 * Team and Business, with a monthly / annual switch, and on a paid tier the
 * module add-ons (Cost, Compliance, Security, the Governance bundle) and the
 * add-ons for apps, computers, telemetry and logs (add-ons.tsx: Base316
 * addons on the same subscription).
 *
 * Prices and included amounts are read from Base316's published plans (their
 * prices and entitlements), so what a card says is what is charged and
 * granted; a plan not published yet shows the default amounts and cannot be
 * chosen. Which plan the organisation holds comes from Shield360's plan
 * record (`current`). Anything else published (Enterprise, the per-computer
 * tiers, module plans) is not offered. Choosing goes through the server
 * (choosePlan → api/billing/purchase).
 */

type Plan = NonNullable<ReturnType<typeof usePlans>["plans"]>[number];

/** What the organisation holds, from the server's plan record. */
export type BillingContext = {
	saasTier: SaasTier | null;
	interval: BillingInterval | null;
	/** When the current period ends (a scheduled add-on decrease takes effect then). */
	currentPeriodEnd?: string | null;
	/** SHIELD: plans (SaaS module add-ons) — the modules held now (the plan's and its add-ons'). Presentation only. */
	modules?: ModuleId[];
	/** SHIELD: security-first pricing — the catalog of the plan held (legacy until a security plan is chosen). */
	catalog?: SaasCatalog;
};

/**
 * SHIELD: security-first pricing — what a plan card lists. Security: the six
 * covered types, then what every tier includes (and Business's extras).
 * Legacy: the allowances it was sold with. Pure.
 */
export function planCardLines(m: ReturnType<typeof getMessage>, catalog: SaasCatalog, tier: SaasTier, included: SaasAllowances): string[] {
	const text = allowanceText(m);
	if (catalog === "legacy") return LEGACY_SAAS_ALLOWANCE_KEYS.map((key) => text[key](included[key]));
	const lines = COVERED_TYPE_ORDER.map((type) => text[COVERED_TYPES[type].allowance](included[COVERED_TYPES[type].allowance]));
	lines.push(m.BILLING_SECURITY_CORE);
	if (tiersOfCatalog("security")[tier].features.includes("red_team")) lines.push(m.BILLING_SECURITY_BUSINESS_EXTRAS);
	return lines;
}

const priceOf = (plan: Plan) => (plan.prices.find((p) => p.featureId === null) ?? plan.prices[0])?.amount ?? null;

/** An entitlement's limit for one allowance: a number, null for unlimited, undefined when the plan has none. */
function limitOf(plan: Plan | null, key: SaasAllowanceKey): number | null | undefined {
	const row = plan?.entitlements.find((e) => e.featureKey === SAAS_ALLOWANCE_FEATURES[key]);
	if (!row) return undefined;
	if (row.limit === null) return null;
	const value = Number(row.limit);
	return Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined;
}

/** A tier's included amounts: the published plan's, else the catalog's defaults. */
function includedOf(tier: SaasTier, plan: Plan | null, catalog: SaasCatalog = "legacy"): SaasAllowances {
	const out = { ...allowancesOfCatalog(catalog)[tier] };
	for (const key of SAAS_ALLOWANCE_KEYS) {
		const value = limitOf(plan, key);
		if (value !== undefined) out[key] = value;
	}
	return out;
}

export default function PlanPicker({ current }: { current?: BillingContext }) {
	const m = getMessage();
	const { plans, error } = usePlans();
	const held = current ?? { saasTier: null, interval: null };
	const [interval, setInterval] = useState<BillingInterval>(held.interval ?? "monthly");
	const [busy, setBusy] = useState<string | null>(null);

	const byKey = useMemo(() => new Map((plans ?? []).map((p) => [p.key, p])), [plans]);

	if (error) return <p className="text-sm text-stone-500 dark:text-stone-400">{m.BILLING_PLANS_UNAVAILABLE}</p>;
	if (!plans) return <p className="text-sm text-stone-500 dark:text-stone-400">{m.BILLING_PLANS_LOADING}</p>;

	const choose = async (planVersionId: string) => {
		setBusy(planVersionId);
		try {
			await choosePlan(planVersionId);
		} finally {
			setBusy(null);
		}
	};

	// No subscription is Free.
	const currentTier: SaasTier = held.saasTier ?? "free";
	const heldCatalog: SaasCatalog = held.catalog ?? "legacy";
	// SHIELD: security-first pricing — the security plans once Base316 sells them (or the organization is on one); the legacy ones until then.
	const published = (keyOf: (tier: SaasTier, interval: BillingInterval) => string) =>
		SAAS_TIER_ORDER.some((tier) => byKey.has(keyOf(tier, "monthly")) || byKey.has(keyOf(tier, "annual")));
	const catalog: SaasCatalog = heldCatalog === "security" || published(securityPlanKey) ? "security" : "legacy";
	const keyOf = catalog === "security" ? securityPlanKey : saasPlanKey;
	const heldKeyOf = heldCatalog === "security" ? securityPlanKey : saasPlanKey;
	const anyPublished = published(keyOf);
	const paid = currentTier === "team" || currentTier === "business";
	// Add-ons are billed on the plan's own interval (Base316 offers only those).
	const currentBase = byKey.get(heldKeyOf(currentTier, held.interval ?? "monthly")) ?? null;
	const included = includedOf(currentTier, currentBase, heldCatalog);
	const onLegacy = catalog === "security" && heldCatalog === "legacy" && held.saasTier !== null && held.saasTier !== "free";

	return (
		<section id="billing-plans" className="flex flex-col gap-4" data-testid="billing-plan-picker">
			<Tabs value={interval} onValueChange={(value) => setInterval(value as BillingInterval)}>
				<TabsList>
					<TabsTrigger value="monthly">{m.BILLING_PLANS_MONTHLY}</TabsTrigger>
					<TabsTrigger value="annual">{m.BILLING_PLANS_ANNUAL}</TabsTrigger>
				</TabsList>
			</Tabs>
			{onLegacy ? (
				<p className="rounded-md border border-stone-200 p-3 text-sm text-stone-700 dark:border-stone-800 dark:text-stone-200" data-testid="billing-legacy-plan">
					{m.BILLING_LEGACY_PLAN_NOTE}
				</p>
			) : null}
			{!anyPublished ? (
				<p className="text-sm text-stone-500 dark:text-stone-400" data-testid="billing-plans-empty">
					{m.BILLING_PLANS_EMPTY}
				</p>
			) : null}
			<div className="grid gap-4 md:grid-cols-3">
				{SAAS_TIER_ORDER.map((tier) => {
					const definition = tiersOfCatalog(catalog)[tier];
					const plan = byKey.get(keyOf(tier, interval)) ?? null;
					const annual = tier !== "free" && interval === "annual";
					const fallbackPrice = definition.monthlyBase * (annual ? SAAS_ANNUAL_MONTHS : 1);
					const isCurrent = heldCatalog === catalog && tier === currentTier && (tier === "free" || held.interval === interval);
					return (
						<PlanCard
							key={tier}
							testId={`billing-plan-${tier}`}
							name={plan?.name ?? (catalog === "security" ? m.BILLING_PLAN_DISPLAY_NAME(definition.name) : definition.name)}
							description={plan?.description ?? definition.description}
							price={tier === "free" ? m.BILLING_PLAN_FREE : money(plan ? priceOf(plan) : fallbackPrice, plan?.currency ?? "USD")}
							cadence={tier === "free" ? m.BILLING_PLAN_FREE_CADENCE : m.BILLING_PLAN_BASE_CADENCE(annual)}
							trial={plan?.trialDays && tier !== currentTier ? m.BILLING_PLAN_TRIAL(plan.trialDays) : null}
							lines={planCardLines(m, catalog, tier, includedOf(tier, plan, catalog))}
							current={isCurrent}
							// The same tier on the other interval is a change, not the current plan.
							sameTier={heldCatalog === catalog && tier === currentTier && !isCurrent}
							available={Boolean(plan)}
							busy={Boolean(plan) && busy === plan?.planVersionId}
							onChoose={() => (plan ? choose(plan.planVersionId) : undefined)}
						/>
					);
				})}
			</div>
			<AddOns
				paid={paid}
				included={included}
				interval={held.interval ?? "monthly"}
				modules={held.modules ?? []}
				catalog={heldCatalog}
				// SHIELD: security-first pricing — plugins on any live security plan, Free included.
				pluginsOpen={heldCatalog === "security" && held.saasTier !== null}
			/>
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.BILLING_PLAN_ENTERPRISE}</p>
		</section>
	);
}

function PlanCard(props: {
	testId: string;
	name: string;
	description: string | null;
	price: string;
	cadence: string;
	trial?: string | null;
	lines: string[];
	current: boolean;
	sameTier?: boolean;
	available: boolean;
	busy: boolean;
	onChoose: () => void;
}) {
	const m = getMessage();
	return (
		<div
			className={`flex flex-col gap-3 rounded-md border p-4 ${
				props.current ? "border-primary" : "border-stone-200 dark:border-stone-800"
			}`}
			data-testid={props.testId}
		>
			<div className="flex flex-col gap-1">
				<h3 className="text-base font-semibold">{props.name}</h3>
				{props.description ? <p className="text-sm text-stone-600 dark:text-stone-300">{props.description}</p> : null}
			</div>
			<div className="flex flex-col">
				<span className="text-2xl font-semibold">{props.price}</span>
				<span className="text-xs text-stone-500 dark:text-stone-400">{props.cadence}</span>
				{props.trial ? <span className="text-xs text-green-700 dark:text-green-400">{props.trial}</span> : null}
			</div>
			<div className="flex grow flex-col gap-1">
				<span className="text-xs font-medium text-stone-500 dark:text-stone-400">{m.BILLING_PLAN_INCLUDES}</span>
				<ul className="flex flex-col gap-1 text-sm text-stone-700 dark:text-stone-300">
					{props.lines.map((line) => (
						<li key={line}>{line}</li>
					))}
				</ul>
			</div>
			{props.current ? (
				<span className="text-sm font-medium text-primary">{m.BILLING_PLAN_CURRENT}</span>
			) : !props.available ? (
				<Button disabled variant="outline">
					{m.BILLING_PLAN_NOT_ON_SALE}
				</Button>
			) : (
				<Button onClick={props.onChoose} disabled={props.busy} variant={props.sameTier ? "outline" : "default"}>
					{props.busy ? m.BILLING_PLAN_WORKING : m.BILLING_PLAN_CHOOSE}
				</Button>
			)}
		</div>
	);
}
