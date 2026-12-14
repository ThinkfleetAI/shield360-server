"use client";

import { Siren } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import AiDefensePanel from "@/components/(playground)/ai-defense-rogue/ai-defense-panel";
import FeatureAccess from "@/components/rbac/feature-access";
import getMessage from "@/constants/messages";

const HEADER_TONE = "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300";

// SHIELD: one Security command center — AI containment, a tab of the Security
// command center beside AI Defense: rogue scores, attack chains and automatic
// containment, with its settings. It was Security → Rules → AI Defense
// (/security/rules?tab=defense, which redirects here) and keeps that tab's
// gate (collector.read, a project); the routes (app/api/ai-defense,
// app/api/response-rules) authorize and validate as before.
export default function AiContainmentPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.SCC_TITLE} title={m.AIDR_NAV} description={m.AIDR_TAB_DESCRIPTION} icon={<Siren className="h-4 w-4" />} tone={HEADER_TONE} />
			<section className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-bg-secondary p-3 lg:p-4">
				<FeatureAccess access="collector.read" requireProject>
					<AiDefensePanel />
				</FeatureAccess>
			</section>
		</div>
	);
}
