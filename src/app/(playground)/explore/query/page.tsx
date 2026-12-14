"use client";

import QueryExplorer from "@/components/(playground)/query/query-explorer";

// SHIELD: query engine — Engineering's Query page, a tab of its Explore screen (was /telemetry/query).
export default function EngineeringQueryPage() {
	return <QueryExplorer workspace="engineering" dashboardsPath="/telemetry/dashboards" />;
}
