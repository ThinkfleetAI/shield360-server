"use client";

import QueryDashboardsPage from "@/components/(playground)/query-dashboards/query-dashboards-page";

// SHIELD: query dashboards — Compliance's dashboards of query-engine panels; ?board=<id> opens one.
export default function ComplianceDashboardsPage() {
	return <QueryDashboardsPage workspace="security" path="/compliance/dashboards" queryPath="/compliance/query" />;
}
