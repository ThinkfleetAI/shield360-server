import type { EdgeWafExclusion } from "@/lib/platform/edge/waf-settings";
import crsCatalogue from "@/lib/security/runtime-events/crs-rules.json";
import type { EdgeClass } from "./generic";

// SHIELD: generic protection — the Edge side of an attack class (generic.ts):
// its CRS rule ids and whether Edge's exclusions take all of them out on a
// route. Pure; server code (it reads the CRS catalog, crs-rules.json).

type CrsRule = { paranoia?: number };
const CRS_RULES = (crsCatalogue as { rules: Record<string, CrsRule> }).rules;

/** SHIELD: generic protection — the rule ids of an Edge class: its own, or every paranoia level 1 rule of its group. */
export function crsClassRuleIds(cls: EdgeClass): number[] {
	if (cls.rules.length) return cls.rules;
	return Object.entries(CRS_RULES)
		.filter(([id, r]) => id.startsWith(cls.group) && r.paranoia === 1)
		.map(([id]) => Number(id))
		.sort((a, b) => a - b);
}

/**
 * SHIELD: generic protection — whether every rule of a class is excluded on a
 * route: route-wide exclusions only (one scoped to a path, method or target
 * still leaves the rest of the route checked), the route's own and "*".
 */
export function classExclusionCheck(exclusions: EdgeWafExclusion[]): (route: string, cls: EdgeClass) => boolean {
	const removed = new Map<string, Set<number>>();
	for (const x of exclusions) {
		if (x.pathPrefix || x.methods?.length || x.targets?.length) continue;
		const set = removed.get(x.route) ?? new Set<number>();
		for (const id of x.rules) set.add(id);
		removed.set(x.route, set);
	}
	return (route, cls) => {
		const ids = crsClassRuleIds(cls);
		const all = removed.get("*");
		const own = removed.get(route);
		return ids.length > 0 && ids.every((id) => !!all?.has(id) || !!own?.has(id));
	};
}

