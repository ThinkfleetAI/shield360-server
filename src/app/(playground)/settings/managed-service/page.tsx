"use client";

import { ShieldCheck } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import ManagedServiceSettings from "@/components/(playground)/managed/managed-service-settings";
import getMessage from "@/constants/messages";

const HEADER_TONE =
	"border-stone-200 bg-stone-50 text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300";

// SHIELD: managed services — Settings → Managed service. Organisation-wide:
// which monitoring provider may read the organisation, who of theirs, and
// until when.
export default function ManagedServiceSettingsPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.MANAGED_SETTINGS_EYEBROW}
				title={m.MANAGED_SETTINGS_TITLE}
				description={m.MANAGED_SETTINGS_DESCRIPTION}
				icon={<ShieldCheck className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<ManagedServiceSettings />
			</section>
		</div>
	);
}
