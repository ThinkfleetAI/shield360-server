"use client";

import QueryExplorer from "@/components/(playground)/query/query-explorer";

// SHIELD: query engine — Security's Query page: its own sources first, and every other source the person holds.
export default function SecurityQueryPage() {
	return <QueryExplorer workspace="security" dashboardsPath="/security/dashboards" />;
}
