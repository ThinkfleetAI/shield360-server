"use client";

// SHIELD: entity cost guardrails — the unified AI Controls page: cost
// guardrails (budgets), per-entity data policies, and cost drill-down on one
// screen. "This agent can spend $500/month and cannot touch PII."

import { Suspense, useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Gauge } from "lucide-react";
import getMessage from "@/constants/messages";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import { Loading } from "@/components/(playground)/alerts/parts";
import Budgets from "@/components/(playground)/costs/budgets";
import DataPolicies from "@/components/(playground)/costs/data-policies";
import CostDrillDown from "@/components/(playground)/costs/cost-drill-down";

type Tab = "cost" | "data" | "drill";

const HEADER_TONE = "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-300";
const PILL_ACTIVE = "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200";
const PILL_IDLE = "border-stone-200 bg-stone-50 text-stone-600 hover:bg-stone-100 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800";

function coerceTab(value: string | null): Tab {
	if (value === "data") return "data";
	if (value === "drill") return "drill";
	return "cost";
}

function PillTab({ active, label, onClick }: { active: boolean; label: string; onClick: () => void }) {
	return (
		<button
			type="button"
			onClick={onClick}
			aria-pressed={active}
			className={`inline-flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs font-medium transition ${active ? PILL_ACTIVE : PILL_IDLE}`}
		>
			<span>{label}</span>
		</button>
	);
}

export default function AiControls() {
	const m = getMessage();
	const router = useRouter();
	const searchParams = useSearchParams();
	const [activeTab, setActiveTabState] = useState<Tab>(() => coerceTab(searchParams.get("tab")));

	useEffect(() => {
		setActiveTabState(coerceTab(searchParams.get("tab")));
	}, [searchParams]);

	const setActiveTab = useCallback(
		(tab: Tab) => {
			setActiveTabState(tab);
			const params = new URLSearchParams(window.location.search);
			if (tab === "cost") {
				params.delete("tab");
			} else {
				params.set("tab", tab);
			}
			const qs = params.toString();
			router.replace(`/costs/ai-controls${qs ? `?${qs}` : ""}`, { scroll: false });
		},
		[router]
	);

	const subtitle = activeTab === "data" ? m.AI_CONTROLS_DATA_SUBTITLE : activeTab === "drill" ? m.AI_CONTROLS_DRILL_SUBTITLE : m.AI_CONTROLS_COST_SUBTITLE;

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				title={m.AI_CONTROLS_TITLE}
				description={m.AI_CONTROLS_DESCRIPTION}
				icon={<Gauge className="h-4 w-4" />}
				tone={HEADER_TONE}
				actions={
					<div className="flex flex-wrap items-center gap-2">
						<PillTab active={activeTab === "cost"} label={m.AI_CONTROLS_TAB_COST} onClick={() => setActiveTab("cost")} />
						<PillTab active={activeTab === "data"} label={m.AI_CONTROLS_TAB_DATA} onClick={() => setActiveTab("data")} />
						<PillTab active={activeTab === "drill"} label={m.AI_CONTROLS_TAB_DRILL} onClick={() => setActiveTab("drill")} />
					</div>
				}
			/>
			<p className="px-4 pb-2 pt-1 text-xs text-stone-500 dark:text-stone-400">{subtitle}</p>
			<div className="flex-1 overflow-auto">
				<Suspense fallback={<Loading />}>
					{activeTab === "cost" && <Budgets />}
					{activeTab === "data" && <DataPolicies />}
					{activeTab === "drill" && <CostDrillDown />}
				</Suspense>
			</div>
		</div>
	);
}
