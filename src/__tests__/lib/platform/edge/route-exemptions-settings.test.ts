import { edgeWafPolicy } from "@/lib/platform/edge/waf-policy";
import { emptyEdgeWaf, parseEdgeWaf, routeWafOverride } from "@/lib/platform/edge/waf-settings";

// SHIELD: per-route exemptions (cli/internal/edge/route_exemptions.go) — a
// route's decoys, IP bans, honeypots and reputation reach Edge as
// edgeWaf.routes[name].exemptions, monitor or off, only what is set.

describe("Edge per-route exemptions", () => {
	it("parses monitor and off and refuses anything else", () => {
		const s = parseEdgeWaf({ routes: { "fairlyfam-api": { exemptions: { decoys: "monitor", ipBan: "off", honeypots: null } } } })!;
		expect(s.routes["fairlyfam-api"].exemptions).toEqual({ decoys: "monitor", ipBan: "off", honeypots: null, reputation: null });
		expect(parseEdgeWaf({ routes: { a: { exemptions: { decoys: "block" } } } })).toBeNull();
		expect(parseEdgeWaf({ routes: { a: { exemptions: { bans: "off" } } } })).toBeNull();
		expect(parseEdgeWaf({ routes: { a: { exemptions: "monitor" } } })).toBeNull();
		expect(parseEdgeWaf({ routes: { a: { exemptions: {} } } })!.routes.a.exemptions).toBeNull();
		expect(emptyEdgeWaf().defaults.exemptions).toBeNull();
	});

	it("sends only what is set, and nothing for routes without", () => {
		const s = parseEdgeWaf({ routes: { ff: { exemptions: { decoys: "monitor", reputation: "monitor" } }, shop: { mode: "block" } } })!;
		const p = edgeWafPolicy(s)! as { routes: Record<string, { exemptions?: unknown }> };
		expect(p.routes.ff.exemptions).toEqual({ decoys: "monitor", reputation: "monitor" });
		expect(p.routes.shop).not.toHaveProperty("exemptions");
	});

	it("counts as a route's own setting", () => {
		const s = parseEdgeWaf({ routes: { ff: { exemptions: { honeypots: "off" } } } })!;
		expect(routeWafOverride(s, "ff")?.exemptions?.honeypots).toBe("off");
	});
});
