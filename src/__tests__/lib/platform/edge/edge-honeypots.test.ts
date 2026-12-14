/**
 * @jest-environment node
 */
import { buildHoneypotHitsQuery, edgeHoneypotsPolicy, honeypotView, parseHoneypotHits, parseHoneypotSettings, parseReportedHoneypots, type HoneypotHit } from "@/lib/platform/edge/honeypots";

// SHIELD: dynamic honeypots — settings, the policy section, what Edge reports, and the actor view.

const SECRET = "A".repeat(43);
const hit = (over: Partial<HoneypotHit>): HoneypotHit => ({ time: "2026-11-20 10:00:00", client: "198.51.100.0/24", surface: "web", kind: "path", level: 1, decoy: "/.env", state: "", owner: "", foreign: false, decision: "monitored", ...over });

describe("honeypot settings", () => {
	it("parse strictly", () => {
		expect(parseHoneypotSettings({ enabled: true, mode: "block" })).toEqual({ ok: true, settings: { enabled: true, mode: "block" } });
		expect(parseHoneypotSettings({ enabled: true })).toEqual({ ok: true, settings: { enabled: true, mode: "monitor" } });
		expect(parseHoneypotSettings({ enabled: true, mode: "loud" })).toEqual({ ok: false, problem: "mode" });
		expect(parseHoneypotSettings({ enabled: 1 })).toEqual({ ok: false, problem: "shape" });
		expect(parseHoneypotSettings({ enabled: true, secret: SECRET })).toEqual({ ok: false, problem: "shape" });
	});

	it("send the secret only when on", () => {
		expect(edgeHoneypotsPolicy(null, SECRET)).toBeUndefined();
		expect(edgeHoneypotsPolicy({ enabled: true, mode: "block" }, SECRET)).toMatchObject({ enabled: true, mode: "block", secret: SECRET });
		expect(edgeHoneypotsPolicy({ enabled: false, mode: "block" }, SECRET)).not.toHaveProperty("secret");
		expect(edgeHoneypotsPolicy({ enabled: true, mode: "block" }, "short")).not.toHaveProperty("secret");
	});
});

describe("what Edge reports", () => {
	it("is parsed strictly", () => {
		expect(parseReportedHoneypots({ enabled: true, mode: "block", crumbs: true, ports: [":2223"], hits: 2, blocked: 1 })).toMatchObject({ mode: "block", hits: 2 });
		expect(parseReportedHoneypots({ enabled: true, mode: "loud" })).toBeNull();
		expect(parseReportedHoneypots({ enabled: true, mode: "block", hits: -1 })).toBeNull();
		expect(parseReportedHoneypots({ enabled: true, mode: "block", ports: ["<x>"] })).toBeNull();
	});
});

describe("hits", () => {
	it("are read for honeypot.hit only, bounded, with parameters", () => {
		const q = buildHoneypotHitsQuery("otel_traces", { start: new Date(0), end: new Date(3600_000) });
		expect(q.sql).toContain("= 'honeypot.hit'");
		expect(q.sql).toContain("LIMIT 500");
		expect(q.params).toEqual({ start: 0, end: 3600 });
	});

	it("group into actors with trails, linking one crumb used from two addresses", () => {
		const rows = parseHoneypotHits([
			{ ...hit({ level: 1, client: "198.51.100.0/24" }), level: "1" },
			hit({ time: "2026-11-20 10:01:00", level: 2, owner: "5330e5f83644", decoy: "/{word}/_internal/{crumb}" }),
			hit({ time: "2026-11-20 10:02:00", level: 3, owner: "5330e5f83644", client: "203.0.113.0/24", foreign: true, decision: "blocked" }),
			hit({ time: "2026-11-20 11:00:00", level: 1, client: "192.0.2.0/24" }),
			{ ...hit({}), owner: "<script>", decoy: "x".repeat(200) },
		]);
		const v = honeypotView(rows);
		expect(v.total).toBe(5);
		expect(v.byLevel).toEqual({ 1: 3, 2: 1, 3: 1, 4: 0 });
		const top = v.actors[0];
		expect(top.id).toBe("5330e5f83644");
		expect(top.clients).toEqual(["198.51.100.0/24", "203.0.113.0/24"]);
		expect(top.linked).toBe(true);
		expect(top.trail.map((s) => s.level)).toEqual([1, 1, 2, 3]);
		expect(v.linkedActors).toBe(1);
		expect(v.blocked).toBe(1);
		expect(rows[4].owner).toBe("");
		expect(rows[4].decoy).toBe("");
	});
});
