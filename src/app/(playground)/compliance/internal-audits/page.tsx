"use client";

import { Suspense } from "react";
import { SearchCheck } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import IntermediateState from "@/components/(playground)/intermediate-state";
import InternalAudits from "@/components/(playground)/compliance/internal-audits";
import getMessage from "@/constants/messages";

const HEADER_TONE =
	"border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";

// SHIELD: Compliance → Internal audits (ISO/IEC 42001 clause 9.2) — the audit
// programme and each audit's conclusions. ?audit=<id> (the link alerts carry)
// opens that audit; ?framework= picks the programme's framework.
export default function InternalAuditsPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.CONTROLS_PAGE_EYEBROW}
				title={m.AUDITS_PAGE_TITLE}
				description={m.AUDITS_PAGE_DESCRIPTION}
				icon={<SearchCheck className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<Suspense fallback={<IntermediateState type="loading" />}>
					<InternalAudits />
				</Suspense>
			</section>
		</div>
	);
}
