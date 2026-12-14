"use client";

import AlertsShell from "@/components/(playground)/alerts/alerts-shell";
import OnCall from "@/components/(playground)/alerts/on-call";

// SHIELD: on-call — escalation policies and schedules.
export default function OnCallPage() {
	return (
		<AlertsShell>
			<OnCall />
		</AlertsShell>
	);
}
