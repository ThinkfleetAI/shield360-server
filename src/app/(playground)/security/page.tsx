"use client";

import { ShieldAlert } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
// SHIELD: security at a glance — Home's score tiles, work funnel and telemetry health, at the top of the command center.
import HomePosture from "@/components/(playground)/home/posture/home-posture";
import SecurityCommandCenter from "@/components/(playground)/security/command-center/security-command-center";
import FeatureAccess from "@/components/rbac/feature-access";
import getMessage from "@/constants/messages";
import { projectHasDatabaseConfig } from "@/helpers/client/database-config";
import { getDatabaseConfigList } from "@/selectors/database-config";
import { useRootStore } from "@/store";

const HEADER_TONE = "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300";

// SHIELD: Security command center — the main page (lib/workspaces/landing.ts)
// and the Security workspace's home: security at a glance first (moved from
// Home, which is gone), then what is happening now and what to do about it,
// six questions top to bottom. Each part's route decides what the person may
// see and do. The glance waits for the project's database: until then it
// could only show a skeleton (the command center says what is missing).
export default function SecurityCommandCenterPage() {
	const m = getMessage();
	const hasDatabase = projectHasDatabaseConfig(useRootStore(getDatabaseConfigList));
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.NAV_GROUP_SECURITY} title={m.SCC_TITLE} description={m.SCC_DESCRIPTION} icon={<ShieldAlert className="h-4 w-4" />} tone={HEADER_TONE} />
			<section className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-bg-secondary p-3 lg:p-4">
				<FeatureAccess access="compliance.dataprotection.view" requireProject>
					<div className="flex flex-col gap-4">
						{hasDatabase ? <HomePosture /> : null}
						<SecurityCommandCenter />
					</div>
				</FeatureAccess>
			</section>
		</div>
	);
}
