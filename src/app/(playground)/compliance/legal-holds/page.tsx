"use client";

import { Gavel } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import LegalHolds from "@/components/(playground)/compliance/legal-holds";

const HEADER_TONE =
	"border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";

export default function LegalHoldsPage() {
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow="Compliance"
				title="Legal holds"
				description="Keep the data about people and computers for a legal matter, whatever its normal retention."
				icon={<Gavel className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<LegalHolds />
			</section>
		</div>
	);
}
