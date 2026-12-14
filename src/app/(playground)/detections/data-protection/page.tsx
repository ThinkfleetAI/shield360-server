"use client";

import { ShieldCheck } from "lucide-react";
import Link from "next/link";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import Filter from "@/components/(playground)/filter";
import DataProtection from "@/components/(playground)/compliance/data-protection";
import getMessage from "@/constants/messages";
import { detectionViewHref } from "@/lib/detections/links";
import SourceViewBack from "@/components/(playground)/detections/source-view-back";

const HEADER_TONE =
	"border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";

export default function DataProtectionPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.NAV_HUB_DETECTIONS}
				title={m.DETECTIONS_SOURCE_LABELS.data_protection}
				description={m.DETECTIONS_DP_PAGE_DESCRIPTION}
				icon={<ShieldCheck className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			{/* SHIELD: security consolidation — a source's own view of the one Detections list. */}
			<SourceViewBack sources={["data_protection"]} />
			<section className="flex min-h-0 flex-1 flex-col overflow-hidden">
				<div className="flex items-center justify-end gap-3 border-b border-stone-200 px-4 py-2 dark:border-stone-800">
					{/* SHIELD: unified violations — the same decisions, with every other kind, in one feed. */}
					<Link href={detectionViewHref("violation", { category: "sensitive_data" })} className="text-xs text-sky-700 underline dark:text-sky-400">
						{m.UNIFIED_VIOLATIONS_ALSO_IN_FEED}
					</Link>
					<Filter />
				</div>
				<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
					<DataProtection />
				</div>
			</section>
		</div>
	);
}
