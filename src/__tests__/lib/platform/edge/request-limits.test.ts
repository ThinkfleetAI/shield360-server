import {
	bodyLimitFromP99,
	EDGE_LIMIT_BOUNDS,
	EDGE_LIMIT_KEYS,
	effectiveRouteLimits,
	limitsForEdge,
	parseEdgeLimits,
	parseLimit,
	parseRouteLimits,
	REQUEST_LIMITS_CAPABILITY,
	withRouteLimits,
} from "@/lib/platform/edge/request-limits";
import { edgeWafPolicy } from "@/lib/platform/edge/waf-policy";
import { emptyEdgeWaf, parseEdgeWaf } from "@/lib/platform/edge/waf-settings";

// SHIELD: per-route request limits (cli/internal/edge/request_limits.go): the
// console checks every value as Edge does and sends them as edgeWaf.limits.

describe("request limit settings", () => {
	it("names the heartbeat capability Edge reports", () => {
		expect(REQUEST_LIMITS_CAPABILITY).toBe("edge.request_limits");
	});

	it("accepts each limit within Edge's bounds and refuses outside them", () => {
		for (const key of EDGE_LIMIT_KEYS) {
			const b = EDGE_LIMIT_BOUNDS[key];
			expect(parseLimit(key, { value: b.min, mode: "block" })).toEqual({ value: b.min, mode: "block" });
			expect(parseLimit(key, { value: b.max, mode: "monitor" })).toEqual({ value: b.max, mode: "monitor" });
			expect(parseLimit(key, { value: b.max + 1, mode: "monitor" })).toBeNull();
			expect(parseLimit(key, { value: b.min - 1, mode: "monitor" })).toBeNull();
		}
		// xml_entities 0 means none allowed; no other limit takes 0.
		expect(parseLimit("xmlEntities", { value: 0, mode: "block" })).not.toBeNull();
		expect(parseLimit("jsonDepth", { value: 0, mode: "block" })).toBeNull();
		expect(parseLimit("bodyBytes", { value: 1.5, mode: "block" })).toBeNull();
		expect(parseLimit("bodyBytes", { value: "1024", mode: "block" })).toBeNull();
		expect(parseLimit("bodyBytes", { value: 1024, mode: "deny" })).toBeNull();
		expect(parseLimit("bodyBytes", { value: 1024, mode: "block", extra: 1 })).toBeNull();
		// Off needs no value.
		expect(parseLimit("bodyBytes", { mode: "off" })).toEqual({ value: 1, mode: "off" });
	});

	it("refuses unknown limits, bad route names and too many routes", () => {
		expect(parseRouteLimits({ nope: { value: 1, mode: "block" } })).toBeUndefined();
		expect(parseRouteLimits({})).toBeNull();
		expect(parseEdgeLimits({ "Bad Route": { bodyBytes: { value: 10, mode: "block" } } })).toBeNull();
		expect(parseEdgeLimits([])).toBeNull();
		const many = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`r${i}`, { bodyBytes: { value: 10, mode: "block" } }]));
		expect(parseEdgeLimits(many)).toBeNull();
		expect(parseEdgeLimits({ "*": { jsonDepth: { value: 64, mode: "monitor" } }, web: {} })).toEqual({ "*": { jsonDepth: { value: 64, mode: "monitor" } } });
	});

	it("is part of the WAF settings: a malformed limit makes the whole body malformed (400)", () => {
		expect(parseEdgeWaf({ limits: { web: { bodyBytes: { value: 0, mode: "block" } } } })).toBeNull();
		expect(parseEdgeWaf({ limits: { web: { bodyBytes: { value: 1 << 20, mode: "block" } } } })!.limits).toEqual({ web: { bodyBytes: { value: 1 << 20, mode: "block" } } });
		expect(parseEdgeWaf({})!).not.toHaveProperty("limits");
	});

	it("lays a route's own limits over every route's, per limit", () => {
		const limits = { "*": { jsonDepth: { value: 64, mode: "monitor" as const }, bodyBytes: { value: 1024, mode: "block" as const } }, web: { bodyBytes: { value: 4096, mode: "monitor" as const } } };
		expect(effectiveRouteLimits(limits, "web")).toEqual({ jsonDepth: { value: 64, mode: "monitor" }, bodyBytes: { value: 4096, mode: "monitor" } });
		expect(effectiveRouteLimits(limits, "api")).toEqual(limits["*"]);
		expect(effectiveRouteLimits(undefined, "api")).toEqual({});
	});

	it("goes to Edge as edgeWaf.limits, and the policy version follows it", () => {
		const s = { ...emptyEdgeWaf(), limits: { web: { bodyBytes: { value: 1 << 20, mode: "monitor" as const } } } };
		const p = edgeWafPolicy(s)! as { limits: unknown; version: string };
		expect(p.limits).toEqual({ web: { bodyBytes: { value: 1 << 20, mode: "monitor" } } });
		const q = edgeWafPolicy({ ...s, limits: { web: { bodyBytes: { value: 1 << 20, mode: "block" } } } })!;
		expect(q.version).not.toBe(p.version);
		expect(edgeWafPolicy(emptyEdgeWaf())).toBeUndefined();
		expect(edgeWafPolicy({ ...emptyEdgeWaf(), limits: { web: {} } })).toBeUndefined();
		expect(limitsForEdge({ web: {} })).toBeUndefined();
	});

	it("fits the body limit to what the route sees: 4x the p99, a power of two, 1 MiB to 64 MiB", () => {
		expect(bodyLimitFromP99(undefined)).toBe(1 << 20);
		expect(bodyLimitFromP99(0)).toBe(1 << 20);
		expect(bodyLimitFromP99(2000)).toBe(1 << 20);
		expect(bodyLimitFromP99(3 << 20)).toBe(16 << 20);
		expect(bodyLimitFromP99(1 << 30)).toBe(64 << 20);
	});

	it("the settings form drops a route entry with nothing set", () => {
		expect(withRouteLimits({ web: { jsonDepth: { value: 9, mode: "monitor" } } }, "web", {})).toBeUndefined();
		expect(withRouteLimits(undefined, "*", { jsonDepth: { value: 9, mode: "monitor" } })).toEqual({ "*": { jsonDepth: { value: 9, mode: "monitor" } } });
	});
});
