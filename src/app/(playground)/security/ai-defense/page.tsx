"use client";

import { Bot } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import AiDefenseCommandCenter from "@/components/(playground)/security/ai-defense/ai-defense-command-center";
import getMessage from "@/constants/messages";

const HEADER_TONE = "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300";

// SHIELD: AI Defense command center — Security → AI Defense: AI agents
// attacking the apps, the organization's own agents, and what waits for a
// decision, live. The route decides what the person may see and do: the
// full view, or only "Your AI" for someone who may read agents alone.
export default function AiDefensePage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.NAV_GROUP_SECURITY} title={m.AID_TITLE} description={m.AID_DESCRIPTION} icon={<Bot className="h-4 w-4" />} tone={HEADER_TONE} />
			<section className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-bg-secondary p-3 lg:p-4">
				{/* Two ways in (the runtime-protection view, or agent_authorization.read for the agents-only view), so the
				    route decides; the screen shows its denied state when neither is held. */}
				<AiDefenseCommandCenter />
			</section>
		</div>
	);
}
