import { edgeWafPolicy } from "@/lib/platform/edge/waf-policy";
import { emptyEdgeWaf, parseEdgeWaf, routeWafOverride } from "@/lib/platform/edge/waf-settings";

// SHIELD: trusted device keys (cli/internal/edge/devices.go) — the console's
// device mode reaches Edge as edgeWaf.routes[name].devices, and devicePaths
// only with required.

describe("Edge trusted device settings", () => {
	it("parses the modes and refuses anything else", () => {
		for (const mode of ["off", "optional", "required"]) {
			expect(parseEdgeWaf({ routes: { kiosk: { devices: mode } } })!.routes.kiosk.devices).toBe(mode);
		}
		expect(parseEdgeWaf({ routes: { kiosk: { devices: "always" } } })).toBeNull();
		expect(parseEdgeWaf({ routes: { kiosk: { devices: true } } })).toBeNull();
		expect(emptyEdgeWaf().defaults.devices).toBeNull();
	});

	it("takes device paths only with required, each starting with /", () => {
		const s = parseEdgeWaf({ routes: { kiosk: { devices: "required", devicePaths: ["/display", "/board/live"] } } })!;
		expect(s.routes.kiosk.devicePaths).toEqual(["/display", "/board/live"]);
		expect(parseEdgeWaf({ routes: { kiosk: { devices: "optional", devicePaths: ["/display"] } } })).toBeNull();
		expect(parseEdgeWaf({ routes: { kiosk: { devices: "required", devicePaths: ["display"] } } })).toBeNull();
		expect(parseEdgeWaf({ routes: { kiosk: { devices: "required", devicePaths: "/display" } } })).toBeNull();
		expect(parseEdgeWaf({ routes: { kiosk: { devices: "required", devicePaths: Array(51).fill("/a") } } })).toBeNull();
		expect(parseEdgeWaf({ routes: { kiosk: { devices: "required", devicePaths: [] } } })!.routes.kiosk.devicePaths).toBeNull();
	});

	it("sends them only when set", () => {
		const s = parseEdgeWaf({ defaults: { devices: "optional" }, routes: { kiosk: { devices: "required", devicePaths: ["/display"] }, shop: { mode: "block" } } })!;
		const p = edgeWafPolicy(s)! as { routes: Record<string, { devices?: unknown; devicePaths?: unknown }> };
		expect(p.routes["*"]).toEqual(expect.objectContaining({ devices: "optional" }));
		expect(p.routes["*"]).not.toHaveProperty("devicePaths");
		expect(p.routes.kiosk).toEqual(expect.objectContaining({ devices: "required", devicePaths: ["/display"] }));
		expect(p.routes.shop).not.toHaveProperty("devices");
	});

	it("counts as a route's own setting", () => {
		const s = parseEdgeWaf({ routes: { kiosk: { devices: "required" } } })!;
		expect(routeWafOverride(s, "kiosk")?.devices).toBe("required");
	});
});
