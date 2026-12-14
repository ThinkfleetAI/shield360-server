"use client";

import QueryExplorer from "@/components/(playground)/query/query-explorer";

// SHIELD: query engine — Compliance & Risk's Query page: its own sources first, and every other source the person holds.
export default function ComplianceQueryPage() {
	return <QueryExplorer workspace="security" dashboardsPath="/compliance/dashboards" />;
}
