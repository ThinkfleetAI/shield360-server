"use client";

import { Suspense } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Server } from "lucide-react";
import EdgeSettings from "@/components/(playground)/collector/edge-settings";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import EdgeStatus from "@/components/(playground)/waf-rasp/edge-status";
import { useProtection } from "@/components/(playground)/waf-rasp/use-protection";
import getMessage from "@/constants/messages";
import { EDGE_PAGE_TABS, edgePageTabOf, type EdgePageTab } from "@/lib/platform/edge/page-tabs";
import { getDatabaseConfigList, getDatabaseConfigListIsLoading } from "@/selectors/database-config";
import { useRootStore } from "@/store";

const HEADER_TONE = "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-300";

// SHIELD: security navigation — Security → WAF → Edge instances.
// SHIELD: Edge instances page — one tab at a time, kept in ?tab= (absent: Instances):
//   Instances   grouped by deployment, old instances folded away and clearable
//   install     how to install and enroll Edge
//   tokens      enrollment tokens
//   budget      the per-key AI budget
//   firewall    a summary of the firewall and honeypots (managed in Security → Rules) and the network firewall
function EdgeBody() {
	const m = getMessage();
	const params = useSearchParams();
	const router = useRouter();
	const pathname = usePathname() || "/security/waf/edge";
	const { overview, refresh } = useProtection();
	// Edge is scoped to the environment's database configuration: with none, nothing loads or changes.
	const configs = useRootStore(getDatabaseConfigList);
	const configsLoading = useRootStore(getDatabaseConfigListIsLoading);
	const disabled = configsLoading !== true && Array.isArray(configs) && configs.length === 0;
	const tab = edgePageTabOf(params?.get("tab"));
	const open = (next: EdgePageTab) => {
		const q = new URLSearchParams(params?.toString() ?? "");
		if (next === "instances") q.delete("tab");
		else q.set("tab", next);
		const rest = q.toString();
		router.replace(rest ? `${pathname}?${rest}` : pathname, { scroll: false });
	};
	return (
		<>
			<EdgeStatus overview={overview} />
			<div role="tablist" aria-label={m.EDGE_PAGE_TABS_LABEL} className="flex max-w-full flex-wrap gap-1 self-start rounded-lg bg-bg-secondary p-1">
				{EDGE_PAGE_TABS.map((t) => (
					<button
						key={t}
						type="button"
						role="tab"
						aria-selected={tab === t}
						onClick={() => open(t)}
						className={`rounded-md px-3 py-1.5 text-sm font-medium ${tab === t ? "bg-bg-primary text-text-primary shadow-xs" : "text-tertiary hover:text-text-secondary"}`}
					>
						{m.EDGE_PAGE_TAB_LABELS[t]}
					</button>
				))}
			</div>
			<div role="tabpanel" aria-label={m.EDGE_PAGE_TAB_LABELS[tab]} className="flex flex-col gap-4">
				<EdgeSettings tab={tab} disabled={disabled} onChanged={refresh} onSelectTab={open} />
			</div>
		</>
	);
}

export default function EdgeInstancesPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.NAV_HUB_WAF} title={m.EDGE_INSTANCES_PAGE_TITLE} description={m.EDGE_INSTANCES_PAGE_DESCRIPTION} icon={<Server className="h-4 w-4" />} tone={HEADER_TONE} />
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<Suspense fallback={null}>
					<EdgeBody />
				</Suspense>
			</section>
		</div>
	);
}
