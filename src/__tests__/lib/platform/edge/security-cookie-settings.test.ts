import { edgeWafPolicy } from "@/lib/platform/edge/waf-policy";
import { emptyEdgeWaf, parseEdgeWaf, routeWafOverride } from "@/lib/platform/edge/waf-settings";

// SHIELD: visitor identity (cli/internal/edge/identity.go) — the console's
// security session cookie switch reaches Edge as
// edgeWaf.routes[name].securityCookie, a boolean or nothing.

describe("Edge security session cookie setting", () => {
	it("parses a boolean and refuses anything else", () => {
		expect(parseEdgeWaf({ routes: { shop: { securityCookie: true } } })!.routes.shop.securityCookie).toBe(true);
		expect(parseEdgeWaf({ defaults: { securityCookie: false } })!.defaults.securityCookie).toBe(false);
		expect(parseEdgeWaf({ routes: { shop: { securityCookie: "on" } } })).toBeNull();
		expect(parseEdgeWaf({ routes: { shop: { securityCookie: 1 } } })).toBeNull();
		expect(emptyEdgeWaf().defaults.securityCookie).toBeNull();
	});

	it("sends it only when set, on the * route and on named routes", () => {
		const s = parseEdgeWaf({ defaults: { securityCookie: true }, routes: { api: { securityCookie: false }, shop: { mode: "block" } } })!;
		const p = edgeWafPolicy(s)! as { routes: Record<string, { securityCookie?: unknown }> };
		expect(p.routes["*"].securityCookie).toBe(true);
		expect(p.routes.api.securityCookie).toBe(false);
		expect(p.routes.shop).not.toHaveProperty("securityCookie");
		expect(edgeWafPolicy(emptyEdgeWaf())).toBeUndefined();
	});

	it("counts as a route's own setting", () => {
		const s = parseEdgeWaf({ routes: { shop: { securityCookie: true } } })!;
		expect(routeWafOverride(s, "shop")?.securityCookie).toBe(true);
	});
});
