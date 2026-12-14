"use client";

import dynamic from "next/dynamic";
import { Scale } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import getMessage from "@/constants/messages";

const GovernanceRules = dynamic(
	() => import("@/components/(playground)/costs/governance-rules"),
	{ ssr: false }
);

const HEADER_TONE = "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-300";

// SHIELD: AI governance rules — the rules engine for AI cost and usage
// governance. Models allowed, spend caps, kill switches and usage quotas.
export default function GovernanceRulesRoute() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				title={m.GOV_RULES_TITLE}
				description={m.GOV_RULES_DESCRIPTION}
				icon={<Scale className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<GovernanceRules />
			</section>
		</div>
	);
}
