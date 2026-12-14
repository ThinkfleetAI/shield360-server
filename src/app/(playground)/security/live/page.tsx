"use client";

import { Radar } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import LiveView from "@/components/(playground)/security/live/live-view";
import getMessage from "@/constants/messages";

const HEADER_TONE = "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300";

// SHIELD: live connection map — Security → Overview → Live: who is talking to
// what, right now. A tab of the Security home; the route decides what the
// person may see and do.
// SHIELD: one Live view — Inbound, Outbound and Both on one page (?view=);
// each direction shows only for a person who may see its data.
export default function SecurityLivePage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.NAV_GROUP_SECURITY} title={m.LIVE_VIEW_TITLE} description={m.LIVE_VIEW_DESCRIPTION} icon={<Radar className="h-4 w-4" />} tone={HEADER_TONE} />
			<section className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-bg-secondary p-3 lg:p-4">
				<LiveView />
			</section>
		</div>
	);
}
