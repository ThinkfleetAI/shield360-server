"use client";

import { Suspense } from "react";
import { Grid3x3 } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import IntermediateState from "@/components/(playground)/intermediate-state";
import RiskRegister from "@/components/(playground)/compliance/risk-register";
import getMessage from "@/constants/messages";

const HEADER_TONE =
	"border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";

// SHIELD: Compliance → Risk register. ?risk=<id> (the link alerts and the
// asset page carry) opens that risk; ?asset=<key> lists the risks linked to it.
export default function RiskRegisterPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.INVENTORY_PAGE_EYEBROW}
				title={m.RISK_PAGE_TITLE}
				description={m.RISK_PAGE_DESCRIPTION}
				icon={<Grid3x3 className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<Suspense fallback={<IntermediateState type="loading" />}>
					<RiskRegister />
				</Suspense>
			</section>
		</div>
	);
}
