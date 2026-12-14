jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
import { edgeWafPolicy } from "@/lib/platform/edge/waf-policy";
import { challengePathsFromText, challengePathsToText, emptyEdgeWaf, parseEdgeWaf } from "@/lib/platform/edge/waf-settings";
import { applyEdgeDeceptionBlock, storedQueueChange, undoEdgeDeception } from "@/lib/security/rasp/queue";
import { EDGE_RULES_OF, edgeCategoryOf } from "@/lib/security/runtime-events/shared";

// SHIELD: crawler verification and the browser check in the console
// (cli/internal/edge/bots.go, challenge.go, platform_protect.go PlatformBots).

describe("Edge bots and browser check settings", () => {
	it("sends bots only when something is set, in Edge's shape", () => {
		expect(edgeWafPolicy(emptyEdgeWaf())).toBeUndefined();
		const s = parseEdgeWaf({ bots: { verify: true, fakeAction: "challenge", challengePaths: { "*": ["/login"], web: ["/signup"], api: [] } } })!;
		const p = edgeWafPolicy(s) as { bots: unknown; routes: Record<string, unknown> };
		expect(p.bots).toEqual({ verify: true, fakeAction: "challenge", challengePaths: { "*": ["/login"], web: ["/signup"] } });
		// Challenge paths never become route entries (a route entry replaces the WAF defaults whole).
		expect(p.routes).toEqual({});
		expect((edgeWafPolicy(parseEdgeWaf({ bots: { verify: false } })!) as { bots: unknown }).bots).toEqual({ verify: false });
	});

	it("accepts the browser check as an action for decoys, the ban and threat lists", () => {
		const s = parseEdgeWaf({
			deception: { action: "challenge", paths: [] },
			reputation: { threshold: 5, windowMinutes: 10, banMinutes: 60, action: "challenge" },
			feeds: [{ name: "tor-exits", url: "https://check.torproject.org/torbulkexitlist", action: "challenge", refreshHours: 6 }],
		})!;
		const p = edgeWafPolicy(s) as { deception: { action: string }; reputation: { action: string }; feeds: { action: string }[] };
		expect([p.deception.action, p.reputation.action, p.feeds[0].action]).toEqual(["challenge", "challenge", "challenge"]);
	});

	it.each([
		[{ bots: { verify: "yes" } }],
		[{ bots: { fakeAction: "ban" } }],
		[{ bots: { challengePaths: { "*": ["login"] } } }],
		[{ bots: { challengePaths: { "*": ['/a" b'] } } }],
		[{ bots: { challengePaths: { "*": ["/.well-known/shield360-challenge"] } } }],
		[{ bots: { challengePaths: { "Not A Route": ["/x"] } } }],
		[{ deception: { action: "ban", paths: [] } }],
	])("refuses %j", (body) => {
		expect(parseEdgeWaf(body)).toBeNull();
	});

	it("reads and writes challenge paths as lines", () => {
		const r = challengePathsFromText("/login\n web  /signup \n\n/login\n");
		expect(r).toEqual({ paths: { "*": ["/login"], web: ["/signup"] } });
		expect(challengePathsToText({ "*": ["/login"], web: ["/signup"] })).toBe("/login\nweb /signup");
		expect(challengePathsFromText("web /a /b")).toEqual({ invalid: "web /a /b" });
		expect(challengePathsFromText("login")).toEqual({ invalid: "login" });
	});

	it("undoing a decoy block puts a browser check action back", () => {
		const applied = applyEdgeDeceptionBlock("challenge");
		expect(applied.action).toBe("block");
		const undone = undoEdgeDeception("block", applied.change as { kind: "edge_deception"; before: "challenge" });
		expect(undone).toEqual({ action: "challenge", conflict: false, handOver: [] });
		// Stored decisions keep it too.
		expect(storedQueueChange({ kind: "edge_deception", before: "challenge" })).toEqual({ kind: "edge_deception", before: "challenge" });
	});

	it("files bot and browser check events under their own report category", () => {
		for (const rule of EDGE_RULES_OF.bots) expect(edgeCategoryOf(rule)).toBe("bots");
	});
});
