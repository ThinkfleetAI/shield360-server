"use client";

import { Crosshair } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import RedTeam from "@/components/(playground)/security/red-team/red-team";
import FeatureAccess from "@/components/rbac/feature-access";
import getMessage from "@/constants/messages";

const HEADER_TONE = "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300";

// SHIELD: red team — Security → Application security → Red team. The routes authorize; this only shows and edits.
export default function RedTeamPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.WORKSPACE_SECTION_APP_SECURITY} title={m.RT_PAGE_TITLE} description={m.RT_PAGE_DESCRIPTION} icon={<Crosshair className="h-4 w-4" />} tone={HEADER_TONE} />
			<FeatureAccess access="red_team.read" requireProject>
				<section className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
					<RedTeam />
				</section>
			</FeatureAccess>
		</div>
	);
}
