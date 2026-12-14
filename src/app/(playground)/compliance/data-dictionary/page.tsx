"use client";

import { DatabaseZap } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import DataGateway from "@/components/(playground)/data-gateway/data-gateway";
import getMessage from "@/constants/messages";

const HEADER_TONE =
	"border-stone-200 bg-stone-50 text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300";

// SHIELD: Govern → Data dictionary. The agent data gateway: the
// data dictionary, authorization objects, a governed test query and the
// access log, for the current environment.
export default function DataDictionaryPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.NAV_GROUP_PROTECT}
				title={m.DATA_GATEWAY_TITLE}
				description={m.DATA_GATEWAY_DESCRIPTION}
				icon={<DatabaseZap className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<DataGateway />
			</section>
		</div>
	);
}
