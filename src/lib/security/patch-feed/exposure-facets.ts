import { recentValues, type FacetDef } from "@/lib/ui/facets";
import { COVERAGE_STATES, type Exposure } from "./exposure";

// SHIELD: faceted lists — the Known CVEs facets, over the exposures the page
// already read (lib/ui/facets.ts counts them): severity, open or resolved,
// coverage (the protection layer: virtual patch, function guard, generic,
// upgrade), known exploited, app, and seen in the last 24 hours. Pure.

export const EXPOSURE_FACET_KEYS = ["status", "severity", "coverage", "kev", "app", "seen"] as const;
export type ExposureFacetKey = (typeof EXPOSURE_FACET_KEYS)[number];

export const EXPOSURE_SEVERITIES = ["critical", "high", "medium", "low", "unknown"] as const;
export const EXPOSURE_STATUSES = ["open", "resolved"] as const;
export const KEV_VALUE = "kev";

export const severityOf = (e: Pick<Exposure, "severity">) => (e.severity || "unknown").toLowerCase();

export function exposureFacets(now: Date): FacetDef<Exposure>[] {
	return [
		{ key: "status", valuesOf: (e) => [e.resolved ? "resolved" : "open"], order: EXPOSURE_STATUSES, keepEmpty: true },
		{ key: "severity", valuesOf: (e) => [severityOf(e)], order: EXPOSURE_SEVERITIES },
		{ key: "coverage", valuesOf: (e) => [e.coverage], order: COVERAGE_STATES, keepEmpty: true },
		{ key: "kev", valuesOf: (e) => (e.kev ? [KEV_VALUE] : []) },
		{ key: "app", valuesOf: (e) => Array.from(new Set(e.assets.map((a) => a.name))) },
		{ key: "seen", valuesOf: (e) => recentValues(e.lastSeen, now) },
	];
}
