"use client";

// SHIELD: feature flags — the current environment's flags (a tab of the Telemetry hub).
// Suspense for the ?flag= link from an app's Flags tab.
import { Suspense } from "react";
import FeatureFlagsPage from "@/components/(playground)/feature-flags/flags-page";

export default function FeatureFlagsRoute() {
	return (
		<Suspense fallback={null}>
			<FeatureFlagsPage />
		</Suspense>
	);
}
