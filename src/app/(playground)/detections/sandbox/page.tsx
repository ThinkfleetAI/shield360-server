"use client";

import { Boxes } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import Filter from "@/components/(playground)/filter";
import SandboxDecisions from "@/components/(playground)/compliance/sandbox-decisions";
import FeatureAccess from "@/components/rbac/feature-access";
import getMessage from "@/constants/messages";
import SourceViewBack from "@/components/(playground)/detections/source-view-back";

const HEADER_TONE = "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-300";

// SHIELD: Detections → Sandbox decisions (NVIDIA OpenShell).
export default function SandboxDecisionsPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.SANDBOX_DECISIONS_PAGE_EYEBROW}
				title={m.SANDBOX_DECISIONS_PAGE_TITLE}
				description={m.SANDBOX_DECISIONS_PAGE_DESCRIPTION}
				icon={<Boxes className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			{/* SHIELD: security consolidation — a source's own view of the one Detections list. */}
			<SourceViewBack sources={["sandbox"]} />
			<section className="flex min-h-0 flex-1 flex-col overflow-hidden">
				<div className="flex items-center justify-end gap-3 border-b border-stone-200 px-4 py-2 dark:border-stone-800">
					<Filter />
				</div>
				<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
					<FeatureAccess access="provenance.read" requireProject>
						<SandboxDecisions />
					</FeatureAccess>
				</div>
			</section>
		</div>
	);
}
