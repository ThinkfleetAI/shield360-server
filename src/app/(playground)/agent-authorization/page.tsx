"use client";

import { UserCog } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import AgentAuthorization from "@/components/(playground)/agent-authorization/agent-authorization";
import getMessage from "@/constants/messages";

const HEADER_TONE = "border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-900/70 dark:bg-violet-950/40 dark:text-violet-300";

// SHIELD: Security → Agent authorization — one place to define, enforce,
// review and prove what every AI agent may do.
export default function AgentAuthorizationPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.AGENT_AUTHZ_EYEBROW} title={m.AGENT_AUTHZ_TITLE} description={m.AGENT_AUTHZ_DESCRIPTION} icon={<UserCog className="h-4 w-4" />} tone={HEADER_TONE} />
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<AgentAuthorization />
			</section>
		</div>
	);
}
