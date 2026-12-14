import { editEdgeWaf } from "@/lib/platform/edge/block-address";
import { EDGE_WAF_MODES, MAX_EDGE_WAF_ROUTES, emptyRouteSettings, type EdgeWafMode, type EdgeWafRouteSettings } from "@/lib/platform/edge/waf-settings";

// SHIELD: "Block WAF matches on this route" from a runtime event. Sets one
// route's WAF mode in the environment's Edge settings, the same value the
// firewall settings edit; enrolled instances pick it up with their next policy
// read. `null` hands the route back to the instance's own file. The mode that
// was there comes back with the answer, so undo puts exactly that back.

export type RouteModeError = "invalid" | "full";
export type RouteModeResult = { ok: true; route: string; mode: EdgeWafMode | null; before: EdgeWafMode | null; changed: boolean } | { ok: false; reason: RouteModeError };

// A named route only: "*" would change every app behind Edge from one event.
const ROUTE_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/** The route and mode in a request body, or null. */
export function parseRouteMode(body: unknown): { route: string; mode: EdgeWafMode | null } | null {
	if (!body || typeof body !== "object" || Array.isArray(body)) return null;
	const { route, mode } = body as Record<string, unknown>;
	if (typeof route !== "string" || !ROUTE_NAME.test(route)) return null;
	if (mode !== null && !(EDGE_WAF_MODES as readonly unknown[]).includes(mode)) return null;
	return { route, mode: mode as EdgeWafMode | null };
}

const isEmpty = (r: EdgeWafRouteSettings) => Object.values(r).every((v) => v === null);

export async function setEdgeRouteMode(databaseConfigId: string, userId: string, route: string, mode: EdgeWafMode | null): Promise<RouteModeResult> {
	let before: EdgeWafMode | null = null;
	const result = await editEdgeWaf<RouteModeError>(databaseConfigId, userId, (waf) => {
		const current = waf.routes[route];
		before = current?.mode ?? null;
		if (before === mode) return waf;
		if (!current && Object.keys(waf.routes).length >= MAX_EDGE_WAF_ROUTES) return { refused: "full" };
		const next = { ...(current ?? emptyRouteSettings()), mode };
		const routes = { ...waf.routes, [route]: next };
		// Undo leaves no empty entry behind to count against the limit.
		if (isEmpty(next)) delete routes[route];
		return { ...waf, routes };
	});
	return "reason" in result ? { ok: false, reason: result.reason } : { ok: true, route, mode, before, changed: result.changed };
}
