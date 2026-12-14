jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
import { edgeWafPolicy } from "@/lib/platform/edge/waf-policy";
import { emptyEdgeWaf, geoRulesFromText, geoRulesToText, parseEdgeWaf } from "@/lib/platform/edge/waf-settings";
import { EDGE_RULES_OF, edgeCategoryOf } from "@/lib/security/runtime-events/shared";

// SHIELD: country and network owner rules in the console (cli/internal/edge/geo.go, platform_protect.go PlatformGeo).

describe("Edge country and network rules", () => {
	it("reads and writes rules as lines", () => {
		const r = geoRulesFromText("block kp IR\n\n web,api: challenge except US CA \nallow AS64500 as15169\n");
		expect(r).toEqual({
			rules: [
				{ action: "block", countries: ["KP", "IR"], asns: [], except: false, routes: [] },
				{ action: "challenge", countries: ["US", "CA"], asns: [], except: true, routes: ["web", "api"] },
				{ action: "allow", countries: [], asns: [64500, 15169], except: false, routes: [] },
			],
		});
		expect(geoRulesToText("rules" in r ? r.rules : null)).toBe("block KP IR\nweb,api: challenge except US CA\nallow AS64500 AS15169");
		expect(geoRulesFromText("  \n")).toEqual({ rules: null });
	});

	it.each(["ban KP", "block", "block USA", "block AS0", ": block KP", "Web: block KP", "*: block KP", "block except"])("refuses %j", (line) => {
		expect(geoRulesFromText(line)).toEqual({ invalid: line });
	});

	it("sends geo only when something is set, in Edge's shape", () => {
		expect(edgeWafPolicy(emptyEdgeWaf())).toBeUndefined();
		const s = parseEdgeWaf({
			geo: { source: "dbip", rules: [{ action: "block", countries: ["kp"] }, { action: "challenge", countries: ["US"], except: true, routes: ["web"] }] },
		})!;
		expect((edgeWafPolicy(s) as { geo: unknown }).geo).toEqual({
			source: "dbip",
			rules: [
				{ action: "block", countries: ["KP"] },
				{ action: "challenge", countries: ["US"], except: true, routes: ["web"] },
			],
		});
		// An empty list clears each instance's rules; null keeps them.
		expect((edgeWafPolicy(parseEdgeWaf({ geo: { rules: [] } })!) as { geo: unknown }).geo).toEqual({ rules: [] });
		const mm = parseEdgeWaf({ geo: { source: "maxmind", maxmindAccountId: "123456" } })!;
		expect((edgeWafPolicy(mm) as { geo: unknown }).geo).toEqual({ source: "maxmind", maxmindAccountId: "123456" });
	});

	it.each([
		[{ geo: { source: "ipinfo" } }],
		[{ geo: { source: "maxmind" } }],
		[{ geo: { source: "maxmind", maxmindAccountId: "abc" } }],
		[{ geo: { rules: [{ action: "block" }] } }],
		[{ geo: { rules: [{ action: "block", asns: [1.5] }] } }],
		[{ geo: { rules: [{ action: "block", countries: ["US"], except: "yes" }] } }],
		[{ geo: { rules: [{ action: "block", countries: ["US"], routes: ["*"] }] } }],
	])("refuses %j", (body) => {
		expect(parseEdgeWaf(body)).toBeNull();
	});

	it("files geo events under their own report category", () => {
		for (const rule of EDGE_RULES_OF.geo) expect(edgeCategoryOf(rule)).toBe("geo");
	});
});
