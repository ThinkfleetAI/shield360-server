"use client";

import CostsDashboard from "@/app/(playground)/dashboard/costs";
import type { CostsTab } from "@/components/(playground)/costs/spend-report";

export default function CostsAnalytics({
	onConfigure,
	onOpenTab,
}: {
	onConfigure: () => void;
	onOpenTab?: (tab: CostsTab, query?: Record<string, string>) => void;
}) {
	return <CostsDashboard onConfigure={onConfigure} onOpenTab={onOpenTab} />;
}
