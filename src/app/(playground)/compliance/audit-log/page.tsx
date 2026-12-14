"use client";

import { ScrollText } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import Filter from "@/components/(playground)/filter";
import AuditLog from "@/components/(playground)/compliance/audit-log";

const HEADER_TONE =
	"border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";

export default function AuditLogPage() {
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow="Compliance"
				title="Audit log"
				description="Who changed what, who looked at what, and who signed in."
				icon={<ScrollText className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col overflow-hidden">
				<div className="flex items-center justify-end border-b border-stone-200 px-4 py-2 dark:border-stone-800">
					<Filter />
				</div>
				<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
					<AuditLog />
				</div>
			</section>
		</div>
	);
}
