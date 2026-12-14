"use client";

import { Suspense } from "react";
import { AppWindow } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import IntermediateState from "@/components/(playground)/intermediate-state";
import AppCompliance from "@/components/(playground)/compliance/app-compliance";
import getMessage from "@/constants/messages";

const HEADER_TONE =
	"border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";

// SHIELD: Compliance → Apps — compliance per app.
export default function AppCompliancePage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.APP_COMPLIANCE_PAGE_EYEBROW}
				title={m.APP_COMPLIANCE_PAGE_TITLE}
				description={m.APP_COMPLIANCE_PAGE_DESCRIPTION}
				icon={<AppWindow className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<Suspense fallback={<IntermediateState type="loading" />}>
					<AppCompliance />
				</Suspense>
			</section>
		</div>
	);
}
