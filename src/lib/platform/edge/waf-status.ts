import type { EdgeInstanceRow } from "@/lib/platform/edge/store";
import { isOldEdgeInstance } from "@/lib/platform/edge/instance-groups";
import { routeWafOverride, type EdgeWafMode, type EdgeWafSettings } from "@/lib/platform/edge/waf-settings";

// SHIELD: WAF & RASP — what the console's firewall settings say for each app
// route. Browser-safe. It reads settings the way Edge does
// (cli/internal/edge/platform_waf.go effectiveWAF): a route with any value of
// its own replaces the defaults whole, it does not merge with them, and AI
// routes take none of this. Null means the instance's own file decides, which
// the console cannot see, so it is reported as that and never guessed.

export type WafRouteState = {
	route: string;
	/** null: the instance's own file decides. */
	enabled: boolean | null;
	mode: EdgeWafMode | null;
};

function stateOf(route: string, waf: EdgeWafSettings): WafRouteState {
	const applied = routeWafOverride(waf, route) ?? waf.defaults;
	return { route, enabled: applied.enabled, mode: applied.mode };
}

/** Every app route an enrolled instance reports or the settings name, by name. */
export function wafRouteStates(waf: EdgeWafSettings, instances: EdgeInstanceRow[]): WafRouteState[] {
	const names = new Set(Object.keys(waf.routes));
	for (const instance of instances) {
		if (instance.status === "revoked") continue;
		for (const route of instance.routes) if (!route.ai) names.add(route.name);
	}
	return Array.from(names)
		.sort()
		.map((route) => stateOf(route, waf));
}

export type WafGroups = { block: string[]; monitor: string[]; off: string[]; file: string[] };

/** Routes by what they do: off wins, then the mode; no mode set means the instance's file. */
export function groupWafRoutes(states: WafRouteState[]): WafGroups {
	const groups: WafGroups = { block: [], monitor: [], off: [], file: [] };
	for (const s of states) groups[s.enabled === false ? "off" : (s.mode ?? "file")].push(s.route);
	return groups;
}

export type EdgeInstanceCounts = { active: number; stale: number; never: number; old: number };

/**
 * Instances by status; revoked ones are gone and not counted. SHIELD: Edge
 * instances page — stale and never-reported instances silent for more than an
 * hour are dead pods from earlier restarts and deploys: they count as old, not
 * as stale, so the summary reports what is running.
 */
export function countEdgeInstances(instances: EdgeInstanceRow[], now = Date.now()): EdgeInstanceCounts {
	const counts: EdgeInstanceCounts = { active: 0, stale: 0, never: 0, old: 0 };
	for (const i of instances) {
		if (i.status === "revoked") continue;
		if (isOldEdgeInstance(i, now)) counts.old += 1;
		else if (i.status === "active" || i.status === "stale" || i.status === "never") counts[i.status] += 1;
	}
	return counts;
}
