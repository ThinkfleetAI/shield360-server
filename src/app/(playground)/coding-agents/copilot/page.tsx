"use client";

// SHIELD: GitHub Copilot — GitHub's usage reports beside what the hooks saw.

import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import CopilotUsage from "@/components/(playground)/coding-agents/copilot-usage";
import { CopilotIcon } from "@/components/svg/coding-agents";
import getMessage from "@/constants/messages";
import { useDynamicBreadcrumbs } from "@/utils/hooks/useBreadcrumbs";

export default function CopilotPage() {
	const m = getMessage();
	useDynamicBreadcrumbs({ title: m.COPILOT_PAGE_TITLE }, []);
	return (
		<div className="flex h-full w-full flex-col overflow-y-auto">
			<FeaturePageHeader
				eyebrow={m.AGENTS_TAB_CODING}
				title={m.COPILOT_PAGE_TITLE}
				description={m.COPILOT_PAGE_DESCRIPTION}
				icon={<CopilotIcon className="h-4 w-4" />}
			/>
			<CopilotUsage />
		</div>
	);
}
