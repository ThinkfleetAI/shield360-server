"use client";

import { Suspense } from "react";
import InfrastructurePage from "@/components/(playground)/infrastructure/infrastructure-page";

// SHIELD: infrastructure — a tab of the Telemetry hub. The host detail reads its target from the URL.
export default function TelemetryInfrastructurePage() {
	return (
		<Suspense>
			<InfrastructurePage />
		</Suspense>
	);
}
