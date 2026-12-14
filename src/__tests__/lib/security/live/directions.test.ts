/**
 * SHIELD: one Live view — which direction tabs a person gets, which one
 * opens, the outbound scope, and where /traffic now goes.
 */
import { DEFAULT_OUTBOUND_SCOPE, OUTBOUND_LIVE_HREF, directionsFor, parseOutboundScope, resolveDirection, trafficRedirectHref, withDirection } from "@/lib/security/live/directions";

describe("directionsFor", () => {
	it.each([
		[{ inbound: true, outbound: true }, ["inbound", "map", "outbound", "both"]],
		[{ inbound: true, outbound: false }, ["inbound", "map"]],
		[{ inbound: false, outbound: true }, ["outbound"]],
		[{ inbound: false, outbound: false }, []],
	])("%j gets %j", (access, tabs) => {
		expect(directionsFor(access)).toEqual(tabs);
	});

	it("gives nothing when access is unknown", () => {
		expect(directionsFor(null)).toEqual([]);
		expect(directionsFor(undefined)).toEqual([]);
	});
});

describe("resolveDirection", () => {
	const all = directionsFor({ inbound: true, outbound: true });
	it("opens the asked-for direction when allowed", () => {
		expect(resolveDirection("outbound", all)).toBe("outbound");
		expect(resolveDirection("both", all)).toBe("both");
	});
	it("opens the first allowed one when none, an unknown or a forbidden one is asked for", () => {
		expect(resolveDirection(null, all)).toBe("inbound");
		expect(resolveDirection("sideways", all)).toBe("inbound");
		expect(resolveDirection("inbound", ["outbound"])).toBe("outbound");
		expect(resolveDirection("both", ["inbound"])).toBe("inbound");
	});
	it("opens nothing for a person with no direction", () => {
		expect(resolveDirection("inbound", [])).toBeNull();
	});
});

describe("parseOutboundScope", () => {
	it("defaults to the whole organization, as /traffic was", () => {
		expect(DEFAULT_OUTBOUND_SCOPE).toBe("organization");
		expect(parseOutboundScope(null)).toBe("organization");
		expect(parseOutboundScope("")).toBe("organization");
	});
	it("accepts the two scopes and refuses anything else", () => {
		expect(parseOutboundScope("environment")).toBe("environment");
		expect(parseOutboundScope("organization")).toBe("organization");
		expect(parseOutboundScope("org-2")).toBeNull();
	});
});

describe("withDirection", () => {
	it("keeps other parameters and sets the view", () => {
		expect(new URLSearchParams(withDirection("?app=checkout", "both")).get("view")).toBe("both");
		expect(new URLSearchParams(withDirection("?app=checkout", "both")).get("app")).toBe("checkout");
	});
	it("drops the inbound replay link when leaving inbound, and keeps it on inbound", () => {
		const out = new URLSearchParams(withDirection("?replay=a,b&t=3", "outbound", "environment"));
		expect(out.get("replay")).toBeNull();
		expect(out.get("t")).toBeNull();
		expect(out.get("scope")).toBe("environment");
		const back = new URLSearchParams(withDirection("?replay=a,b&t=3&scope=environment", "inbound"));
		expect(back.get("replay")).toBe("a,b");
		expect(back.get("t")).toBe("3");
		expect(back.get("scope")).toBeNull();
	});
});

describe("trafficRedirectHref", () => {
	it("sends /traffic to the outbound view", () => {
		expect(OUTBOUND_LIVE_HREF).toBe("/security/live?view=outbound");
		expect(trafficRedirectHref({})).toBe("/security/live?view=outbound");
		expect(trafficRedirectHref(null)).toBe("/security/live?view=outbound");
	});
	it("keeps every query parameter, repeated ones too, and forces the view", () => {
		expect(trafficRedirectHref({ window: "1h", scope: "environment", tag: ["a", "b"], view: "inbound", gone: undefined })).toBe("/security/live?view=outbound&window=1h&scope=environment&tag=a&tag=b");
		expect(trafficRedirectHref(new URLSearchParams("x=1&x=2"))).toBe("/security/live?view=outbound&x=1&x=2");
	});
});
