/**
 * @jest-environment node
 *
 * SHIELD: our networks — which client networks are ours: the viewer's own
 * ("You"), the organization's named networks (most specific first, "includes
 * ours" when the entry is narrower than the node), Shield360's configured
 * infrastructure; never folded into "others"; Ours / Others / All; and the
 * replay uses the same marks.
 */
import { infraCidrs, isViewerIn, normalizeCidr, onSide, oursOf, parseNetworkBody, type OursContext } from "@/lib/security/networks/shared";
import { composeLiveMap, parseMapFilters, ZERO_COUNTS, type EdgeAggRow, type LiveMapRaw } from "@/lib/security/live/shared";
import { composeReplay, frameView } from "@/lib/security/live/replay";
import { nodeLabel, oursTag } from "@/components/(playground)/security/live/labels";

const CTX: OursContext = {
	networks: [
		{ id: "n1", name: "Office", cidr: "203.0.113.0/24" },
		{ id: "n2", name: "Home", cidr: "198.51.100.7/32" },
		{ id: "n3", name: "Corp", cidr: "203.0.0.0/16" },
	],
	infra: ["192.0.2.0/24"],
	viewer: "198.51.100.7",
};
const ALL = { agents: true, contain: true, act: true, cases: true, clientIps: false };
const row = (network: string, requests = 1): EdgeAggRow => ({ network, country: "US", kind: "human", instance: "edge-1", app: "shop", route: "/", counts: { ...ZERO_COUNTS, requests } });
const raw = (edge: EdgeAggRow[]): LiveMapRaw => ({ at: "2026-11-21T12:00:00.000Z", windowMs: 300_000, edge, rasp: [{ app: "shop", route: "/", attack: "sql_injection", dest: "", blocked: 1, monitored: 0 }], agents: [], active: [], killed: [], setup: null });
const F = { group: "network" as const, app: null, actor: null, threatsOnly: false };

describe("our networks", () => {
	it("normalizes and validates networks", () => {
		expect(normalizeCidr(" 203.0.113.7 ")).toBe("203.0.113.7/32");
		expect(normalizeCidr("2001:DB8::/32")).toBe("2001:db8::/32");
		for (const bad of ["0.0.0.0/0", "::/0", "203.0.113.0/33", "x", "", 5]) expect(normalizeCidr(bad)).toBeNull();
		expect(parseNetworkBody({ name: "Office", cidr: "203.0.113.0/24" })).toEqual({ ok: true, name: "Office", cidr: "203.0.113.0/24" });
		expect(parseNetworkBody({ name: "<b>", cidr: "203.0.113.0/24" })).toEqual({ ok: false, field: "name" });
		expect(parseNetworkBody([])).toEqual({ ok: false, field: "body" });
		expect(infraCidrs("192.0.2.0/24, junk, 0.0.0.0/0")).toEqual(["192.0.2.0/24"]);
		expect(infraCidrs(undefined)).toEqual([]);
	});

	it("matches the most specific entry, says when the entry is narrower than the node, and puts infrastructure first", () => {
		expect(oursOf("203.0.113.0/24", CTX)).toEqual({ kind: "network", id: "n1", name: "Office", cidr: "203.0.113.0/24" });
		expect(oursOf("203.0.200.0/24", CTX)).toEqual({ kind: "network", id: "n3", name: "Corp", cidr: "203.0.0.0/16" });
		expect(oursOf("198.51.100.0/24", CTX)).toEqual({ kind: "network", id: "n2", name: "Home", cidr: "198.51.100.7/32", partial: true });
		expect(oursOf("192.0.2.0/24", CTX)).toEqual({ kind: "infra", cidr: "192.0.2.0/24" });
		// Nothing guessed from cloud ranges: a generic AWS network is nobody's unless named.
		expect(oursOf("18.204.10.0/24", CTX)).toBeNull();
		expect(oursOf("3.80.1.0/24", CTX)).toBeNull();
		expect(isViewerIn("198.51.100.0/24", CTX)).toBe(true);
		expect(isViewerIn("203.0.113.0/24", CTX)).toBe(false);
		expect(onSide("18.204.10.0/24", "others", CTX)).toBe(true);
		expect(onSide("198.51.100.0/24", "ours", CTX)).toBe(true);
	});

	it("marks ours and You on the map, never folds them into others, and labels them", () => {
		const others = Array.from({ length: 30 }, (_, i) => row(`10.1.${i}.0/24`, 100 + i));
		const v = composeLiveMap({ raw: raw([...others, row("203.0.113.0/24"), row("198.51.100.0/24"), row("192.0.2.0/24")]), filters: F, access: ALL, cachedSeconds: 8, ours: CTX });
		const office = v.nodes.find((n) => n.id === "client:203.0.113.0/24")!;
		const home = v.nodes.find((n) => n.id === "client:198.51.100.0/24")!;
		const infra = v.nodes.find((n) => n.id === "client:192.0.2.0/24")!;
		expect(office.ours).toEqual(expect.objectContaining({ name: "Office" }));
		expect(home.you).toBe(true);
		expect(infra.ours?.kind).toBe("infra");
		// The 30 busier strangers fold; our three small ones do not.
		expect(v.folded).toContain("client");
		expect(v.nodes.find((n) => n.id === "client:__other__")).toBeDefined();
		expect(oursTag(office)).toBe("Ours · Office");
		expect(oursTag(home)).toBe("You · Includes ours · Home");
		expect(oursTag(infra)).toBe("Shield360 infrastructure");
		expect(nodeLabel(office, 300).sub).toContain("Ours · Office");
		expect(nodeLabel(office, 300).aria).toContain("Ours · Office");
	});

	it("filters Ours / Others / All, and refuses an unknown side", () => {
		const r = raw([row("203.0.113.0/24"), row("18.204.10.0/24"), row("198.51.100.0/24")]);
		const ours = composeLiveMap({ raw: r, filters: { ...F, side: "ours" }, access: ALL, cachedSeconds: 8, ours: CTX });
		expect(ours.nodes.filter((n) => n.kind === "client").map((n) => n.key).sort()).toEqual(["198.51.100.0/24", "203.0.113.0/24"]);
		// RASP names no client, so it leaves under Ours / Others.
		expect(ours.nodes.some((n) => n.kind === "sink")).toBe(false);
		const theirs = composeLiveMap({ raw: r, filters: { ...F, side: "others" }, access: ALL, cachedSeconds: 8, ours: CTX });
		expect(theirs.nodes.filter((n) => n.kind === "client").map((n) => n.key)).toEqual(["18.204.10.0/24"]);
		expect(parseMapFilters(new URLSearchParams({ side: "ours" }))).toEqual({ ok: true, filters: { ...F, side: "ours" } });
		expect(parseMapFilters(new URLSearchParams({ side: "mine" }))).toEqual({ ok: false, field: "side" });
		// Grouped by country or client type a node is many networks: nothing is marked.
		const byCountry = composeLiveMap({ raw: r, filters: { ...F, group: "country" }, access: ALL, cachedSeconds: 8, ours: CTX });
		expect(byCountry.nodes.some((n) => n.ours || n.you)).toBe(false);
	});

	it("gives the replay the same marks", () => {
		const v = composeReplay({
			raw: {
				at: "2026-11-21T12:00:00.000Z",
				from: Date.parse("2026-11-21T11:45:00.000Z"),
				to: Date.parse("2026-11-21T12:00:00.000Z"),
				bucketMs: 10_000,
				tier: "raw",
				edge: [{ ...row("203.0.113.0/24"), b: 2 }, { ...row("198.51.100.0/24"), b: 3 }],
				rasp: [],
				agents: [],
				events: [],
				setup: null,
				truncated: { edge: false, rasp: false, agents: false },
			},
			filters: F,
			access: ALL,
			cachedSeconds: 30,
			ours: CTX,
		});
		expect(frameView(v, 2).nodes.find((n) => n.id === "client:203.0.113.0/24")!.ours).toEqual(expect.objectContaining({ name: "Office" }));
		expect(frameView(v, 3).nodes.find((n) => n.id === "client:198.51.100.0/24")!.you).toBe(true);
	});
});
