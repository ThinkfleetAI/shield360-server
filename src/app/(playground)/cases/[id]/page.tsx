"use client";

import { Suspense } from "react";
import { useParams } from "next/navigation";
import { Briefcase } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import IntermediateState from "@/components/(playground)/intermediate-state";
import InvestigationDetail from "@/components/(playground)/investigation-detail/investigation-detail";
import getMessage from "@/constants/messages";

const HEADER_TONE =
	"border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/40 dark:text-rose-300";

// SHIELD: investigation detail pages — one security case on Details /
// Timeline / Evidence. /cases?case=<id> still opens it in the list, where
// it is assigned, worked and closed.

function CaseFromUrl() {
	const m = getMessage();
	const params = useParams<{ id: string }>();
	const id = typeof params?.id === "string" ? params.id : "";
	return <InvestigationDetail source="case" id={id} backHref="/cases" backLabel={m.INVT_BACK_CASES} />;
}

export default function CaseDetailPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.CASES_PAGE_EYEBROW} title={m.CASES_PAGE_TITLE} description={m.CASES_PAGE_DESCRIPTION} icon={<Briefcase className="h-4 w-4" />} tone={HEADER_TONE} />
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<Suspense fallback={<IntermediateState type="loading" />}>
					<CaseFromUrl />
				</Suspense>
			</section>
		</div>
	);
}
