"use client";

import AlertsShell from "@/components/(playground)/alerts/alerts-shell";
import AlertRules from "@/components/(playground)/alerts/rules";

export default function AlertRulesPage() {
	return (
		<AlertsShell>
			<AlertRules />
		</AlertsShell>
	);
}
