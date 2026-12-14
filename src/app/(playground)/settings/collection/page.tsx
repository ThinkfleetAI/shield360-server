"use client";

import { Suspense, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { SlidersHorizontal } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import CollectorPolicySettings from "@/components/(playground)/collector/policy-settings";
// SHIELD: the organisation's own cloud AI endpoints, for collectors.
import AiEndpointsSettings from "@/components/(playground)/collector/ai-endpoints-settings";
import EnforcementSummary from "@/components/(playground)/collector/enforcement-summary";
import ApprovedModelsSettings from "@/components/(playground)/collector/approved-models-settings";
import { CrossModulePanel } from "@/components/module-teaser";
import IngestPipelineSettings from "@/components/(playground)/collector/pipeline-settings";
// SHIELD: log pipelines — this environment's log processors at ingest.
import LogPipelineSettings from "@/components/(playground)/logs/pipeline-settings";
import { CollectorSetupProvider, CollectorSetupSection } from "@/components/(playground)/collector/setup";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import getMessage from "@/constants/messages";
import { SUGGESTION_PARAM } from "@/lib/platform/analyst/suggestions";
import { COLLECTION_TABS, collectionTab, type CollectionTab } from "@/lib/platform/collector/collection-links";

// SHIELD: what used to be the Setup tab on Visibility. Install keys, the
// browser extension and proxy set-up, what collectors and browsers collect,
// the approved models and the ingest pipeline are configuration, so they live
// in Settings; /visibility?tab=setup redirects here. SHIELD: central policy —
// what is enforced is edited in Compliance → Policies; a summary links there.
// The page is split into tabs (?tab=, see collection-links.ts). Every tab
// stays mounted so unsaved edits survive switching, and one setup provider
// shares a freshly created install key across the three deployment tabs.
// SHIELD: WAF & RASP — Edge moved to /waf-rasp; ?tab=edge redirects there (next.config.js).

const HEADER_TONE =
	"border-stone-200 bg-stone-50 text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300";

const PANEL = "mt-0 flex flex-col gap-4 data-[state=inactive]:hidden";

function CollectionSettingsScreen() {
	const m = getMessage();
	const router = useRouter();
	const pathname = usePathname();
	const params = useSearchParams();
	// An analyst suggestion for the approved list opens its tab.
	const requested = params?.get("tab") || (params?.get(SUGGESTION_PARAM) ? COLLECTION_TABS.models : "");
	const [tab, setTab] = useState<CollectionTab>(collectionTab(requested));

	const selectTab = (value: string) => {
		const next = collectionTab(value);
		setTab(next);
		const query = new URLSearchParams(params?.toString() || "");
		query.set("tab", next);
		router.replace(`${pathname}?${query.toString()}`, { scroll: false });
	};

	const tabs: { value: CollectionTab; label: string }[] = [
		{ value: COLLECTION_TABS.collectors, label: m.SETTINGS_COLLECTION_TAB_COLLECTORS },
		{ value: COLLECTION_TABS.browser, label: m.SETTINGS_COLLECTION_TAB_BROWSER },
		{ value: COLLECTION_TABS.proxy, label: m.SETTINGS_COLLECTION_TAB_PROXY },
		{ value: COLLECTION_TABS.ide, label: m.SETTINGS_COLLECTION_TAB_IDE },
		{ value: COLLECTION_TABS.data, label: m.SETTINGS_COLLECTION_TAB_DATA },
		{ value: COLLECTION_TABS.logs, label: m.SETTINGS_COLLECTION_TAB_LOGS },
		{ value: COLLECTION_TABS.models, label: m.SETTINGS_COLLECTION_TAB_MODELS },
	];

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.SETTINGS_COLLECTION_EYEBROW}
				title={m.SETTINGS_COLLECTION_TITLE}
				description={m.SETTINGS_COLLECTION_DESCRIPTION}
				icon={<SlidersHorizontal className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<CollectorSetupProvider>
				<Tabs value={tab} onValueChange={selectTab} className="flex min-h-0 flex-1 flex-col overflow-hidden">
					<div className="border-b border-stone-200 px-4 py-2 dark:border-stone-800">
						<TabsList className="h-auto flex-wrap justify-start">
							{tabs.map((t) => (
								<TabsTrigger key={t.value} value={t.value}>
									{t.label}
								</TabsTrigger>
							))}
						</TabsList>
					</div>
					<div className="min-h-0 flex-1 overflow-y-auto p-4">
						<TabsContent forceMount value={COLLECTION_TABS.collectors} className={PANEL}>
							<CollectorSetupSection section="collectors" />
						</TabsContent>
						<TabsContent forceMount value={COLLECTION_TABS.browser} className={PANEL}>
							<CollectorSetupSection section="browser" />
						</TabsContent>
						<TabsContent forceMount value={COLLECTION_TABS.proxy} className={PANEL}>
							<CollectorSetupSection section="proxy" />
						</TabsContent>
						<TabsContent forceMount value={COLLECTION_TABS.ide} className={PANEL}>
							<CollectorSetupSection section="ide" />
						</TabsContent>
						<TabsContent forceMount value={COLLECTION_TABS.data} className={PANEL}>
							<CollectorPolicySettings />
							<AiEndpointsSettings />
							<IngestPipelineSettings />
						</TabsContent>
						<TabsContent forceMount value={COLLECTION_TABS.logs} className={PANEL}>
							<LogPipelineSettings />
						</TabsContent>
						<TabsContent forceMount value={COLLECTION_TABS.models} className={PANEL}>
							{/* SHIELD: product modules — approved models are Security's enforcement; a teaser without it. */}
							<CrossModulePanel api="/api/governance/approved-models" method="GET" what="approved_models">
								<ApprovedModelsSettings />
							</CrossModulePanel>
							<EnforcementSummary />
						</TabsContent>
					</div>
				</Tabs>
			</CollectorSetupProvider>
		</div>
	);
}

// SHIELD: Suspense for the ?tab= and AI analyst suggestion it reads from the address.
export default function CollectionSettingsPage() {
	return (
		<Suspense fallback={null}>
			<CollectionSettingsScreen />
		</Suspense>
	);
}
