"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { CircleDollarSign } from "lucide-react";
import getMessage from "@/constants/messages";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import Filter from "@/components/(playground)/filter";
import CostsAnalytics from "@/components/(playground)/costs/costs-analytics";
import CostsConfiguration from "@/components/(playground)/costs/costs-configuration";
import ManageModelsSection from "@/components/(playground)/costs/manage-models-section";
import ApiKeys from "@/components/(playground)/costs/api-keys";
import Reconciliation from "@/components/(playground)/costs/reconciliation";
import CloudSpendSection from "@/components/(playground)/costs/cloud-spend";
import SubscriptionsSection from "@/components/(playground)/costs/subscriptions-section";
import Budgets from "@/components/(playground)/costs/budgets";
// SHIELD: cost by the code that spent it.
import CostOfCode from "@/components/(playground)/costs/cost-of-code";
// SHIELD: cost to run each app (compute + AI + shared cloud).
import AppTotalCosts from "@/components/(playground)/costs/app-total-costs";
import { appNameOf } from "@/lib/platform/spend/app-cost-shared";
import { MAX_FOCUS_APPS } from "@/lib/platform/spend/app-total-cost-shared";
// SHIELD: compute cost per Kubernetes app.
import ComputeCosts from "@/components/(playground)/costs/compute-costs";
// SHIELD: cost by repository and project.
import RepoCosts from "@/components/(playground)/costs/repo-costs";
// SHIELD: code cost — costly code patterns from shield360 scan.
import CostPatterns from "@/components/(playground)/costs/cost-patterns";
// SHIELD: cost and margin per end customer.
import CustomerCosts from "@/components/(playground)/costs/customer-costs";

type Tab = "analytics" | "apps" | "compute" | "repos" | "customers" | "code" | "budgets" | "keys" | "reconcile" | "cloud" | "models" | "subscriptions" | "configuration";

const COSTS_HEADER_TONE =
	"border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-300";

const COSTS_PILL_TAB_ACTIVE =
	"border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200";

function coerceTab(value: string | null): Tab {
	if (value === "configuration") return "configuration";
	if (value === "keys") return "keys";
	// SHIELD: budgets and forecasts.
	if (value === "budgets") return "budgets";
	if (value === "code") return "code";
	if (value === "apps") return "apps";
	if (value === "compute") return "compute";
	if (value === "repos") return "repos";
	if (value === "customers") return "customers";
	if (value === "reconcile") return "reconcile";
	if (value === "cloud") return "cloud";
	if (value === "models") return "models";
	if (value === "subscriptions") return "subscriptions";
	return "analytics";
}

function CostsPillTab({
	active,
	label,
	onClick,
}: {
	active: boolean;
	label: string;
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			onClick={onClick}
			aria-pressed={active}
			className={`inline-flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs font-medium transition ${
				active
					? COSTS_PILL_TAB_ACTIVE
					: "border-stone-200 bg-stone-50 text-stone-600 hover:bg-stone-100 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800"
			}`}
		>
			<span>{label}</span>
		</button>
	);
}

export default function CostsPage() {
	const m = getMessage();
	const router = useRouter();
	const searchParams = useSearchParams();
	const [activeTab, setActiveTabState] = useState<Tab>(() =>
		coerceTab(searchParams.get("tab"))
	);

	useEffect(() => {
		setActiveTabState(coerceTab(searchParams.get("tab")));
	}, [searchParams]);

	const setActiveTab = useCallback(
		(tab: Tab, query?: Record<string, string>) => {
			setActiveTabState(tab);
			const params = new URLSearchParams(window.location.search);
			// A vendor carried over from the Shadow AI table preselects the
			// subscription form; it belongs to that one visit, not the URL.
			params.delete("vendor");
			// SHIELD: cost to run each app — so is the Compute tab's narrowing to one app.
			params.delete("apps");
			if (tab === "analytics") {
				params.delete("tab");
			} else {
				params.set("tab", tab);
			}
			for (const [key, value] of Object.entries(query ?? {})) params.set(key, value);
			const qs = params.toString();
			router.replace(`/costs${qs ? `?${qs}` : ""}`, { scroll: false });
		},
		[router]
	);

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.SIDEBAR_MONITOR}
				title={m.COSTS_TITLE}
				description={m.COSTS_PURPOSE}
				icon={<CircleDollarSign className="h-4 w-4" />}
				tone={COSTS_HEADER_TONE}
				actions={
					<div className="flex flex-wrap items-center gap-2">
						<CostsPillTab
							active={activeTab === "analytics"}
							label={m.COSTS_TAB_ANALYTICS}
							onClick={() => setActiveTab("analytics")}
						/>
						<CostsPillTab
							active={activeTab === "apps"}
							label={m.COSTS_TAB_APPS}
							onClick={() => setActiveTab("apps")}
						/>
						<CostsPillTab
							active={activeTab === "compute"}
							label={m.COSTS_TAB_COMPUTE}
							onClick={() => setActiveTab("compute")}
						/>
						{/* SHIELD: cost by repository and project. */}
						<CostsPillTab
							active={activeTab === "repos"}
							label={m.COSTS_TAB_REPOSITORIES}
							onClick={() => setActiveTab("repos")}
						/>
						<CostsPillTab
							active={activeTab === "customers"}
							label={m.COSTS_TAB_CUSTOMERS}
							onClick={() => setActiveTab("customers")}
						/>
						<CostsPillTab
							active={activeTab === "code"}
							label={m.COSTS_TAB_CODE}
							onClick={() => setActiveTab("code")}
						/>
						<CostsPillTab
							active={activeTab === "budgets"}
							label={m.COSTS_TAB_BUDGETS}
							onClick={() => setActiveTab("budgets")}
						/>
						<CostsPillTab
							active={activeTab === "keys"}
							label={m.COSTS_TAB_API_KEYS}
							onClick={() => setActiveTab("keys")}
						/>
						<CostsPillTab
							active={activeTab === "reconcile"}
							label={m.COSTS_TAB_RECONCILE}
							onClick={() => setActiveTab("reconcile")}
						/>
						<CostsPillTab
							active={activeTab === "cloud"}
							label={m.COSTS_TAB_CLOUD}
							onClick={() => setActiveTab("cloud")}
						/>
						<CostsPillTab
							active={activeTab === "models"}
							label={m.COSTS_TAB_MODELS}
							onClick={() => setActiveTab("models")}
						/>
						<CostsPillTab
							active={activeTab === "subscriptions"}
							label={m.COSTS_TAB_SUBSCRIPTIONS}
							onClick={() => setActiveTab("subscriptions")}
						/>
						<CostsPillTab
							active={activeTab === "configuration"}
							label={m.COSTS_TAB_CONFIGURATION}
							onClick={() => setActiveTab("configuration")}
						/>
					</div>
				}
			/>

			{activeTab === "analytics" ? (
				<section className="flex min-h-0 flex-1 flex-col overflow-hidden">
					<div className="flex items-center justify-end border-b border-stone-200 px-4 py-2 dark:border-stone-800">
						<Filter />
					</div>
					<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
						<CostsAnalytics
							onConfigure={() => setActiveTab("configuration")}
							onOpenTab={setActiveTab}
						/>
					</div>
				</section>
			) : activeTab === "apps" ? (
				<section className="flex min-h-0 flex-1 flex-col overflow-hidden">
					<div className="flex items-center justify-end border-b border-stone-200 px-4 py-2 dark:border-stone-800">
						<Filter />
					</div>
					<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
						{/* SHIELD: drill-down (F8) — ?app= opens that app's priced calls. */}
						<AppTotalCosts focus={searchParams.get("app") || undefined} />
					</div>
				</section>
			) : activeTab === "compute" ? (
				<section className="flex min-h-0 flex-1 flex-col overflow-hidden">
					<div className="flex items-center justify-end border-b border-stone-200 px-4 py-2 dark:border-stone-800">
						<Filter />
					</div>
					<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
						{/* SHIELD: cost to run each app — ?apps= narrows Compute to one app's services. */}
						<ComputeCosts
							focus={(searchParams.get("apps") || "")
								.split(",")
								.map(appNameOf)
								.filter((a): a is string => !!a)
								.slice(0, MAX_FOCUS_APPS)}
							onClearFocus={() => setActiveTab("compute")}
						/>
					</div>
				</section>
			) : activeTab === "repos" ? (
				<section className="flex min-h-0 flex-1 flex-col overflow-hidden">
					<div className="flex items-center justify-end border-b border-stone-200 px-4 py-2 dark:border-stone-800">
						<Filter />
					</div>
					<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
						<RepoCosts />
					</div>
				</section>
			) : activeTab === "customers" ? (
				<section className="flex min-h-0 flex-1 flex-col overflow-hidden">
					<div className="flex items-center justify-end border-b border-stone-200 px-4 py-2 dark:border-stone-800">
						<Filter />
					</div>
					<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
						<CustomerCosts />
					</div>
				</section>
			) : activeTab === "code" ? (
				<section className="flex min-h-0 flex-1 flex-col overflow-hidden">
					<div className="flex items-center justify-end border-b border-stone-200 px-4 py-2 dark:border-stone-800">
						<Filter />
					</div>
					<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
						{/* SHIELD: code cost — above the report and not behind it: the report can take many seconds to load. */}
						<CostPatterns />
						<CostOfCode />
					</div>
				</section>
			) : activeTab === "budgets" ? (
				// SHIELD: budget periods are calendar months and quarters, so no time filter here.
				<section className="flex min-h-0 flex-1 flex-col overflow-hidden">
					<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
						<Budgets />
					</div>
				</section>
			) : activeTab === "keys" ? (
				<section className="flex min-h-0 flex-1 flex-col overflow-hidden">
					<div className="flex items-center justify-end border-b border-stone-200 px-4 py-2 dark:border-stone-800">
						<Filter />
					</div>
					<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
						<ApiKeys />
					</div>
				</section>
			) : activeTab === "reconcile" ? (
				<section className="flex min-h-0 flex-1 flex-col overflow-hidden">
					<div className="flex items-center justify-end border-b border-stone-200 px-4 py-2 dark:border-stone-800">
						<Filter />
					</div>
					<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
						<Reconciliation />
					</div>
				</section>
			) : activeTab === "cloud" ? (
				// SHIELD: no app-wide time filter here; Cloud has its own range picker.
				<section className="flex min-h-0 flex-1 flex-col overflow-hidden">
					<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
						<CloudSpendSection />
					</div>
				</section>
			) : activeTab === "models" ? (
				<section className="flex min-h-0 flex-1 flex-col overflow-hidden p-4">
					<ManageModelsSection />
				</section>
			) : activeTab === "subscriptions" ? (
				<section className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
					<SubscriptionsSection />
				</section>
			) : (
				<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
					<CostsConfiguration />
				</section>
			)}
		</div>
	);
}
