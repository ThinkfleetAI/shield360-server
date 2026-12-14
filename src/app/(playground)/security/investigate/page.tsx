"use client";

import { Suspense } from "react";
import { SearchCheck } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import InvestigationScreen from "@/components/(playground)/security/investigation/investigation-screen";
import FeatureAccess from "@/components/rbac/feature-access";
import getMessage from "@/constants/messages";

const HEADER_TONE = "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300";

// SHIELD: investigation — Security → Investigate: one possible incident on one
// screen (the timeline across layers, the AI analyst and the replay), or, with
// nothing named yet, where to start: a subject, a plain-language question, or
// the live attack stream. The actor view, the attack stream and a case's
// attack story open here (their old addresses redirect). The route decides
// what the person may see and do.
export default function SecurityInvestigatePage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.NAV_GROUP_SECURITY} title={m.INV_PAGE_TITLE} description={m.INV_PAGE_DESCRIPTION} icon={<SearchCheck className="h-4 w-4" />} tone={HEADER_TONE} />
			<section className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-bg-secondary p-3 lg:p-4">
				<FeatureAccess access="compliance.dataprotection.view" requireProject>
					<Suspense fallback={null}>
						<InvestigationScreen />
					</Suspense>
				</FeatureAccess>
			</section>
		</div>
	);
}
