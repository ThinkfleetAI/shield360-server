"use client";

import QueryExplorer from "@/components/(playground)/query/query-explorer";

// SHIELD: query engine — Finance's Query page: its own sources first, and every other source the person holds.
export default function FinanceQueryPage() {
	return <QueryExplorer workspace="finance" dashboardsPath="/finance/dashboards" />;
}
