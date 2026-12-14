// SHIELD: unified explore — one screen for logs and spans (Logs | Spans |
// Both), with its tabs, and where every old explorer URL goes now. Pure and
// client-safe: the pages, the menus and the tests read it.
//
// The old explorers (/logs, /logs/traces and its tabs, /telemetry,
// /telemetry/query, Security's /security/logs and /security/traces) redirect
// here with every query parameter they were given, so bookmarks, alert links
// and the links other pages still build keep working.

/** Engineering's Explore screen. */
export const EXPLORE_PATH = "/explore";
/** SHIELD: workspace isolation — Security's own copy of it (lib/workspaces/routes.ts WORKSPACE_MIRRORS). */
export const SECURITY_EXPLORE_PATH = "/security/explore";

/** The tabs of Engineering's Explore screen, beside the explorer itself. */
export const EXPLORE_FUNNELS_PATH = "/explore/funnels";
export const EXPLORE_COMPARE_PATH = "/explore/compare";
export const EXPLORE_EXCEPTIONS_PATH = "/explore/exceptions";
export const EXPLORE_METRICS_PATH = "/explore/metrics";
export const EXPLORE_QUERY_PATH = "/explore/query";

/** What the explorer lists: log lines, spans, or both interleaved by time. */
export const EXPLORE_SOURCES = ["logs", "spans", "both"] as const;
export type ExploreSource = (typeof EXPLORE_SOURCES)[number];
export const DEFAULT_EXPLORE_SOURCE: ExploreSource = "both";
export const isExploreSource = (v: unknown): v is ExploreSource => typeof v === "string" && (EXPLORE_SOURCES as readonly string[]).includes(v);

/** With spans: one row per request (its root span), or every span. */
export const EXPLORE_SPAN_VIEWS = ["traces", "spans"] as const;
export type ExploreSpanView = (typeof EXPLORE_SPAN_VIEWS)[number];
export const DEFAULT_EXPLORE_SPAN_VIEW: ExploreSpanView = "traces";

/** The URL parameters the screen reads. */
export const EXPLORE_SOURCE_PARAM = "source";
export const EXPLORE_VIEW_PARAM = "view";

type Params = Record<string, string | string[] | undefined>;

const first = (value: string | string[] | null | undefined) => (Array.isArray(value) ? value[0] : value ?? undefined);

/** The source a URL asks for; anything else is the default. */
export function parseExploreSource(value: string | string[] | null | undefined): ExploreSource {
	const asked = first(value);
	return isExploreSource(asked) ? asked : DEFAULT_EXPLORE_SOURCE;
}

/** The spans view a URL asks for; anything else is the default. */
export function parseExploreSpanView(value: string | string[] | null | undefined): ExploreSpanView {
	const asked = first(value);
	return asked === "spans" || asked === "traces" ? asked : DEFAULT_EXPLORE_SPAN_VIEW;
}

/** `path` with the parameters kept (repeats too), minus `drop`, then `set` over them. */
export function withParams(path: string, params: Params, set: Record<string, string> = {}, drop: readonly string[] = []): string {
	const query = new URLSearchParams();
	for (const [key, value] of Object.entries(set)) query.set(key, value);
	for (const [key, value] of Object.entries(params || {})) {
		if (drop.includes(key) || Object.prototype.hasOwnProperty.call(set, key)) continue;
		for (const one of Array.isArray(value) ? value : value === undefined ? [] : [value]) query.append(key, one);
	}
	const rest = query.toString();
	return rest ? `${path}?${rest}` : path;
}

/** The explorer on one source (and spans view), keeping the other parameters. */
export function exploreHref(base: string, source: ExploreSource, params: Params = {}, view?: ExploreSpanView): string {
	const set: Record<string, string> = { [EXPLORE_SOURCE_PARAM]: source };
	if (source === "spans" && view) set[EXPLORE_VIEW_PARAM] = view;
	return withParams(base, params, set, source === "spans" ? [] : [EXPLORE_VIEW_PARAM]);
}

/**
 * Where an old /telemetry link goes. The hub listed spans (its default),
 * exceptions and metrics, and before that logs, traces and the coding tabs,
 * which have always fallen back to traces.
 */
export function telemetryHubHref(params: Params): string {
	const tab = first(params?.tab);
	const rest = { ...params };
	delete rest.tab;
	if (tab === "logs") return exploreHref(EXPLORE_PATH, "logs", rest);
	if (tab === "traces" || tab === "sessions" || tab === "coding_users") return exploreHref(EXPLORE_PATH, "spans", rest, "traces");
	if (tab === "exceptions") return withParams(EXPLORE_EXCEPTIONS_PATH, rest);
	if (tab === "metrics") return withParams(EXPLORE_METRICS_PATH, rest);
	return exploreHref(EXPLORE_PATH, "spans", rest, "spans");
}

/** Each old explorer page and the place it now redirects to. */
export const LEGACY_EXPLORE_ROUTES: Readonly<Record<string, (params: Params) => string>> = Object.freeze({
	"/logs": (params: Params) => exploreHref(EXPLORE_PATH, "logs", params),
	"/logs/traces": (params: Params) => exploreHref(EXPLORE_PATH, "spans", params, "traces"),
	"/logs/traces/funnels": (params: Params) => withParams(EXPLORE_FUNNELS_PATH, params),
	"/logs/traces/compare": (params: Params) => withParams(EXPLORE_COMPARE_PATH, params),
	"/telemetry": telemetryHubHref,
	"/telemetry/query": (params: Params) => withParams(EXPLORE_QUERY_PATH, params),
	"/security/logs": (params: Params) => exploreHref(SECURITY_EXPLORE_PATH, "logs", params),
	"/security/traces": (params: Params) => exploreHref(SECURITY_EXPLORE_PATH, "spans", params, "traces"),
});

/** The new URL for an old explorer page (exact path), or null when the path is not one. */
export function legacyExploreHref(pathname: string, params: Params = {}): string | null {
	const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
	const target = Object.prototype.hasOwnProperty.call(LEGACY_EXPLORE_ROUTES, path) ? LEGACY_EXPLORE_ROUTES[path] : null;
	return target ? target(params) : null;
}
