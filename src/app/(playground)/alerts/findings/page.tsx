"use client";

import { Suspense } from "react";
import AlertsShell from "@/components/(playground)/alerts/alerts-shell";
// SHIELD: managed services — what the monitoring provider reported.
import ProviderFindings from "@/components/(playground)/managed/provider-findings";

export default function ProviderFindingsPage() {
	return (
		<AlertsShell>
			<Suspense>
				<ProviderFindings />
			</Suspense>
		</AlertsShell>
	);
}
