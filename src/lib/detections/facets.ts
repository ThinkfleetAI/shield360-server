import { facetCounts, filterByFacets, recentValues, type FacetCounts, type FacetDef, type FacetSelection } from "@/lib/ui/facets";
import { DETECTION_SOURCES, type Detection, type DetectionSource } from "./unified";

// SHIELD: faceted lists — the All detections facets over the detections the
// page already read from every source (no read per facet): status, severity,
// layer (the source), app and seen in the last 24 hours. The source chips
// pick several layers at once; the layer facet counts every source the other
// facets leave, and the other facets count only the sources picked. Pure.

export const DETECTION_FACET_KEYS = ["status", "severity", "layer", "app", "seen"] as const;
export type DetectionFacetKey = (typeof DETECTION_FACET_KEYS)[number];

export const appsOfDetection = (d: Pick<Detection, "app" | "apps">): string[] => Array.from(new Set((d.apps?.length ? d.apps : d.app ? [d.app] : []).filter(Boolean)));

export function detectionFacets(now: Date): FacetDef<Detection>[] {
	return [
		{ key: "status", valuesOf: (d) => [d.status], order: ["open", "resolved", "logged"], keepEmpty: true },
		{ key: "severity", valuesOf: (d) => [d.severity], order: ["critical", "warning", "info"], keepEmpty: true },
		{ key: "layer", valuesOf: (d) => [d.source], order: DETECTION_SOURCES },
		{ key: "app", valuesOf: appsOfDetection },
		{ key: "seen", valuesOf: (d) => recentValues(d.at, now) },
	];
}

/**
 * Counts per facet and the rows to show: `items` are the detections the
 * search and severity floor leave; `sources` the source chips picked.
 */
export function detectionFacetView(items: Detection[], sources: ReadonlySet<DetectionSource>, selection: FacetSelection, now: Date): { counts: FacetCounts; shown: Detection[] } {
	const defs = detectionFacets(now);
	const picked = items.filter((d) => sources.has(d.source));
	const counts = facetCounts(picked, defs, selection);
	// The layer facet counts every source, so a source not picked still shows what picking it would add.
	counts.layer = facetCounts(items, defs, { ...selection, layer: undefined }).layer;
	return { counts, shown: filterByFacets(picked, defs, selection) };
}
