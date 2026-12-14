"use client";

import { Suspense } from "react";
import SlosPage from "@/components/(playground)/slos/slos-page";
import IntermediateState from "@/components/(playground)/intermediate-state";

// SHIELD: service level objectives — a tab of the Telemetry hub.
export default function TelemetrySlosPage() {
	return (
		<Suspense fallback={<IntermediateState type="loading" />}>
			<SlosPage />
		</Suspense>
	);
}
