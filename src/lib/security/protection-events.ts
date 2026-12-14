// SHIELD: security consolidation — Security → App protection → Events, what
// each layer of app protection caught on one page, filtered by layer (pure,
// client-safe):
//
//   ?layer=waf (absent)  Shield360 Edge's web application firewall (was /security/waf)
//   ?layer=rasp          runtime protection's attacks (was /security/rasp)
//   ?layer=host          the host agent's hosts and issues (was /security/hosts)
//
// Each layer's own filters (?window=, ?app=, ?attack=, ?route=, …) ride along;
// the old pages redirect here with their query.

export const PROTECTION_EVENTS_PATH = "/security/events";

export const PROTECTION_LAYERS = ["waf", "rasp", "host"] as const;
export type ProtectionLayer = (typeof PROTECTION_LAYERS)[number];
export const protectionLayerOf = (raw: string | null | undefined): ProtectionLayer => ((PROTECTION_LAYERS as readonly string[]).includes(raw ?? "") ? (raw as ProtectionLayer) : "waf");

/** One layer's events, with its filters. */
export function protectionEventsHref(layer: ProtectionLayer, extra: Record<string, string> = {}): string {
	const q = new URLSearchParams();
	if (layer !== "waf") q.set("layer", layer);
	for (const [k, v] of Object.entries(extra)) if (v) q.set(k, v);
	const rest = q.toString();
	return rest ? `${PROTECTION_EVENTS_PATH}?${rest}` : PROTECTION_EVENTS_PATH;
}

type Search = Record<string, string | string[] | undefined>;

/** Where an old layer page's address leads: its layer here, with its query (a stray layer is this page's). */
export function legacyProtectionEventsRedirect(layer: ProtectionLayer, search: Search): string {
	const q = new URLSearchParams();
	if (layer !== "waf") q.set("layer", layer);
	for (const [k, v] of Object.entries(search || {})) {
		if (k === "layer") continue;
		for (const one of Array.isArray(v) ? v : v === undefined ? [] : [v]) q.append(k, one);
	}
	const rest = q.toString();
	return rest ? `${PROTECTION_EVENTS_PATH}?${rest}` : PROTECTION_EVENTS_PATH;
}
