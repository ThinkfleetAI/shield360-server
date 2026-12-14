"use client";

import { Suspense } from "react";
import WebAnalyticsPage from "@/components/(playground)/web-analytics/web-analytics-page";

// SHIELD: web analytics — a tab of Monitoring → Websites. Suspense for the query it reads.
export default function TelemetryWebAnalyticsPage() {
	return (
		<Suspense fallback={null}>
			<WebAnalyticsPage />
		</Suspense>
	);
}
