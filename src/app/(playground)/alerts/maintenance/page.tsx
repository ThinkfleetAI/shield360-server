"use client";

import AlertsShell from "@/components/(playground)/alerts/alerts-shell";
import AlertMaintenance from "@/components/(playground)/alerts/maintenance";

export default function AlertMaintenancePage() {
	return (
		<AlertsShell>
			<AlertMaintenance />
		</AlertsShell>
	);
}
