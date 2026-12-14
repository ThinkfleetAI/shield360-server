"use client";

import QueryDashboardsPage from "@/components/(playground)/query-dashboards/query-dashboards-page";

// SHIELD: query dashboards — Finance's dashboards of query-engine panels; ?board=<id> opens one.
export default function FinanceDashboardsPage() {
	return <QueryDashboardsPage workspace="finance" path="/finance/dashboards" queryPath="/finance/query" />;
}
