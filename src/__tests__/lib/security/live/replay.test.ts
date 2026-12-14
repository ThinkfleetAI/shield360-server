/**
 * @jest-environment node
 *
 * SHIELD: live map replay — the pure parts: bucket sizes and coarsening, the
 * shareable link, frames from the bucketed series, a layout that does not move
 * across frames, the scrub bar and markers jumping to their moment, a frame's
 * exact range (what its detail panel reads) and what a role may see (agents,
 * full client addresses) applied exactly as on the live map.
 */
import {
	chooseBucket,
	clampFrame,
	composeReplay,
	defaultBucketMs,
	frameAt,
	frameAtFraction,
	frameEventsHref,
	frameRange,
	frameView,
	nextFrame,
	nodeScale,
	parseDetailRange,
	parseReplayLink,
	parseReplayRequest,
	parseReplayWindow,
	presetWindow,
	replayParam,
	REPLAY_MAX_FRAMES,
	replayTierOf,
	seriesOf,
	withReplayLink,
	type ReplayRaw,
} from "@/lib/security/live/replay";
import { layoutLive, NO_LIVE_ACCESS, ZERO_COUNTS, type LiveAccess, type LiveMapFilters } from "@/lib/security/live/shared";

const NOW = Date.parse("2026-11-21T12:00:00.000Z");
const FROM = NOW - 15 * 60_000;
const FILTERS: LiveMapFilters = { group: "network", app: null, actor: null, threatsOnly: false };
const ALL: LiveAccess = { agents: true, contain: true, act: true, cases: true, clientIps: true };

const edge = (b: number, network: string, c: Partial<typeof ZERO_COUNTS>, extra: Partial<{ instance: string; app: string; route: string; kind: string }> = {}) => ({
	b,
	network,
	country: "US",
	kind: extra.kind ?? "human",
	instance: extra.instance ?? "edge-1",
	app: extra.app ?? "shop",
	route: extra.route ?? "/login",
	counts: { ...ZERO_COUNTS, ...c },
});

function raw(over: Partial<ReplayRaw> = {}): ReplayRaw {
	return {
		at: new Date(NOW).toISOString(),
		from: FROM,
		to: NOW,
		bucketMs: 10_000,
		tier: "raw",
		edge: [edge(0, "198.51.100.0/24", { requests: 5 }), edge(3, "198.51.100.0/24", { requests: 2, blocked: 2, flagged: 2 }), edge(3, "203.0.113.0/24", { requests: 9, attacks: 1, flagged: 1 }), edge(7, "203.0.113.0/24", { requests: 1, traps: 1, flagged: 1 })],
		rasp: [{ b: 3, app: "shop", route: "/login", attack: "sql_injection", dest: "", blocked: 1, monitored: 0 }],
		agents: [{ b: 5, agentId: "ag_1", agentName: "billing-bot", tool: "refund", calls: 3, denied: 1, failed: 0, waiting: 0 }],
		events: [
			{ id: "r1", at: new Date(FROM + 35_000).toISOString(), kind: "response", subject: "203.0.113.7", targetKind: "client_ip", detail: "blocked · scanners" },
			{ id: "ag_1", at: new Date(FROM + 55_000).toISOString(), kind: "containment", subject: "billing-bot", agentId: "ag_1", detail: "" },
			{ id: "v9", at: new Date(FROM + 75_000).toISOString(), kind: "rule_change", subject: "v9", detail: "updated · direct" },
		],
		setup: { edge: true, rasp: true, gateway: true },
		appRoutes: {},
		truncated: { edge: false, rasp: false, agents: false },
		...over,
	};
}

describe("bucket sizes", () => {
	it("scales the bucket with the window", () => {
		expect(defaultBucketMs(15 * 60_000)).toBe(10_000);
		expect(defaultBucketMs(3_600_000)).toBe(60_000);
		expect(defaultBucketMs(6 * 3_600_000)).toBe(300_000);
		expect(defaultBucketMs(86_400_000)).toBe(300_000);
		expect(defaultBucketMs(7 * 86_400_000)).toBe(3_600_000);
		for (const w of [15 * 60_000, 3_600_000, 6 * 3_600_000, 86_400_000, 7 * 86_400_000]) expect(chooseBucket(w).frames).toBeLessThanOrEqual(REPLAY_MAX_FRAMES);
	});

	it("coarsens a bucket too fine for the window, and says how many frames it would have been", () => {
		const b = chooseBucket(7 * 86_400_000, 300_000);
		expect(b.bucketMs).toBe(3_600_000);
		expect(b.coarsened).toEqual({ requestedMs: 300_000, frames: 2016 });
		expect(chooseBucket(3_600_000, 10_000)).toEqual({ bucketMs: 10_000, frames: 360, coarsened: null });
		expect(chooseBucket(86_400_000).coarsened).toBeNull();
	});

	it("reads every request up to an hour, flagged requests beyond", () => {
		expect(replayTierOf(3_600_000)).toBe("raw");
		expect(replayTierOf(3_600_001)).toBe("flagged");
	});

	it("ends a preset on its bucket boundary, so viewers in one bucket share a read", () => {
		const a = presetWindow("15m", NOW + 1_234);
		const b = presetWindow("15m", NOW + 8_000);
		expect(a).toEqual(b);
		expect(a.to - a.from).toBe(15 * 60_000);
		expect(a.to % 10_000).toBe(0);
	});
});

describe("the shareable link and request parsing", () => {
	it("round-trips ?replay=from,to&t=frame and keeps other parameters", () => {
		const w = { from: FROM, to: NOW };
		const q = withReplayLink("tab=live&x=1", { window: w, frame: 12 });
		const params = new URLSearchParams(q);
		expect(params.get("tab")).toBe("live");
		expect(params.get("replay")).toBe(replayParam(w));
		expect(parseReplayLink(params, NOW)).toEqual({ window: w, frame: 12 });
		expect(new URLSearchParams(withReplayLink(q, null)).has("replay")).toBe(false);
	});

	it("refuses windows over 7 days, reversed, too old, in the future or malformed", () => {
		const iso = (t: number) => new Date(t).toISOString();
		expect(parseReplayWindow(`${iso(NOW - 8 * 86_400_000)},${iso(NOW)}`, NOW)).toBe("invalid");
		expect(parseReplayWindow(`${iso(NOW)},${iso(FROM)}`, NOW)).toBe("invalid");
		expect(parseReplayWindow(`${iso(NOW - 40 * 86_400_000)},${iso(NOW - 39 * 86_400_000)}`, NOW)).toBe("invalid");
		expect(parseReplayWindow(`${iso(NOW + 2 * 3_600_000)},${iso(NOW + 3 * 3_600_000)}`, NOW)).toBe("invalid");
		expect(parseReplayWindow("x' OR 1=1,--", NOW)).toBe("invalid");
		expect(parseReplayWindow(null, NOW)).toBeNull();
	});

	it("parses the API request: window, bucket (coarsened when needed) and the map's filters", () => {
		const iso = (t: number) => new Date(t).toISOString();
		const ok = parseReplayRequest(new URLSearchParams({ replay: `${iso(NOW - 7 * 86_400_000)},${iso(NOW)}`, bucket: "300", threats: "1" }), NOW);
		expect(ok).toEqual(expect.objectContaining({ ok: true, bucketMs: 3_600_000, tier: "flagged", coarsened: { requestedMs: 300_000, frames: 2016 } }));
		expect(parseReplayRequest(new URLSearchParams({ replay: `${iso(FROM)},${iso(NOW)}`, bucket: "7" }), NOW)).toEqual({ ok: false, field: "bucket" });
		expect(parseReplayRequest(new URLSearchParams({ replay: `${iso(FROM)},${iso(NOW)}`, group: "nope" }), NOW)).toEqual({ ok: false, field: "group" });
		expect(parseReplayRequest(new URLSearchParams({}), NOW)).toEqual({ ok: false, field: "replay" });
	});

	it("bounds a frame's detail range to an hour", () => {
		const iso = (t: number) => new Date(t).toISOString();
		expect(parseDetailRange(iso(FROM), iso(FROM + 10_000), NOW)).toEqual({ from: FROM, to: FROM + 10_000 });
		expect(parseDetailRange(iso(FROM), iso(FROM + 2 * 3_600_000), NOW)).toBe("invalid");
		expect(parseDetailRange(iso(FROM), null, NOW)).toBe("invalid");
		expect(parseDetailRange(null, null, NOW)).toBeNull();
	});
});

describe("frames", () => {
	it("puts each row in its bucket's frame, with that frame's counts and threat", () => {
		const v = composeReplay({ raw: raw(), filters: FILTERS, access: ALL, cachedSeconds: 30 });
		expect(v.frameCount).toBe(90);
		expect(v.frames).toHaveLength(90);
		expect(v.frames[0].activity).toBe(5);
		expect(v.frames[1].activity).toBe(0);
		expect(v.frames[3]).toEqual(expect.objectContaining({ blocked: 3, attacks: 1, findings: 1 }));
		expect(v.frames[7].traps).toBe(1);
		const f3 = frameView(v, 3);
		const client = f3.nodes.find((n) => n.id === "client:203.0.113.0/24")!;
		expect(client.threat).toBe("attack");
		expect(client.counts.requests).toBe(9);
		// The same node is clean in frame 0 (it sent nothing then: absent) and only a trap later.
		expect(frameView(v, 0).nodes.some((n) => n.id === "client:203.0.113.0/24")).toBe(false);
		expect(frameView(v, 7).nodes.find((n) => n.id === "client:203.0.113.0/24")!.threat).toBe("suspicious");
		// Rates are over the bucket.
		const link = f3.edges.find((e) => e.from === "client:203.0.113.0/24")!;
		expect(link.perSecond).toBeCloseTo(0.9);
		expect(f3.windowSeconds).toBe(10);
	});

	it("keeps every node in one place across frames: the layout is computed over the whole window", () => {
		const v = composeReplay({ raw: raw(), filters: FILTERS, access: ALL, cachedSeconds: 30 });
		const size = { width: 1080, rowHeight: 54, nodeWidth: 172, pad: 16 };
		const whole = layoutLive(v.nodes, {}, size).positions;
		for (let i = 0; i < v.frameCount; i++) {
			const f = frameView(v, i);
			for (const n of f.nodes) {
				// Every frame's node is one of the window's nodes, at the window's position.
				expect(whole.get(n.id)).toBeDefined();
				expect(layoutLive(v.nodes, {}, size).positions.get(n.id)).toEqual(whole.get(n.id));
			}
		}
		// Node ids never change between frames: frames only index into the window's lists.
		for (const f of v.frames) for (const it of f.n) expect(v.nodes[it[0]]).toBeDefined();
	});

	it("grows and shrinks a node against its busiest frame", () => {
		const v = composeReplay({ raw: raw(), filters: FILTERS, access: ALL, cachedSeconds: 30 });
		expect(nodeScale(v, frameView(v, 3)).get("client:203.0.113.0/24")).toBe(1);
		expect(nodeScale(v, frameView(v, 7)).get("client:203.0.113.0/24")!).toBeLessThan(1);
	});

	it("gives the side panel a node's series without a read", () => {
		const v = composeReplay({ raw: raw(), filters: FILTERS, access: ALL, cachedSeconds: 30 });
		const s = seriesOf(v, { type: "node", id: "client:198.51.100.0/24" });
		expect(s).toHaveLength(90);
		expect(s[0].requests).toBe(5);
		expect(s[3].blocked).toBe(2);
		expect(seriesOf(v, { type: "node", id: "agent:ag_1" })[5]).toEqual(expect.objectContaining({ calls: 3, denied: 1 }));
	});

	it("folds the read's own 'others' with the window's smallest nodes, never two nodes with one id", () => {
		const rows = Array.from({ length: 14 }, (_, i) => edge(i % 5, `10.0.${i}.0/24`, { requests: 20 - i }));
		rows.push({ ...edge(2, "__other__", { requests: 1 }), country: "__other__", kind: "__other__" });
		const v = composeReplay({ raw: raw({ edge: rows, rasp: [], agents: [] }), filters: FILTERS, access: ALL, cachedSeconds: 30 });
		const ids = v.nodes.map((n) => n.id);
		expect(new Set(ids).size).toBe(ids.length);
		const other = v.nodes.find((n) => n.id === "client:__other__")!;
		expect(other).toBeDefined();
		expect(other.members).toBeUndefined();
		expect(v.folded).toContain("client");
	});

	it("reads hourly traffic into frames at the hour's rate (windows over an hour)", () => {
		const from = Date.parse("2026-11-21T00:00:00.000Z");
		const v = composeReplay({
			raw: raw({ from, to: from + 6 * 3_600_000, bucketMs: 300_000, tier: "flagged", edge: [], rasp: [], agents: [], events: [], traffic: [{ at: from, requests: 1200, errors: 0 }] }),
			filters: FILTERS,
			access: ALL,
			cachedSeconds: 30,
		});
		expect(v.frameCount).toBe(72);
		expect(v.frames[0].traffic).toBe(100);
		expect(v.frames[12].traffic).toBe(0);
		expect(v.parts.traffic).toBe("ok");
	});
});

describe("scrub bar and markers", () => {
	it("maps a point of the scrub bar, a moment and a marker to their frame", () => {
		const v = composeReplay({ raw: raw(), filters: FILTERS, access: ALL, cachedSeconds: 30 });
		expect(frameAtFraction(v, 0)).toBe(0);
		expect(frameAtFraction(v, 1)).toBe(89);
		expect(frameAtFraction(v, 0.5)).toBe(45);
		expect(frameAt(v, FROM + 35_000)).toBe(3);
		expect(clampFrame(v, 1000)).toBe(89);
		expect(nextFrame(v, 88)).toBe(89);
		expect(nextFrame(v, 89)).toBeNull();
		const response = v.events.find((e) => e.kind === "response")!;
		expect(response.frame).toBe(3);
		expect(v.events.find((e) => e.kind === "rule_change")!.frame).toBe(7);
		const block = v.events.find((e) => e.kind === "block")!;
		expect(block).toEqual(expect.objectContaining({ frame: 3, nodeId: "client:198.51.100.0/24", count: 2 }));
		expect(v.events.find((e) => e.kind === "trap")!.frame).toBe(7);
		expect(v.events.find((e) => e.kind === "rasp")!.frame).toBe(3);
		// Events come in time order.
		const frames = v.events.map((e) => e.frame);
		expect([...frames].sort((a, b) => a - b)).toEqual(frames);
	});

	it("scopes a frame to its exact range, the last frame ending at the window's end", () => {
		const v = composeReplay({ raw: raw({ to: NOW - 5_000 }), filters: FILTERS, access: ALL, cachedSeconds: 30 });
		expect(frameRange(v, 3)).toEqual({ from: FROM + 30_000, to: FROM + 40_000 });
		const last = frameRange(v, v.frameCount - 1);
		expect(last.to).toBe(NOW - 5_000);
		expect(last.to - last.from).toBeLessThanOrEqual(10_000);
	});

	it("drills a frame's Edge node to the WAF events of that exact range", () => {
		const range = { from: FROM + 30_000, to: FROM + 40_000 };
		const href = frameEventsHref(["client:203.0.113.0/24", "edge:edge-1"], "network", range)!;
		const params = new URLSearchParams(href.split("?")[1]);
		expect(href.startsWith("/security/waf?")).toBe(true);
		expect(params.get("from")).toBe(new Date(range.from).toISOString());
		expect(params.get("to")).toBe(new Date(range.to).toISOString());
		expect(params.get("client")).toBe("203.0.113.0/24");
		expect(params.get("instance")).toBe("edge-1");
		expect(new URLSearchParams(frameEventsHref(["route:shop\u0001/login"], "network", range)!.split("?")[1]).get("route")).toBe("/login");
		expect(frameEventsHref(["sink:database"], "network", range)).toBeNull();
		expect(frameEventsHref(["client:__other__"], "network", range)).toBeNull();
	});
});

describe("what a role may see is unchanged", () => {
	it("leaves agents, their denials and containments out for a role without agent access", () => {
		const v = composeReplay({ raw: raw(), filters: FILTERS, access: { ...NO_LIVE_ACCESS }, cachedSeconds: 30 });
		expect(v.nodes.some((n) => n.kind === "agent" || n.kind === "tool" || n.kind === "gateway")).toBe(false);
		expect(v.events.some((e) => e.kind === "containment" || e.kind === "denied")).toBe(false);
		expect(v.parts.agents).toBe("denied");
		expect(v.frames[5].denied).toBe(0);
	});

	it("masks a response rule's client address for a role that may not see addresses", () => {
		const masked = composeReplay({ raw: raw(), filters: FILTERS, access: { ...ALL, clientIps: false }, cachedSeconds: 30 });
		expect(masked.events.find((e) => e.kind === "response")!.subject).toBe("203.0.113.0/24");
		expect(JSON.stringify(masked)).not.toContain("203.0.113.7");
		const full = composeReplay({ raw: raw(), filters: FILTERS, access: ALL, cachedSeconds: 30 });
		expect(full.events.find((e) => e.kind === "response")!.subject).toBe("203.0.113.7");
	});

	it("applies the map's filters to every frame", () => {
		const v = composeReplay({ raw: raw(), filters: { ...FILTERS, threatsOnly: true }, access: ALL, cachedSeconds: 30 });
		// Only links that carried threats somewhere in the window are drawn; each frame colors them by its own traffic.
		expect(v.edges.every((e) => e.threat !== "clean")).toBe(true);
		const shown = new Set(v.edges.map((e) => e.id));
		for (let i = 0; i < v.frameCount; i++) for (const e of frameView(v, i).edges) expect(shown.has(e.id)).toBe(true);
		const onlyApp = composeReplay({ raw: raw(), filters: { ...FILTERS, app: "other-app" }, access: ALL, cachedSeconds: 30 });
		expect(onlyApp.nodes.filter((n) => n.kind === "client")).toHaveLength(0);
	});
});
