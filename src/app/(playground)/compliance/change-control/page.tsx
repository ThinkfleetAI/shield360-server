"use client";

import { ShieldCheck } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import PolicyChanges from "@/components/(playground)/compliance/change-control/changes";
import getMessage from "@/constants/messages";

// SHIELD: change control — Compliance → Policy changes: changes waiting for
// approval, every change and its decision, and how changes are made.

const HEADER_TONE = "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";

export default function PolicyChangesPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.CHANGE_CONTROL_PAGE_EYEBROW}
				title={m.CHANGE_CONTROL_PAGE_TITLE}
				description={m.CHANGE_CONTROL_PAGE_DESCRIPTION}
				icon={<ShieldCheck className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<div className="min-h-0 flex-1 overflow-y-auto p-4">
				<PolicyChanges />
			</div>
		</div>
	);
}
