import { notFound } from "next/navigation";
import { getServerSession } from "next-auth/next";
import { CreditCard } from "lucide-react";
import { authOptions } from "@/app/auth";
import { base316Config, usesBase316 } from "@/lib/base316/config";
import { Base316Panel } from "@/components/base316/panel";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import { PRIMARY_BACKGROUND } from "@/constants/common-classes";
// SHIELD: product modules — which modules the subscription includes.
import ModuleSummary from "@/components/module-summary";
// SHIELD: hosted fair use — usage against the plan's allowances this month.
import FairUseUsage from "@/components/base316/fair-use-usage";
// SHIELD: usage metering — monitored people and production apps against the plan.
import UsageMeters from "@/components/(playground)/settings/usage/usage-meters";
// SHIELD: plans — Base316's billing components only when they show this organisation.
import { billingAccountFor } from "@/lib/base316/billing-account";
import { getPlanRecord, planSnapshot } from "@/lib/base316/plan-record";
import { PLANS } from "@/lib/base316/plans";
// SHIELD: plans (SaaS base + add-ons) — the tier and add-ons held, and the allowances.
import PlanAllowances from "@/components/base316/plan-allowances";
// SHIELD: app limits (SaaS) — the production apps counted this month and those refused.
import AppLimitsPanel from "@/components/base316/app-limits-panel";
// SHIELD: four-pillar billing — usage per area, included against used, projected overage.
import PillarUsage from "@/components/base316/pillar-usage";
import { allowanceUsage, billingContextOf } from "@/lib/base316/plan-usage";
import { getCurrentOrganisation } from "@/lib/organisation";
import getMessage from "@/constants/messages";
// SHIELD: cloud marketplaces — a subscription a cloud marketplace bills.
import { cloudOfBilledThrough } from "@/lib/base316/marketplace/landing";

/**
 * Plans and invoices are Base316's, so this page exists only where Base316
 * does.
 */
export default async function Page() {
	if (!usesBase316()) {
		notFound();
	}

	const { publishableKey, apiUrl } = base316Config();
	const m = getMessage();

	// SHIELD: plans — Base316's billing components are given the organisation's
	// own Base316 tenant, so they show and change its billing. An organisation
	// with no tenant on record would get the person's own (oldest) account, so
	// there they are shown only when that is this organisation's customer
	// (lib/base316/billing-account); otherwise its plan comes from Shield360's
	// record, the one its limits use, and the components and their Cancel are not shown.
	const [session, organisation] = await Promise.all([
		getServerSession(authOptions).catch(() => null),
		getCurrentOrganisation().catch(() => null),
	]);
	const record = organisation ? await getPlanRecord(organisation.id).catch(() => null) : null;
	const tenant = record?.base316OrganizationId ?? null;
	// SHIELD: plans — usage is measured against a plan, so it is shown once
	// there is one (Free included), not to an organisation still choosing.
	const subscribed = Boolean(record?.base316SubscriptionId);
	const token = (session as { base316Token?: string } | null)?.base316Token;
	const account = tenant
		? "this-organisation"
		: organisation
			? await billingAccountFor(organisation.id, token)
			: "unknown";
	// SHIELD: plans (SaaS) — the snapshot is read either way: the picker marks the tier held from it.
	const snapshot = organisation ? await planSnapshot(organisation.id).catch(() => null) : null;
	const used = subscribed && snapshot && organisation ? await allowanceUsage(organisation.id) : null;
	// SHIELD: cloud marketplaces — billed on a cloud bill: changes are made there, so Base316's purchase controls are not shown.
	const billedCloud = cloudOfBilledThrough(record?.billedThrough);
	const plan = account === "this-organisation" && !billedCloud ? null : snapshot;

	return (
		<div className="flex w-full flex-1 flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow="Settings"
				title="Billing & subscription"
				description="The plan this organization is on, what it could move to, and what it has been charged."
				icon={<CreditCard className="h-4 w-4" />}
				tone="border-primary/20 bg-primary/10 text-primary dark:border-primary/30 dark:bg-primary/15"
			/>
			<div className="flex w-full grow overflow-auto p-4">
				<div className={`flex w-full max-w-4xl flex-col gap-6 rounded-md p-4 ${PRIMARY_BACKGROUND}`}>
					{/* SHIELD: plans — the quantity bought is monitored people, not dashboard members. */}
					<p className="text-xs text-stone-500 dark:text-stone-400" data-testid="billing-pricing-note">
						{/* SHIELD: security-first pricing — the plain-sentence note for the security plans. */}
						{snapshot?.saasCatalog === "security" ? m.BILLING_SECURITY_PRICING_NOTE : m.BILLING_PRICING_NOTE}
					</p>
					{billedCloud ? (
						<p className="rounded-md border border-primary/30 bg-primary/5 p-3 text-sm text-stone-700 dark:text-stone-200" data-testid="billing-billed-through">
							{m.BILLING_BILLED_THROUGH(billedCloud)}
						</p>
					) : null}
					<ModuleSummary />
					{organisation ? <PillarUsage /> : null}
					{/* SHIELD: app limits (SaaS) — Free included: it hides itself where apps are not limited. */}
					{organisation ? <AppLimitsPanel /> : null}
					{subscribed ? (
						<>
							<FairUseUsage />
							<UsageMeters />
						</>
					) : null}
					{account === "this-organisation" && !billedCloud ? (
						<Base316Panel
								surface="billing"
								publishableKey={publishableKey}
								apiUrl={apiUrl}
								teamId={tenant}
								billing={billingContextOf(snapshot, record?.base316PlanKey)}
							/>
					) : (
						<section
							className="flex flex-col gap-2 rounded-md border border-stone-200 p-4 dark:border-stone-800"
							data-testid="billing-organisation-plan"
						>
							{plan ? (
								<>
									<h2 className="text-base font-semibold">{PLANS[plan.effectivePlan].name}</h2>
									<p className="text-sm text-stone-600 dark:text-stone-300">
										{m.BILLING_ORGANISATION_PLAN_STATUS(
											plan.status,
											plan.currentPeriodEnd ? plan.currentPeriodEnd.toISOString().slice(0, 10) : null,
											plan.cancelAtPeriodEnd
										)}
									</p>
								</>
							) : null}
							<p className="text-sm text-stone-500 dark:text-stone-400" data-testid="billing-panel-hidden">
								{billedCloud ? m.BILLING_BILLED_THROUGH(billedCloud) : account === "another-account" ? m.BILLING_PANEL_OTHER_ACCOUNT : m.BILLING_PANEL_UNCONFIRMED}
							</p>
						</section>
					)}
				</div>
			</div>
		</div>
	);
}
