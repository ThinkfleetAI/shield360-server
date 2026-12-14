// SHIELD: one Live view — Security → Live shows traffic coming in to the
// environment's apps (inbound), what the agents and computers call out to
// (outbound), or both joined. Pure and client-safe: the page, the /traffic
// redirect and the routes share these names and parsers.

export const LIVE_PATH = "/security/live";
export const LIVE_VIEW_PARAM = "view";
export const LIVE_SCOPE_PARAM = "scope";

// SHIELD: attack map — "map" is the inbound data drawn on a world map, so it needs inbound access.
export const LIVE_DIRECTIONS = ["inbound", "map", "outbound", "both"] as const;
export type LiveDirection = (typeof LIVE_DIRECTIONS)[number];

/** Outbound reads either the environment selected in the header or every environment of the organization the person may read. */
export const OUTBOUND_SCOPES = ["environment", "organization"] as const;
export type OutboundScope = (typeof OUTBOUND_SCOPES)[number];
/** Today's /traffic behavior: the whole organization. */
export const DEFAULT_OUTBOUND_SCOPE: OutboundScope = "organization";

/** Where the outbound view lives, for links that used to open /traffic. */
export const OUTBOUND_LIVE_HREF = `${LIVE_PATH}?${LIVE_VIEW_PARAM}=outbound`;

/** What the person may see, per direction. Presentation only: each data route checks again. */
export type LiveDirectionAccess = { inbound: boolean; outbound: boolean };

export const isLiveDirection = (v: unknown): v is LiveDirection => typeof v === "string" && (LIVE_DIRECTIONS as readonly string[]).includes(v);

/** The directions the person gets a tab for: Both needs both sides. */
export function directionsFor(access: LiveDirectionAccess | null | undefined): LiveDirection[] {
	if (!access) return [];
	const out: LiveDirection[] = [];
	if (access.inbound) out.push("inbound", "map");
	if (access.outbound) out.push("outbound");
	if (access.inbound && access.outbound) out.push("both");
	return out;
}

/** The direction to show: the one asked for when the person may see it, else the first they may; null when none. */
export function resolveDirection(requested: string | null | undefined, allowed: readonly LiveDirection[]): LiveDirection | null {
	if (isLiveDirection(requested) && allowed.includes(requested)) return requested;
	return allowed[0] ?? null;
}

/** A scope from the query string: absent is the default; anything unknown is null (refused). */
export function parseOutboundScope(value: string | null | undefined): OutboundScope | null {
	if (value === null || value === undefined || value === "") return DEFAULT_OUTBOUND_SCOPE;
	return (OUTBOUND_SCOPES as readonly string[]).includes(value) ? (value as OutboundScope) : null;
}

/** The query string with the view (and, for outbound, the scope) set. Leaving inbound drops its replay link, which only inbound reads. */
export function withDirection(search: string, view: LiveDirection, scope?: OutboundScope | null): string {
	const params = new URLSearchParams(search);
	params.set(LIVE_VIEW_PARAM, view);
	if (view !== "inbound") {
		params.delete("replay");
		params.delete("t");
	}
	if (view === "outbound" && scope) params.set(LIVE_SCOPE_PARAM, scope);
	else params.delete(LIVE_SCOPE_PARAM);
	return params.toString();
}

/** Where /traffic now goes: the outbound view, with every query parameter it was given (view forced to outbound). */
export function trafficRedirectHref(query: URLSearchParams | Record<string, string | string[] | undefined> | null | undefined): string {
	const params = new URLSearchParams();
	if (query instanceof URLSearchParams) {
		query.forEach((value, key) => params.append(key, value));
	} else if (query) {
		for (const [key, value] of Object.entries(query)) {
			if (value === undefined) continue;
			for (const v of Array.isArray(value) ? value : [value]) params.append(key, v);
		}
	}
	params.delete(LIVE_VIEW_PARAM);
	const rest = params.toString();
	return `${OUTBOUND_LIVE_HREF}${rest ? `&${rest}` : ""}`;
}
