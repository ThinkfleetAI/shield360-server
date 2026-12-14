"use client";

import { Suspense } from "react";
import AlertsShell from "@/components/(playground)/alerts/alerts-shell";
import AlertsInbox from "@/components/(playground)/alerts/inbox";
import { Loading } from "@/components/(playground)/alerts/parts";

export default function AlertsPage() {
	return (
		<AlertsShell>
			<Suspense fallback={<Loading />}>
				<AlertsInbox />
			</Suspense>
		</AlertsShell>
	);
}
