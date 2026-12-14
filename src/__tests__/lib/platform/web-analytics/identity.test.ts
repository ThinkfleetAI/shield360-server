/**
 * @jest-environment node
 *
 * SHIELD: web analytics — the identity graph's confidence rules, the links
 * of one page view, and how client addresses are kept (the network as Edge
 * reports it, the full address only when retention allows).
 */
import { canonicalIp, clientIpFor, ipIdentifier, isNetwork, linkConfidence, linksOf, networkOf } from "@/lib/platform/web-analytics/identity";
import { ipStorageOf } from "@/lib/platform/web-analytics/privacy";
import { DEFAULT_DATA_RETENTION } from "@/lib/platform/retention/model";

describe("link confidence", () => {
	it("is certain for a visitor id and its session", () => {
		expect(linkConfidence("visitor_id", "session")).toBe("certain");
		expect(linkConfidence("session", "visitor_id")).toBe("certain");
		expect(linkConfidence("edge_sid", "session")).toBe("certain");
		expect(linkConfidence("edge_sid", "visitor_id")).toBe("certain");
	});

	it("is high for a fingerprint with an address, and for a fingerprint with a session or visitor", () => {
		expect(linkConfidence("browser_fp", "ip")).toBe("high");
		expect(linkConfidence("ip", "browser_fp")).toBe("high");
		expect(linkConfidence("edge_fp", "ip")).toBe("high");
		expect(linkConfidence("browser_fp", "session")).toBe("high");
		expect(linkConfidence("browser_fp", "visitor_id")).toBe("high");
	});

	it("is low for an address alone", () => {
		expect(linkConfidence("session", "ip")).toBe("low");
		expect(linkConfidence("visitor_id", "ip")).toBe("low");
		expect(linkConfidence("ip", "edge_sid")).toBe("low");
	});
});

describe("linksOf", () => {
	it("links every pair in both directions", () => {
		const links = linksOf({ session: "s1", visitor_id: "v1", browser_fp: "f1", ip: "203.0.113.0/24" });
		expect(links).toHaveLength(12);
		const find = (a: string, b: string) => links.find((l) => l.aKind === a && l.bKind === b);
		expect(find("visitor_id", "session")).toMatchObject({ aValue: "v1", bValue: "s1", confidence: "certain" });
		expect(find("session", "visitor_id")).toMatchObject({ confidence: "certain" });
		expect(find("browser_fp", "ip")).toMatchObject({ confidence: "high" });
		expect(find("session", "ip")).toMatchObject({ confidence: "low" });
	});

	it("links only what is present: without consent, a session and an address", () => {
		const links = linksOf({ session: "s1", ip: "203.0.113.0/24", visitor_id: "" });
		expect(links.map((l) => `${l.aKind}>${l.bKind}:${l.confidence}`)).toEqual(["session>ip:low", "ip>session:low"]);
		expect(linksOf({ session: "s1" })).toEqual([]);
	});
});

describe("client addresses", () => {
	it("computes the network as Edge writes it (/24, /48)", () => {
		expect(networkOf("203.0.113.77")).toBe("203.0.113.0/24");
		expect(networkOf("::ffff:203.0.113.77")).toBe("203.0.113.0/24");
		expect(networkOf("2001:db8:1:2::5")).toBe("2001:db8:1::/48");
		expect(networkOf("2001:0db8:0000:0000:0000:0000:0000:0001")).toBe("2001:db8::/48");
		expect(networkOf("2001:0:5:6::1")).toBe("2001:0:5::/48");
		expect(networkOf("not an ip")).toBeNull();
	});

	it("canonicalizes addresses", () => {
		expect(canonicalIp("2001:DB8:0:0:0:0:0:1")).toBe("2001:db8::1");
		expect(canonicalIp("::ffff:10.0.0.1")).toBe("10.0.0.1");
		expect(canonicalIp("1.2.3")).toBeNull();
	});

	it("recognizes networks it would write and nothing else", () => {
		expect(isNetwork("203.0.113.0/24")).toBe(true);
		expect(isNetwork("2001:db8:1::/48")).toBe(true);
		expect(isNetwork("203.0.113.5/24")).toBe(false);
		expect(isNetwork("203.0.0.0/16")).toBe(false);
		expect(isNetwork("203.0.113.5")).toBe(false);
	});

	it("keeps the full address only when retention allows it", () => {
		expect(clientIpFor("203.0.113.77", "network")).toEqual({ ip: "", network: "203.0.113.0/24" });
		expect(clientIpFor("203.0.113.77", "address")).toEqual({ ip: "203.0.113.77", network: "203.0.113.0/24" });
		expect(clientIpFor(null, "address")).toEqual({ ip: "", network: "" });
		expect(ipIdentifier({ ip: "", network: "203.0.113.0/24" })).toBe("203.0.113.0/24");
		expect(ipIdentifier({ ip: "203.0.113.77", network: "203.0.113.0/24" })).toBe("203.0.113.77");
	});

	it("stores the full address only when the organization turned personal-data masking off", () => {
		expect(ipStorageOf({ settings: { ...DEFAULT_DATA_RETENTION }, organisationId: "org" })).toBe("network");
		expect(ipStorageOf({ settings: { ...DEFAULT_DATA_RETENTION, maskPii: false }, organisationId: "org" })).toBe("address");
		expect(ipStorageOf({ settings: { ...DEFAULT_DATA_RETENTION, maskPii: false }, organisationId: "org", fallback: true })).toBe("network");
		expect(ipStorageOf({ settings: { ...DEFAULT_DATA_RETENTION, maskPii: false }, organisationId: null })).toBe("network");
	});
});
