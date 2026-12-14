"use client";

import QueryDashboardsPage from "@/components/(playground)/query-dashboards/query-dashboards-page";

// SHIELD: query dashboards — Engineering's dashboards of query-engine panels; ?board=<id> opens one.
export default function EngineeringDashboardsPage() {
	return <QueryDashboardsPage workspace="engineering" path="/telemetry/dashboards" queryPath="/telemetry/query" />;
}
