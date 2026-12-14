"use client";

import { BadgeCheck } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import LicenseSettings from "@/components/(playground)/settings/license/license-settings";
// SHIELD: four-pillar billing — self-hosted: "All features included", no meters.
import PillarUsage from "@/components/base316/pillar-usage";
import getMessage from "@/constants/messages";

// SHIELD: licensing — Settings → Licence, on self-hosted installs.

const HEADER_TONE =
	"border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-300";

export default function LicenseSettingsPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.LICENSE_PAGE_EYEBROW}
				title={m.LICENSE_PAGE_TITLE}
				description={m.LICENSE_PAGE_DESCRIPTION}
				icon={<BadgeCheck className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<PillarUsage />
				<LicenseSettings />
			</section>
		</div>
	);
}
