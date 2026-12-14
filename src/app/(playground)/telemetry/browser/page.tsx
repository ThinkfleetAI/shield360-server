"use client";

import { Suspense } from "react";
import BrowserPage from "@/components/(playground)/browser-rum/browser-page";

// SHIELD: browser monitoring (RUM) — a tab of the Telemetry hub. Suspense for the query it reads.
export default function TelemetryBrowserPage() {
	return (
		<Suspense fallback={null}>
			<BrowserPage />
		</Suspense>
	);
}
