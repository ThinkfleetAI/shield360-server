// SHIELD: security consolidation — Security → Detections is one list (the
// owner's "one list + Cases"): every source in one table, narrowed by source
// chips (?source=a,b; absent: every source). A row opens a side panel with its
// details and actions; a source with tooling of its own (the analyst's inbox,
// the email campaigns, the data protection report, …) keeps it as a view
// under /detections that the panel opens, focused on the row where it can be.
// Pure and client-safe.
//
// The pages that were the hub's tabs redirect here: a bare old address to the
// list narrowed to its source, an address that named one record or filter
// (?finding=, ?event=, ?id=, ?violation=, ?category=, …) to the source's view
// with that query, so every link already sent still opens what it named.

import { RUNTIME_EVENTS_PATH } from "@/lib/security/runtime-events/shared";
import { DETECTION_SOURCES, type DetectionSource } from "./unified";

export const DETECTIONS_PATH = "/detections";

/** Each source's own view (its tooling), where it has one beyond the list. */
export const DETECTION_SOURCE_VIEWS: Readonly<Partial<Record<DetectionSource, string>>> = Object.freeze({
	analyst: "/detections/analyst",
	missed_threat: "/detections/missed-threats",
	email_threat: "/detections/email-threats",
	data_protection: "/detections/data-protection",
	prompt_injection: "/detections/prompt-injection",
	sandbox: "/detections/sandbox",
	violation: "/detections/violations",
	waf: RUNTIME_EVENTS_PATH,
	tetragon: RUNTIME_EVENTS_PATH,
});

/** A source's view, with a query (a record to open, a filter). */
export function detectionViewHref(source: DetectionSource, query: Record<string, string> = {}): string {
	const base = DETECTION_SOURCE_VIEWS[source] ?? DETECTIONS_PATH;
	const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v));
	const rest = q.toString();
	return rest ? `${base}?${rest}` : base;
}

const SOURCE_PARAM = "source";

/** The sources a ?source= value names (comma-separated, unknown ones dropped); null: every source. */
export function detectionSourcesOf(raw: string | null | undefined): DetectionSource[] | null {
	const picked = (raw ?? "")
		.split(",")
		.map((s) => s.trim())
		.filter((s): s is DetectionSource => (DETECTION_SOURCES as readonly string[]).includes(s));
	const unique = Array.from(new Set(picked));
	return unique.length && unique.length < DETECTION_SOURCES.length ? unique : null;
}

/** The list, narrowed to some sources (all of them: the bare list). */
export function detectionsHref(sources: readonly DetectionSource[] | null = null): string {
	const named = sources ? DETECTION_SOURCES.filter((s) => sources.includes(s)) : [];
	return named.length && named.length < DETECTION_SOURCES.length ? `${DETECTIONS_PATH}?${SOURCE_PARAM}=${named.join(",")}` : DETECTIONS_PATH;
}

/** The pages that were the Detections hub's tabs (and Policies → Violations), with the sources each held. */
export const LEGACY_DETECTION_PAGES = {
	analyst: { path: "/analyst/findings", sources: ["analyst"] },
	missed_threats: { path: "/security/missed-threats", sources: ["missed_threat"] },
	email_threats: { path: "/security/email-threats", sources: ["email_threat"] },
	data_protection: { path: "/compliance/data-protection", sources: ["data_protection"] },
	prompt_injection: { path: "/compliance/prompt-injection", sources: ["prompt_injection"] },
	sandbox: { path: "/compliance/sandbox-decisions", sources: ["sandbox"] },
	violations: { path: "/compliance/policies/violations", sources: ["violation"] },
	runtime: { path: RUNTIME_EVENTS_PATH, sources: ["waf", "tetragon"] },
} as const satisfies Record<string, { path: string; sources: readonly DetectionSource[] }>;
export type LegacyDetectionPage = keyof typeof LEGACY_DETECTION_PAGES;

type Search = Record<string, string | string[] | undefined>;

/** Where an old tab's address leads: the narrowed list when bare, else the source's view with the query. */
export function legacyDetectionRedirect(page: LegacyDetectionPage, search: Search): string {
	const { sources } = LEGACY_DETECTION_PAGES[page];
	const q = new URLSearchParams();
	for (const [k, v] of Object.entries(search || {})) {
		for (const one of Array.isArray(v) ? v : v === undefined ? [] : [v]) q.append(k, one);
	}
	if (!q.toString()) return detectionsHref(sources);
	const view = DETECTION_SOURCE_VIEWS[sources[0]] ?? DETECTIONS_PATH;
	return `${view}?${q.toString()}`;
}
