"use client";

import { useEffect, useState } from "react";
import { usePostHog } from "posthog-js/react";
import { CLIENT_EVENTS } from "@/constants/events";
import getMessage from "@/constants/messages";
import DemoGate from "@/components/(playground)/demo/demo-gate";
import RuleEngineHeader from "@/components/(playground)/rule-engine/header";
import RuleEngineWorkspace from "@/components/(playground)/rule-engine/detections/workspace";
import AiUsagePolicy from "@/components/(playground)/compliance/ai-usage-policy";
import OpenShellSettings from "@/components/(playground)/compliance/openshell";
import type { FoldedRulesTabId, ThreatIntelSection } from "@/lib/security/rules/view";
// SHIELD: threat intel in Rules — the Threat intel page, as a tab (its routes authorize; policies.read as the page had).
import ThreatIntel from "@/components/(playground)/security/automation/threat-intel";
import FeatureAccess from "@/components/rbac/feature-access";

// SHIELD: security consolidation — the Rules screen's tabs that were pages of
// their own, as those pages rendered them (each part's routes authorize as
// before; this only shows and edits):
//
//   detection  detection and match rules with the template library (was /rule-engine; not in the demo)
//   policy     the AI usage policy (was /compliance/policies)
//   openshell  this environment's policy delivered to NVIDIA OpenShell sandboxes (was /compliance/openshell)
//   threat_intel  feeds of known-bad indicators matched against traffic (was /security/threat-intel; ?section= and ?feed=)

function DetectionRules() {
	const posthog = usePostHog();
	// A match rule created from the header is listed at once.
	const [refreshKey, setRefreshKey] = useState(0);
	useEffect(() => {
		posthog?.capture(CLIENT_EVENTS.RULE_ENGINE_PAGE_VISITED);
	}, [posthog]);
	return (
		<DemoGate feature="detections">
			<div className="flex flex-col overflow-hidden rounded-lg border border-stone-200 dark:border-stone-800">
				<RuleEngineHeader successCallback={() => setRefreshKey((k) => k + 1)} />
				<RuleEngineWorkspace refreshKey={refreshKey} />
			</div>
		</DemoGate>
	);
}

export default function FoldedRulesTab({ tab, threatIntel }: { tab: FoldedRulesTabId; threatIntel?: { section: ThreatIntelSection | null; feed: string | null } }) {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-3">
			<p className="text-sm text-tertiary">{m.SR_FOLDED_TAB_PURPOSE[tab]}</p>
			{tab === "detection" ? (
				<DetectionRules />
			) : tab === "policy" ? (
				<AiUsagePolicy />
			) : tab === "openshell" ? (
				<OpenShellSettings />
			) : (
				<FeatureAccess access="policies.read" requireProject>
					<ThreatIntel section={threatIntel?.section ?? null} feed={threatIntel?.feed ?? null} />
				</FeatureAccess>
			)}
		</div>
	);
}
