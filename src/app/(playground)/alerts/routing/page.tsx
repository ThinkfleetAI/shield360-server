"use client";

import { Suspense } from "react";
import AlertsShell from "@/components/(playground)/alerts/alerts-shell";
import RoutingExplain from "@/components/(playground)/alerts/routing-explain";
import { Loading } from "@/components/(playground)/alerts/parts";

export default function AlertRoutingPage() {
	return (
		<AlertsShell>
			<Suspense fallback={<Loading />}>
				<RoutingExplain />
			</Suspense>
		</AlertsShell>
	);
}
