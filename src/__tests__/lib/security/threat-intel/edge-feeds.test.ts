// SHIELD: threat intel in Rules — the Rules page's read-only rows for feeds set
// to block at Edge: each feed with the deny-list entries that are its, counted
// exactly as Edge's deny list picks them (edgeDenyEntries is not changed).
const feedFindMany = jest.fn();
const indicatorFindMany = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		threatIntelFeed: { findMany: (...a: unknown[]) => feedFindMany(...a) },
		threatIntelIndicator: { findMany: (...a: unknown[]) => indicatorFindMany(...a) },
	},
}));

import { edgeDenyEntries, edgeFeedSummaries } from "@/lib/security/threat-intel/store";
import { readThroughRows } from "@/lib/security/rules/view";
import { THREAT_INTEL_LIMITS } from "@/lib/security/threat-intel/shared";

const FEEDS = [
	{ id: "f2", name: "Spamhaus DROP (IPv4)" },
	{ id: "f1", name: "abuse.ch Feodo Tracker" },
	{ id: "f3", name: "Quiet feed" },
];

beforeEach(() => {
	feedFindMany.mockReset();
	indicatorFindMany.mockReset();
	feedFindMany.mockImplementation(async (args: { select: Record<string, boolean> }) => FEEDS.map((f) => (args.select.name ? f : { id: f.id })));
	indicatorFindMany.mockImplementation(async (args: { select: Record<string, boolean> }) =>
		[
			{ value: "203.0.113.7", feedId: "f1" },
			{ value: "198.51.100.0/24", feedId: "f2" },
			// The same address from a second feed counts once, for the first.
			{ value: "203.0.113.7", feedId: "f2" },
			// Never sent to Edge: private and loopback ranges.
			{ value: "10.0.0.0/8", feedId: "f2" },
			{ value: "127.0.0.1", feedId: "f1" },
			{ value: "192.0.2.44", feedId: "f2" },
		].map((r) => (args.select.feedId ? r : { value: r.value }))
	);
});

describe("edgeFeedSummaries", () => {
	it("counts each feed's entries as the deny list takes them, sorted by name", async () => {
		const summaries = await edgeFeedSummaries("cfg-1");
		expect(summaries).toEqual([
			{ id: "f1", name: "abuse.ch Feodo Tracker", entries: 1 },
			{ id: "f3", name: "Quiet feed", entries: 0 },
			{ id: "f2", name: "Spamhaus DROP (IPv4)", entries: 2 },
		]);
		const total = summaries.reduce((n, s) => n + s.entries, 0);
		expect(total).toBe((await edgeDenyEntries("cfg-1")).length);
	});

	it("reads only the environment's feeds that are on and set to block at Edge, with the deny list's filters", async () => {
		await edgeFeedSummaries("cfg-1");
		expect(feedFindMany.mock.calls[0][0].where).toEqual({ databaseConfigId: "cfg-1", enabled: true, enforceAtEdge: true });
		const where = indicatorFindMany.mock.calls[0][0].where;
		expect(where).toMatchObject({ databaseConfigId: "cfg-1", type: { in: ["ip", "cidr"] }, confidence: { gte: THREAT_INTEL_LIMITS.edgeMinConfidence } });
		expect(indicatorFindMany.mock.calls[0][0].take).toBe(THREAT_INTEL_LIMITS.edgeEntries * 2);
	});

	it("reads nothing more when no feed blocks at Edge", async () => {
		feedFindMany.mockResolvedValue([]);
		expect(await edgeFeedSummaries("cfg-1")).toEqual([]);
		expect(indicatorFindMany).not.toHaveBeenCalled();
	});
});

describe("readThroughRows", () => {
	it("puts each feed first as a read-only Edge block row", () => {
		const rows = readThroughRows({ waf: null, raspRules: null, responseBlocks: [{ id: "a1", ruleId: "rr1", ruleName: "Login flood", target: "198.51.100.9", outcome: "blocked", expiresAt: null }], threatFeeds: [{ id: "f1", name: "Feed", entries: 12 }] });
		expect(rows[0]).toEqual({ key: "threat_feed:f1", source: "threat_intel", kind: "threat_feed", layer: "edge", name: "Feed", match: "", action: "block", enabled: true, feedId: "f1", entries: 12 });
		expect(rows[1].kind).toBe("response_block");
	});

	it("adds nothing when the feeds were not read", () => {
		expect(readThroughRows({ waf: null, raspRules: null, responseBlocks: null, threatFeeds: null })).toEqual([]);
	});
});
