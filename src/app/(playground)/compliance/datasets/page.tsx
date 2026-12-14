"use client";

import { Library } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import Datasets from "@/components/(playground)/datasets/datasets";
import getMessage from "@/constants/messages";

const HEADER_TONE =
	"border-stone-200 bg-stone-50 text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300";

// SHIELD: Govern → Datasets: the datasets the current environment's AI
// systems are trained, fine-tuned, evaluated or grounded on.
export default function DatasetsPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.NAV_GROUP_GOVERN}
				title={m.DATASETS_TITLE}
				description={m.DATASETS_DESCRIPTION}
				icon={<Library className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<Datasets />
			</section>
		</div>
	);
}
