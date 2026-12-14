"use client";

import { Suspense } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { ShieldAlert } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
// SHIELD: investigation detail pages — the event on Details / Timeline / Evidence; the replay is read once and drawn on Details.
import InvestigationDetail from "@/components/(playground)/investigation-detail/investigation-detail";
import { EventBody } from "@/components/(playground)/detections/security-event";
// SHIELD: attack evidence — what the attacker sent and tried, on the Evidence tab.
import AttackEvidence from "@/components/(playground)/detections/attack-evidence";
import getMessage from "@/constants/messages";
import type { SecurityEventReplay } from "@/lib/security/event-replay/shared";

const HEADER_TONE = "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300";

/** The lookup hints the event's address carries; the tab is the page's own. */
function eventQuery(search: URLSearchParams | null): string {
	const q = new URLSearchParams();
	for (const key of ["source", "app", "at"]) {
		const value = search?.get(key);
		if (value) q.set(key, value);
	}
	return q.toString();
}

function EventFromUrl() {
	const m = getMessage();
	const params = useParams<{ id: string }>();
	const search = useSearchParams();
	const id = typeof params?.id === "string" ? params.id : "";
	return (
		<InvestigationDetail
			source="detection"
			id={id}
			query={eventQuery(search)}
			backHref="/detections"
			backLabel={m.SECURITY_EVENT_BACK}
			renderDetails={(bundle) => (bundle.record ? <EventBody data={bundle.record as SecurityEventReplay} /> : null)}
			renderEvidence={(bundle) => (bundle.record ? <AttackEvidence data={bundle.record as SecurityEventReplay} /> : null)}
		/>
	);
}

// SHIELD: security event replay — Monitor → Detections → one runtime protection or AI security event and how it happened.
export default function SecurityEventPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-y-auto">
			<FeaturePageHeader eyebrow={m.NAV_GROUP_MONITOR} title={m.SECURITY_EVENT_TITLE} description={m.SECURITY_EVENT_PURPOSE} icon={<ShieldAlert className="h-4 w-4" />} tone={HEADER_TONE} />
			<div className="p-4">
				<Suspense fallback={null}>
					<EventFromUrl />
				</Suspense>
			</div>
		</div>
	);
}
