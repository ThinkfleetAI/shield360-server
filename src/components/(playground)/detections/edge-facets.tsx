"use client";

/**
 * SHIELD: faceted lists — the count sidebar beside the Edge events list:
 * decision, attack category, app and the last 24 hours against the window,
 * from the aggregates the same events answer carries
 * (lib/security/runtime-events/facets.ts). A click sets the page's own
 * filter (or window), which reads the list again as any filter does.
 */

import FacetSidebar, { type FacetSidebarGroup } from "@/components/common/facet-sidebar";
import getMessage from "@/constants/messages";
import { edgeFacetCounts } from "@/lib/security/runtime-events/facets";
import type { RuntimeEventsAnswer } from "@/lib/security/runtime-events/shared";
import { RECENT_VALUE } from "@/lib/ui/facets";
import type { DetectionWindow } from "./use-detections";

type WafAnswer = Extract<RuntimeEventsAnswer, { source: "waf" }>;
export type EdgeFacetKey = "decision" | "category" | "app";

export default function EdgeFacets({
	data,
	period,
	windowMs,
	filters,
	onFilter,
	onPeriod,
	loading,
}: {
	data: WafAnswer;
	period: DetectionWindow;
	windowMs: number;
	filters: Partial<Record<EdgeFacetKey, string>>;
	onFilter: (key: EdgeFacetKey, value: string | undefined) => void;
	onPeriod: (next: DetectionWindow) => void;
	loading?: boolean;
}) {
	const m = getMessage();
	const counts = edgeFacetCounts(data, new Date(), windowMs);
	const recent = period === "24h";
	const groups: FacetSidebarGroup[] = [
		{
			key: "seen",
			label: m.FACETS_TIME,
			total: recent ? undefined : counts.total,
			selected: recent ? RECENT_VALUE : undefined,
			values: [{ value: RECENT_VALUE, label: m.FACETS_LAST_24H, count: counts.recent }],
		},
		{
			key: "decision",
			label: m.RUNTIME_COL_DECISION,
			total: filters.decision ? undefined : counts.total,
			selected: filters.decision,
			values: counts.decision.map((d) => ({ value: d.value, label: m.RUNTIME_WAF_DECISION_LABELS[d.value] ?? d.value, count: d.count })),
		},
		...(counts.category
			? [
					{
						key: "category",
						label: m.EDGE_REPORT_CATEGORY,
						selected: filters.category,
						values: counts.category.map((c) => ({ value: c.value, label: m.EDGE_REPORT_CATEGORY_LABELS[c.value] ?? c.value, count: c.count })),
					},
				]
			: []),
		...(counts.app
			? [
					{
						key: "app",
						label: m.DETECTIONS_FACT_APP,
						selected: filters.app,
						values: counts.app.map((a) => ({ value: a.value, label: a.value, count: a.count })),
					},
				]
			: []),
	];
	const toggle = (key: string, value: string) => {
		if (key === "seen") return onPeriod(recent ? "7d" : "24h");
		const k = key as EdgeFacetKey;
		onFilter(k, filters[k] === value ? undefined : value);
	};
	const clear = (key: string) => {
		if (key === "seen") return recent ? onPeriod("7d") : undefined;
		onFilter(key as EdgeFacetKey, undefined);
	};
	return <FacetSidebar label={m.FACETS_TITLE} groups={groups} onToggle={toggle} onClear={clear} loading={loading} />;
}
