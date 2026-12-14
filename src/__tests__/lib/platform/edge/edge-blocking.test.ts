import { edgeWafPolicy } from "@/lib/platform/edge/waf-policy";
import { EDGE_FEED_PRESETS, emptyEdgeWaf, isDecoyPath, parseEdgeWaf, parseFeed } from "@/lib/platform/edge/waf-settings";

// SHIELD: Edge blocking controls from the console: decoys, the automatic IP
// ban, threat lists and rate limits (cli/internal/edge/platform_protect.go).

describe("Edge blocking settings", () => {
	it("renders decoys, the ban, lists and rate limits in Edge's units", () => {
		const s = parseEdgeWaf({
			defaults: { rateLimit: { requestsPerSecond: 20, burst: 40 } },
			routes: { login: { rateLimit: { requestsPerSecond: 0.5 } } },
			deception: { action: "block", ttlMinutes: 30, paths: ["/wp-admin", "/.git"] },
			reputation: { threshold: 5, windowMinutes: 10, banMinutes: 60, action: "block" },
			feeds: [EDGE_FEED_PRESETS[0]],
		})!;
		const p = edgeWafPolicy(s)!;
		expect(p.routes).toEqual({ "*": { rateLimit: { requestsPerSecond: 20, burst: 40 } }, login: { rateLimit: { requestsPerSecond: 0.5, burst: 0 } } });
		expect(p.deception).toEqual({ action: "block", ttlSeconds: 1800, paths: ["/wp-admin", "/.git"] });
		expect(p.reputation).toEqual({ threshold: 5, windowSeconds: 600, ttlSeconds: 3600, action: "block" });
		expect(p.feeds).toEqual([{ name: "spamhaus-drop", url: "https://www.spamhaus.org/drop/drop.txt", action: "block", refreshSeconds: 43200 }]);
	});

	it("sends a section only when it is set, and a change makes a new version", () => {
		expect(edgeWafPolicy(emptyEdgeWaf())).toBeUndefined();
		const ban = edgeWafPolicy({ ...emptyEdgeWaf(), reputation: { threshold: 0, windowMinutes: 10, banMinutes: 60, action: "monitor" } })!;
		expect(ban.reputation).toEqual({ threshold: 0, windowSeconds: 600, ttlSeconds: 3600, action: "monitor" });
		expect(ban.deception).toBeUndefined();
		expect(ban.feeds).toBeUndefined();
		const block = edgeWafPolicy({ ...emptyEdgeWaf(), reputation: { threshold: 0, windowMinutes: 10, banMinutes: 60, action: "block" } })!;
		expect(block.version).not.toBe(ban.version);
		expect(edgeWafPolicy({ ...emptyEdgeWaf(), deception: { action: "block", ttlMinutes: null, paths: [] } })!.deception).toEqual({ action: "block", paths: [] });
	});

	it.each([
		["a decoy of / alone", { deception: { paths: ["/"] } }],
		["a decoy with a query", { deception: { paths: ["/x?y=1"] } }],
		["an unknown decoy action", { deception: { action: "ban" } }],
		["a ban without its window", { reputation: { threshold: 5, banMinutes: 60, action: "block" } }],
		["a ban over 30 days", { reputation: { threshold: 5, windowMinutes: 10, banMinutes: 50000, action: "block" } }],
		["an http list", { feeds: [{ name: "x", url: "http://example.com/l.txt", action: "block", refreshHours: 6 }] }],
		["a list with credentials", { feeds: [{ name: "x", url: "https://u:p@example.com/l.txt", action: "block", refreshHours: 6 }] }],
		["two lists with one name", { feeds: [EDGE_FEED_PRESETS[0], EDGE_FEED_PRESETS[0]] }],
		["a negative rate", { defaults: { rateLimit: { requestsPerSecond: -1 } } }],
		["a fractional burst", { defaults: { rateLimit: { requestsPerSecond: 1, burst: 1.5 } } }],
	])("refuses %s", (_label, body) => {
		expect(parseEdgeWaf(body)).toBeNull();
	});

	it("keeps the ban off the policy until it is managed here", () => {
		expect(parseEdgeWaf({ reputation: null })!.reputation).toBeNull();
		expect(parseFeed({ name: "ok", url: "https://lists.example.com/bad.txt", action: "monitor", refreshHours: 1 })).not.toBeNull();
		expect(isDecoyPath("/wp-login.php")).toBe(true);
		expect(isDecoyPath("wp-login.php")).toBe(false);
	});

	it("offers presets that pass its own checks", () => {
		for (const p of EDGE_FEED_PRESETS) expect(parseFeed(p)).toEqual(p);
	});
});
