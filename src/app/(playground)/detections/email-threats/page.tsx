"use client";

import { MailWarning } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import EmailThreats from "@/components/(playground)/security/email-threats/email-threats";
import FeatureAccess from "@/components/rbac/feature-access";
import getMessage from "@/constants/messages";
import SourceViewBack from "@/components/(playground)/detections/source-view-back";

const HEADER_TONE = "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300";

// SHIELD: email safety screen — Security → Detect → Email safety. The routes authorize; this only shows.
export default function EmailThreatsPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.WORKSPACE_SECTION_DETECT} title={m.EMT_TITLE} description={m.EMT_DESCRIPTION} icon={<MailWarning className="h-4 w-4" />} tone={HEADER_TONE} />
			{/* SHIELD: security consolidation — a source's own view of the one Detections list. */}
			<SourceViewBack sources={["email_threat"]} />
			<FeatureAccess access="policies.read" requireProject>
				<section className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
					<EmailThreats />
				</section>
			</FeatureAccess>
		</div>
	);
}
