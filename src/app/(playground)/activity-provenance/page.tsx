"use client";

import { Footprints } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import ActivityProvenance from "@/components/(playground)/provenance/activity-provenance";
import ProvenanceRecordingCard from "@/components/(playground)/provenance/provenance-recording-card";
import FeatureAccess from "@/components/rbac/feature-access";
import getMessage from "@/constants/messages";

const HEADER_TONE = "border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-900/70 dark:bg-violet-950/40 dark:text-violet-300";

// SHIELD: Monitor → Activity provenance.
export default function ActivityProvenancePage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.PROVENANCE_PAGE_EYEBROW}
				title={m.PROVENANCE_PAGE_TITLE}
				description={m.PROVENANCE_PAGE_DESCRIPTION}
				icon={<Footprints className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<FeatureAccess access="provenance.read" requireProject>
					{/* SHIELD: whether this organisation records, and the prompt to turn it on. */}
					<ProvenanceRecordingCard variant="manage" />
					<ActivityProvenance />
				</FeatureAccess>
			</section>
		</div>
	);
}
