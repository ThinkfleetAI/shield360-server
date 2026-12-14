"use client";

import { MessagesSquare } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import Filter from "@/components/(playground)/filter";
import AiInteractions from "@/components/(playground)/compliance/ai-interactions";
import getMessage from "@/constants/messages";

// SHIELD: interaction records — every prompt submitted to an AI site.

const HEADER_TONE =
	"border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";

export default function AiInteractionsPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.AI_INTERACTIONS_EYEBROW}
				title={m.AI_INTERACTIONS_TITLE}
				description={m.AI_INTERACTIONS_DESCRIPTION}
				icon={<MessagesSquare className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col overflow-hidden">
				<div className="flex items-center justify-end gap-3 border-b border-stone-200 px-4 py-2 dark:border-stone-800">
					<Filter />
				</div>
				<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
					<AiInteractions />
				</div>
			</section>
		</div>
	);
}
