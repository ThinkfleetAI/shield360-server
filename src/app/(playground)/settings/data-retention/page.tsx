"use client";

import { Archive } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import DataRetentionSettings from "@/components/(playground)/data-retention/data-retention-settings";
import getMessage from "@/constants/messages";

const HEADER_TONE =
	"border-stone-200 bg-stone-50 text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300";

// SHIELD: Settings → Data retention. What telemetry content the organisation
// stores, and where an environment stores less.
export default function DataRetentionPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.DATA_RETENTION_EYEBROW}
				title={m.DATA_RETENTION_TITLE}
				description={m.DATA_RETENTION_DESCRIPTION}
				icon={<Archive className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<DataRetentionSettings />
			</section>
		</div>
	);
}
