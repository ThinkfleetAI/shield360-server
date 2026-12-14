"use client";

import { Filter } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import SpamFilters from "@/components/(playground)/spam-filters/spam-filters";
import getMessage from "@/constants/messages";

const HEADER_TONE =
	"border-stone-200 bg-stone-50 text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300";

// SHIELD: Settings → Spam filters. Rules that drop noisy telemetry before it
// is stored, beside Data retention.
export default function SpamFiltersPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.DATA_RETENTION_EYEBROW}
				title={m.SPAM_FILTER_TITLE}
				description={m.SPAM_FILTER_DESCRIPTION}
				icon={<Filter className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<SpamFilters />
			</section>
		</div>
	);
}
