"use client";

import { Suspense } from "react";
import { BookOpenCheck } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import IntermediateState from "@/components/(playground)/intermediate-state";
import AisProgram from "@/components/(playground)/compliance/ais-program";
import getMessage from "@/constants/messages";

const HEADER_TONE =
	"border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";

// SHIELD: Compliance → AIS program (NAIC AI Risk Evaluation Supplement,
// Exhibit B) — the program documents, governance, training and the Exhibit B
// builder, for the whole organisation. ?tab=program|governance|training|exhibit_b.
export default function AisProgramPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.CONTROLS_PAGE_EYEBROW}
				title={m.AIS_PAGE_TITLE}
				description={m.AIS_PAGE_DESCRIPTION}
				icon={<BookOpenCheck className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<Suspense fallback={<IntermediateState type="loading" />}>
					<AisProgram />
				</Suspense>
			</section>
		</div>
	);
}
