"use client";

import AlertsShell from "@/components/(playground)/alerts/alerts-shell";
import Incidents from "@/components/(playground)/alerts/incidents";

// SHIELD: incidents.
export default function IncidentsPage() {
	return (
		<AlertsShell>
			<Incidents />
		</AlertsShell>
	);
}
