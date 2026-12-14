"use client";

import StatusLine from "@/components/(playground)/waf-rasp/status-line";
import type { EdgeOverview } from "@/components/(playground)/waf-rasp/use-edge-overview";
import getMessage from "@/constants/messages";
import { isOldEdgeInstance } from "@/lib/platform/edge/instance-groups";
import { countEdgeInstances } from "@/lib/platform/edge/waf-status";

/** SHIELD: WAF & RASP — what opens the Edge instances tab: how many are reporting, what they serve, and the budget. */
export default function EdgeStatus({ overview }: { overview: EdgeOverview }) {
	const m = getMessage();
	const { settings, instances } = overview;
	const ready = Boolean(settings && instances);
	const counts = instances ? countEdgeInstances(instances) : { active: 0, stale: 0, never: 0, old: 0 };
	// SHIELD: Edge instances page — routes and counts from live instances only; old ones are dead pods.
	const routes = Array.from(new Set((instances || []).filter((i) => !isOldEdgeInstance(i)).flatMap((i) => i.routes.map((r) => r.name)))).sort();
	const enrolled = counts.active + counts.stale + counts.never + counts.old;
	const budget = settings?.budget ?? null;
	return (
		<StatusLine loading={!ready && overview.loading} failed={!ready && overview.failed} retry={overview.reload}>
			<p>{enrolled === 0 ? m.WAF_RASP_EDGE_NONE : m.WAF_RASP_EDGE_STATUS(counts, routes)}</p>
			<p className="text-xs text-stone-500 dark:text-stone-400">{budget ? m.WAF_RASP_EDGE_BUDGET(budget.limitUsd, budget.period) : m.WAF_RASP_EDGE_NO_BUDGET}</p>
		</StatusLine>
	);
}
