"use client";

import { Suspense } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ListChecks } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import Filter from "@/components/(playground)/filter";
// SHIELD: unified violations — every enforcement outcome, not only sequence policies.
import ViolationsFeed from "@/components/(playground)/compliance/violations-feed";
import { Loading } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import SourceViewBack from "@/components/(playground)/detections/source-view-back";
import { VIOLATIONS_PATH } from "@/lib/platform/collector/policy-links";
import { rulesTabHref } from "@/lib/security/rules/view";

const HEADER_TONE =
	"border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";

// SHIELD: one Policies page — Violations is its own page under Policies.
// SHIELD: security consolidation — and the violations source's own view of the one Detections list (/detections/violations).
// ?violation=<id> (the link alerts carry) opens that violation; ?category=,
// ?channel= and the other feed filters are read by the feed itself. The old
// /compliance/policies?tab=violations URLs redirect here.
function ViolationsScreen() {
	const m = getMessage();
	const router = useRouter();
	const params = useSearchParams();
	const violation = params?.get("violation") || "";
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.SEQUENCE_PAGE_EYEBROW}
				title={m.POLICIES_VIOLATIONS_TITLE}
				description={m.POLICIES_VIOLATIONS_DESCRIPTION}
				icon={<ListChecks className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			{/* SHIELD: security consolidation — a source's own view of the one Detections list. */}
			<SourceViewBack sources={["violation"]} />
			<div className="flex items-center justify-between gap-2 border-b border-stone-200 px-4 py-2 dark:border-stone-800">
				<Link href={rulesTabHref("policy")} className="text-xs text-sky-700 underline dark:text-sky-400">
					{m.POLICIES_BACK_TO_POLICIES}
				</Link>
				<Filter />
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto p-4">
				<ViolationsFeed initialViolation={violation} onCloseViolation={() => violation && router.replace(VIOLATIONS_PATH)} />
			</div>
		</div>
	);
}

export default function ViolationsPage() {
	return (
		<Suspense fallback={<Loading />}>
			<ViolationsScreen />
		</Suspense>
	);
}
