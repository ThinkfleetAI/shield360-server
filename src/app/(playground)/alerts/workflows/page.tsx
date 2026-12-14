"use client";

import { Suspense } from "react";
import AlertsShell from "@/components/(playground)/alerts/alerts-shell";
import AutomationWorkflows from "@/components/(playground)/alerts/automation-workflows";
import { Loading } from "@/components/(playground)/alerts/parts";

// SHIELD: automation workflows — a tab of the Alerts hub.
export default function AlertWorkflowsPage() {
	return (
		<AlertsShell>
			<Suspense fallback={<Loading />}>
				<AutomationWorkflows />
			</Suspense>
		</AlertsShell>
	);
}
