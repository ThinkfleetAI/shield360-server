"use client";

import { Suspense } from "react";
import { UserX } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import IntermediateState from "@/components/(playground)/intermediate-state";
import InsiderRisk from "@/components/(playground)/cases/insider-risk";
import getMessage from "@/constants/messages";

const HEADER_TONE =
	"border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/40 dark:text-rose-300";

// SHIELD: security cases, the review queue and insider-risk templates (Security module).
export default function InsiderRiskPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.CASES_PAGE_EYEBROW} title={m.INSIDER_RISK_PAGE_TITLE} description={m.INSIDER_RISK_PAGE_DESCRIPTION} icon={<UserX className="h-4 w-4" />} tone={HEADER_TONE} />
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<Suspense fallback={<IntermediateState type="loading" />}>
					<InsiderRisk />
				</Suspense>
			</section>
		</div>
	);
}
