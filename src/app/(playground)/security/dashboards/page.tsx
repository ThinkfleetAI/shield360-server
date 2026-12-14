"use client";

import QueryDashboardsPage from "@/components/(playground)/query-dashboards/query-dashboards-page";

// SHIELD: query dashboards — Security's dashboards of query-engine panels; ?board=<id> opens one.
export default function SecurityDashboardsPage() {
	return <QueryDashboardsPage workspace="security" path="/security/dashboards" queryPath="/security/query" />;
}
