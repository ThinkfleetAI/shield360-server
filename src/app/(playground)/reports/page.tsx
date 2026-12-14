"use client";

import { Suspense } from "react";
import ReportCenter from "@/components/(playground)/reports/report-center";

// SHIELD: Reports — the report center (AI spend & risk, CVE impact, security
// posture), a tab of the Home hub; the AI spend & risk report's monthly email
// is part of it. A reader without the report center's permission gets the AI
// spend & risk report page as before (report-center.tsx).
export default function ReportsRoute() {
	return (
		<Suspense fallback={null}>
			<ReportCenter />
		</Suspense>
	);
}
