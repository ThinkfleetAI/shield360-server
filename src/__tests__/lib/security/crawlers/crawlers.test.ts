/**
 * @jest-environment node
 *
 * SHIELD: crawler handling — verified and spoofed labels, the map coloring
 * and badge, the Crawlers facet, settings validated as Edge validates them,
 * published ranges, the edgeCrawlers section, the range refresh, "Who's
 * crawling you" queries, and leaked crumbs.
 */

const mockRows: Record<string, any>[] = [];
const mockPrisma: any = {
	crawlerRangeSet: {
		create: jest.fn(async ({ data }: any) => {
			if (mockRows.some((r) => r.set === data.set)) throw new Error("unique");
			mockRows.push({ prefixes: [], fetchedAt: null, lastError: null, ...data });
			return data;
		}),
		updateMany: jest.fn(async ({ where, data }: any) => {
			const hit = mockRows.filter((r) => r.set === where.set && r.lastTriedAt < where.lastTriedAt.lt);
			hit.forEach((r) => Object.assign(r, data));
			return { count: hit.length };
		}),
		update: jest.fn(async ({ where, data }: any) => Object.assign(mockRows.find((r) => r.set === where.set) ?? {}, data)),
		findMany: jest.fn(async () => mockRows.map((r) => ({ ...r }))),
	},
};
jest.mock("@/lib/prisma", () => ({ __esModule: true, get default() { return mockPrisma; } }));

import { CRAWLER_RANGE_SOURCES, crawlerOf, crawlerState, suspiciousClient } from "@/lib/security/crawlers/catalog";
import { crawlerLabel } from "@/components/(playground)/security/crawlers/labels";
import { composeLiveMap, crawlerFilterMatches, parseMapFilters, ZERO_COUNTS, type EdgeAggRow, type LiveAccess, type LiveMapRaw } from "@/lib/security/live/shared";
import { defaultCrawlerSettings, edgeCrawlersPolicy, parseCrawlerSettings, parsePublishedRanges, publicPrefix } from "@/lib/platform/edge/crawlers";
import { refreshCrawlerRanges, RANGE_REFRESH_MS } from "@/lib/platform/edge/crawler-ranges";
import { crawlerRequestsQuery, crawlerTrafficQuery, parseCrawlerDrill, parseCrawlerRequests, parseCrawlerTraffic } from "@/lib/platform/edge/crawler-traffic";
import { crumbLeaks, honeypotView, type HoneypotHit } from "@/lib/platform/edge/honeypots";
import { attentionOf } from "@/lib/platform/ai-defense/attention";
import { categoryTotals } from "@/components/(playground)/security/crawlers/crawling-you";
import { composeReplay, type ReplayRaw } from "@/lib/security/live/replay";

describe("verified and spoofed labels", () => {
	it("labels a verified crawler clean, a verified AI crawler as AI, and a claim that failed as spoofed", () => {
		expect(crawlerLabel({ name: "googlebot", state: "verified" })).toBe("Verified crawler: Googlebot");
		expect(crawlerLabel({ name: "gptbot", state: "verified" })).toBe("Verified AI crawler: GPTBot");
		expect(crawlerLabel({ name: "claude-user", state: "verified" })).toBe("Verified AI crawler: Claude-User");
		expect(crawlerLabel({ name: "googlebot", state: "spoofed" })).toBe("Spoofed: claims Googlebot");
		expect(crawlerLabel({ name: "bytespider", state: "claimed" })).toContain("publishes no way to verify");
		expect(crawlerLabel({ name: "bingbot", state: "claimed" })).toContain("not yet verified");
		expect(crawlerLabel({ name: "signed:agent.example.com", state: "verified" })).toBe("Verified crawler: agent.example.com");
	});
	it("reads Edge's result and client kind as a state", () => {
		expect(crawlerState("verified")).toBe("verified");
		expect(crawlerState("fake")).toBe("spoofed");
		expect(crawlerState("unknown")).toBe("claimed");
		expect(crawlerState("", "crawler")).toBe("verified");
		expect(crawlerState("", "fake_crawler")).toBe("spoofed");
		expect(crawlerOf("nope")).toBeNull();
		expect(crawlerOf("googlebot")?.logo).toBe("google");
		expect(crawlerOf("gptbot")?.logo).toBeUndefined(); // no open-licensed icon: a glyph
	});
	it("is suspicious for spoofed crawlers and unverified bots, never for verified ones", () => {
		expect(suspiciousClient("crawler")).toBe(false);
		expect(suspiciousClient("bot", "verified")).toBe(false); // an Edge before crawler handling
		expect(suspiciousClient("bot", "fake")).toBe(true);
		expect(suspiciousClient("fake_crawler")).toBe(true);
		expect(suspiciousClient("bot")).toBe(true);
		expect(suspiciousClient("browser")).toBe(false);
	});
});

describe("live map coloring and badges", () => {
	const ALL: LiveAccess = { agents: true, contain: true, act: true, cases: true, clientIps: true };
	const row = (over: Partial<EdgeAggRow>): EdgeAggRow => ({ network: "66.249.66.0/24", country: "US", kind: "crawler", instance: "edge-1", app: "shop", route: "web", counts: { ...ZERO_COUNTS, requests: 50 }, ...over });
	const raw = (edge: EdgeAggRow[]): LiveMapRaw => ({ at: "2026-11-21T12:00:00.000Z", windowMs: 300_000, edge, rasp: [], agents: [], active: [], killed: [], setup: { edge: true, rasp: true, gateway: true } });
	const filters = { group: "network" as const, app: null, actor: null, threatsOnly: false };
	const client = (view: ReturnType<typeof composeLiveMap>, network: string) => view.nodes.find((n) => n.id === `client:${network}`)!;

	it("paints verified Googlebot clean and a spoofed Googlebot suspicious, with their badges", () => {
		const view = composeLiveMap({
			raw: raw([
				row({ crawler: "googlebot", crawlerResult: "verified" }),
				row({ network: "192.0.2.0/24", kind: "fake_crawler", crawler: "googlebot", crawlerResult: "fake" }),
				// An Edge before crawler handling: kind "bot", result verified.
				row({ network: "40.77.167.0/24", kind: "bot", crawler: "bingbot", crawlerResult: "verified" }),
			]),
			filters,
			access: ALL,
			cachedSeconds: 1,
		});
		expect(client(view, "66.249.66.0/24")).toMatchObject({ threat: "clean", crawler: { name: "googlebot", state: "verified" } });
		expect(client(view, "192.0.2.0/24")).toMatchObject({ threat: "suspicious", crawler: { name: "googlebot", state: "spoofed" } });
		expect(client(view, "40.77.167.0/24")).toMatchObject({ threat: "clean", crawler: { state: "verified" } });
		// The verified crawler's path past Edge stays clean; the spoofed one's is suspicious.
		expect(view.edges.find((e) => e.from === "client:66.249.66.0/24")?.threat).toBe("clean");
		expect(view.edges.find((e) => e.from === "client:192.0.2.0/24")?.threat).toBe("suspicious");
	});

	it("filters by the Crawlers facet: verified, spoofed, any or one crawler", () => {
		const rows = [row({ crawler: "googlebot", crawlerResult: "verified" }), row({ network: "192.0.2.0/24", kind: "fake_crawler", crawler: "gptbot", crawlerResult: "fake" }), row({ network: "203.0.113.0/24", kind: "browser" })];
		const ids = (crawler: string) => composeLiveMap({ raw: raw(rows), filters: { ...filters, crawler }, access: ALL, cachedSeconds: 1 }).nodes.filter((n) => n.kind === "client").map((n) => n.key);
		expect(ids("verified")).toEqual(["66.249.66.0/24"]);
		expect(ids("spoofed")).toEqual(["192.0.2.0/24"]);
		expect(ids("any").sort()).toEqual(["192.0.2.0/24", "66.249.66.0/24"]);
		expect(ids("gptbot")).toEqual(["192.0.2.0/24"]);
		expect(crawlerFilterMatches(null, { kind: "browser" })).toBe(true);
		expect(parseMapFilters(new URLSearchParams("crawler=spoofed"))).toMatchObject({ ok: true, filters: { crawler: "spoofed" } });
		expect(parseMapFilters(new URLSearchParams("crawler=DROP%20TABLE"))).toEqual({ ok: false, field: "crawler" });
	});
});

describe("replay", () => {
	it("shows the same verified and spoofed badges", () => {
		const from = Date.parse("2026-11-21T11:00:00Z");
		const r: ReplayRaw = {
			at: "2026-11-21T11:15:00.000Z", from, to: from + 15 * 60_000, bucketMs: 60_000, tier: "raw",
			edge: [
				{ network: "66.249.66.0/24", country: "US", kind: "crawler", instance: "edge-1", app: "shop", route: "web", crawler: "googlebot", crawlerResult: "verified", counts: { ...ZERO_COUNTS, requests: 5 }, b: 0 },
				{ network: "192.0.2.0/24", country: "US", kind: "fake_crawler", instance: "edge-1", app: "shop", route: "web", crawler: "gptbot", crawlerResult: "fake", counts: { ...ZERO_COUNTS, requests: 3 }, b: 1 },
			],
			rasp: [], agents: [], events: [], setup: { edge: true, rasp: true, gateway: true }, truncated: { edge: false, rasp: false, agents: false },
		};
		const v = composeReplay({ raw: r, filters: { group: "network", app: null, actor: null, threatsOnly: false }, access: { agents: true, contain: true, act: true, cases: true, clientIps: true }, cachedSeconds: 1 });
		expect(v.nodes.find((n) => n.key === "66.249.66.0/24")).toMatchObject({ threat: "clean", crawler: { name: "googlebot", state: "verified" } });
		expect(v.nodes.find((n) => n.key === "192.0.2.0/24")).toMatchObject({ threat: "suspicious", crawler: { name: "gptbot", state: "spoofed" } });
	});
});

describe("crawler settings", () => {
	it("has the owner's defaults", () => {
		const d = defaultCrawlerSettings();
		expect(d.enabled).toBe(true);
		expect(d.categories.search_crawler).toEqual({ public: "allow", app: "block", perMinute: 6000 });
		expect(d.categories.ai_search_assistant).toEqual({ public: "allow", app: "block", perMinute: 3000 });
		expect(d.categories.ai_training_crawler).toEqual({ public: "allow", app: "block", perMinute: 600 });
		expect(d.categories.unverified_bot).toEqual({ public: "monitor", app: "challenge", perMinute: 0 });
		expect(d.categories.fake_crawler).toEqual({ public: "block", app: "block", perMinute: 0 });
		expect(d.appPaths).toEqual(expect.arrayContaining(["/api", "/webhooks", "/login", "/auth"]));
	});
	it("parses strictly, as Edge does", () => {
		const ok = parseCrawlerSettings({ enabled: true, categories: { ai_training_crawler: { public: "block" } }, routes: { web: "app", "*": "public" }, appPaths: ["/x", "/x"], robots: true });
		expect(ok).toMatchObject({ ok: true, settings: { categories: { ai_training_crawler: { public: "block", app: "block", perMinute: 600 } }, appPaths: ["/x"], robots: true } });
		for (const [body, problem] of [
			[[], "shape"],
			[{ enabled: true, extra: 1 }, "shape"],
			[{ enabled: true, categories: { robots: {} } }, "category"],
			[{ enabled: true, categories: { search_crawler: { public: "maybe" } } }, "action"],
			[{ enabled: true, categories: { fake_crawler: { app: "allow" } } }, "fake_allowed"],
			[{ enabled: true, categories: { unverified_bot: { perMinute: 5 } } }, "limit"],
			[{ enabled: true, categories: { search_crawler: { perMinute: 1e9 } } }, "limit"],
			[{ enabled: true, routes: { "Bad Name": "app" } }, "route"],
			[{ enabled: true, appPaths: ["/"] }, "path"],
			[{ enabled: true, appPaths: ["no-slash"] }, "path"],
		] as const) {
			expect([body, parseCrawlerSettings(body)]).toEqual([body, expect.objectContaining({ ok: false, problem })]);
		}
	});
});

describe("published ranges and the edgeCrawlers section", () => {
	it("keeps public prefixes only", () => {
		expect(publicPrefix("66.249.64.0/19")).toBe("66.249.64.0/19");
		expect(publicPrefix("2001:4860:4801:10::/64")).toBe("2001:4860:4801:10::/64");
		for (const bad of ["10.0.0.0/8", "192.168.1.0/24", "127.0.0.1/32", "169.254.0.0/16", "1.0.0.0/4", "fd00::/8", "nope", "1.2.3.4", "1.2.3.4/33", "1.2.3.4/24/1"]) expect([bad, publicPrefix(bad)]).toEqual([bad, null]);
		expect(parsePublishedRanges({ creationTime: "2026-11-20T00:00:00Z", prefixes: [{ ipv4Prefix: "20.171.206.0/24" }, { ipv6Prefix: "2600:1f28:365:8000::/56" }, { ipv4Prefix: "10.0.0.0/8" }] })).toEqual({
			prefixes: ["20.171.206.0/24", "2600:1f28:365:8000::/56"],
			createdAt: "2026-11-20T00:00:00Z",
		});
		expect(parsePublishedRanges({ prefixes: [{ ipv4Prefix: "10.0.0.0/8" }] })).toBeNull();
		expect(parsePublishedRanges("<html>")).toBeNull();
	});
	it("builds schema 1 with a version that follows the content", () => {
		const a = edgeCrawlersPolicy(defaultCrawlerSettings(), [{ set: "anthropic", prefixes: ["216.73.216.0/22"], fetchedAt: new Date("2026-11-21T00:00:00Z") }, { set: "bing", prefixes: [], fetchedAt: null }]);
		expect(a).toMatchObject({ schema: 1, enabled: true, ranges: [{ set: "anthropic", prefixes: ["216.73.216.0/22"], fetchedAt: "2026-11-21T00:00:00.000Z" }] });
		expect(Object.keys(a).sort()).toEqual(["appPaths", "categories", "enabled", "ranges", "schema", "version"]);
		const b = edgeCrawlersPolicy(defaultCrawlerSettings(), [{ set: "anthropic", prefixes: ["216.73.212.0/22"], fetchedAt: null }]);
		expect(b.version).not.toBe(a.version);
	});
	it("refreshes each source once per window, keeps the last good copy, and never fetches twice at once", async () => {
		mockRows.length = 0;
		const now = new Date("2026-11-21T00:00:00Z");
		const fetched: string[] = [];
		const fetcher = async (url: string) => {
			fetched.push(url);
			if (url.includes("gptbot")) return { prefixes: [{ ipv4Prefix: "20.171.206.0/24" }] };
			if (url.includes("bing")) throw new Error("timeout");
			return "<html>";
		};
		await refreshCrawlerRanges(now, fetcher);
		expect(fetched).toHaveLength(CRAWLER_RANGE_SOURCES.length);
		expect(mockRows.find((r) => r.set === "openai-gptbot")).toMatchObject({ prefixes: ["20.171.206.0/24"], lastError: null });
		expect(mockRows.find((r) => r.set === "bing")).toMatchObject({ lastError: "fetch_failed" });
		expect(mockRows.find((r) => r.set === "anthropic")).toMatchObject({ lastError: "unreadable" });
		// Within the window: nothing is fetched again.
		fetched.length = 0;
		await refreshCrawlerRanges(new Date(now.getTime() + 60_000), fetcher);
		expect(fetched).toHaveLength(0);
		// After it: fetched again; a failure keeps the last good ranges.
		await refreshCrawlerRanges(new Date(now.getTime() + RANGE_REFRESH_MS + 1), async () => {
			throw new Error("down");
		});
		expect(mockRows.find((r) => r.set === "openai-gptbot")).toMatchObject({ prefixes: ["20.171.206.0/24"], lastError: "fetch_failed" });
	});
});

describe("Who's crawling you", () => {
	it("builds bounded, parameterized queries", () => {
		const end = new Date("2026-11-21T12:00:00Z");
		const t = crawlerTrafficQuery("otel_traces", end, "24h");
		expect(t.sql).toContain("GROUP BY name, result, kind, category");
		expect(t.sql).toContain("LIMIT 100");
		expect(t.params).toMatchObject({ service: "shield360-edge", end: Math.ceil(end.getTime() / 1000) });
		const r = crawlerRequestsQuery("otel_traces", end, "1h", { name: "googlebot", state: "spoofed", category: null, blockedOnly: true });
		expect(r.sql).toContain("{name:String}");
		expect(r.sql).toContain("= 'fake'");
		expect(r.params.name).toBe("googlebot");
		expect(r.sql).not.toContain("googlebot'");
	});
	it("parses the drill-down strictly", () => {
		expect(parseCrawlerDrill(new URLSearchParams("name=gptbot&state=verified&blocked=1&window=7d"))).toEqual({ ok: true, window: "7d", drill: { name: "gptbot", state: "verified", category: null, blockedOnly: true } });
		expect(parseCrawlerDrill(new URLSearchParams("name=x'y"))).toEqual({ ok: false, field: "name" });
		expect(parseCrawlerDrill(new URLSearchParams("window=1y"))).toEqual({ ok: false, field: "window" });
		expect(parseCrawlerDrill(new URLSearchParams("category=robots"))).toEqual({ ok: false, field: "category" });
		// SHIELD: crawler drill-down — one first path segment, as Edge records it.
		expect(parseCrawlerDrill(new URLSearchParams("name=gptbot&path=/robots.txt"))).toMatchObject({ ok: true, drill: { name: "gptbot", path: "/robots.txt" } });
		for (const bad of ["robots.txt", "/a/b", "/x'y", "/" + "a".repeat(200)]) expect(parseCrawlerDrill(new URLSearchParams({ path: bad }))).toEqual({ ok: false, field: "path" });
		const q = crawlerRequestsQuery("otel_traces", new Date("2026-11-21T12:00:00Z"), "1h", { name: "", state: "any", category: null, blockedOnly: false, path: "/_app" });
		expect(q.sql).toContain("{path:String}");
		expect(q.params.path).toBe("/_app");
	});
	it("shapes rows and totals by category", () => {
		const rows = parseCrawlerTraffic([
			{ name: "googlebot", result: "verified", kind: "crawler", category: "search_crawler", requests: "10", bytes: "2048", blocked: "1", paths: ["/", "/blog", "<x>"], networks: 2, verified_by: "ip-ranges" },
			{ name: "googlebot", result: "fake", kind: "fake_crawler", category: "fake_crawler", requests: 4, bytes: 0, blocked: 4, paths: [], networks: 1 },
		]);
		expect(rows[0]).toMatchObject({ state: "verified", requests: 10, bytes: 2048, paths: ["/", "/blog"], verifiedBy: "ip-ranges" });
		expect(rows[1].state).toBe("spoofed");
		expect(categoryTotals(rows)).toMatchObject({ search_crawler: { requests: 10, blocked: 1 }, fake_crawler: { requests: 4, blocked: 4 } });
		const req = parseCrawlerRequests([{ time: "2026-11-21 11:00:00", trace_id: "abc123", span_id: "def", method: "GET", path: "/api", status: 403, blocked: 1, findings: ["crawler.app_route"], name: "gptbot", result: "verified", kind: "crawler", category: "ai_training_crawler", network: "20.171.206.0/24" }]);
		expect(req[0]).toMatchObject({ blocked: true, findings: ["crawler.app_route"], state: "verified", traceId: "abc123" });
	});
});

describe("leaked crumbs", () => {
	const hit = (over: Partial<HoneypotHit>): HoneypotHit => ({ time: "2026-11-21 10:00:00", client: "198.51.100.0/24", surface: "web", kind: "path", level: 2, decoy: "d", state: "fresh", owner: "5330e5f83644", foreign: false, decision: "blocked", ...over });
	it("names the client a crumb was served to and the client that used it", () => {
		const hits = [hit({}), hit({ time: "2026-11-21 10:05:00", client: "203.0.113.0/24", foreign: true, level: 3 })];
		expect(crumbLeaks(hits)).toEqual([{ owner: "5330e5f83644", from: "198.51.100.0/24", usedBy: "203.0.113.0/24", time: "2026-11-21 10:05:00", blocked: true }]);
		// Edge named the leaker itself (it served the crumb).
		expect(crumbLeaks([hit({ client: "203.0.113.0/24", foreign: true, leaker: "192.0.2.0/24" })])[0].from).toBe("192.0.2.0/24");
		expect(honeypotView(hits).leaks).toHaveLength(1);
	});
	it("raises an AI Defense issue", () => {
		const attackers = { traps: { edgeDecoy: 0, raspDecoy: 0, defend: null, honeypots: { hits: 2, actors: 1, linkedActors: 1, blocked: 1, tripwires: 0, leaks: [{ from: "198.51.100.0/24", usedBy: "203.0.113.0/24" }] } }, decisions: { fakeCrawlers: 0 } } as any;
		const items = attentionOf({ now: Date.now(), attackers, roster: null, queue: null, incidents: null, status: { edge: null, rasp: null, gateway: null } as any, edge: null, rasp: null, inboundInvalid: null, killed: null });
		const leak = items.find((i) => i.id === "crumb_leaked");
		expect(leak?.text).toBe("Crumb leaked from 198.51.100.0/24, used by 203.0.113.0/24. Both are blocked.");
		expect(leak?.severity).toBe("high");
	});
});
