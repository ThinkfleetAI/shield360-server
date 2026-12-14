"use client";

import { RadioTower } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import SiemDestinations from "@/components/(playground)/settings/siem/siem-destinations";
import getMessage from "@/constants/messages";

const HEADER_TONE =
	"border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";

export default function SiemIntegrationsPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.SIEM_PAGE_EYEBROW}
				title={m.SIEM_PAGE_TITLE}
				description={m.SIEM_PAGE_DESCRIPTION}
				icon={<RadioTower className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<SiemDestinations />
			</section>
		</div>
	);
}
