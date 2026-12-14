/**
 * @jest-environment node
 *
 * SHIELD: risk drill-down — a score taken apart: the factors' points add up
 * to the score, every item names its record and what it adds, the trend
 * re-scores each day from the same signals, "what changed" lists arrivals,
 * items that aged out and the entities that moved, and the raw record is
 * masked (no credentials, addresses as networks unless allowed).
 */

import { entityBreakdown, entityFactors, entityRecords, entityTrend, environmentTrend, recordWindow, riskChanges, DRILL_LIMITS } from "@/lib/security/risk/breakdown";
import { maskRecord, REDACTED } from "@/lib/security/risk/evidence";
import { scoreEntities, type RiskSignal } from "@/lib/security/risk/score";
import { alertSignals, caseSignals, responseSignals } from "@/lib/security/risk/signals";

const now = new Date("2027-02-15T10:00:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);
const NET = "203.0.113.0/24";
let n = 0;
const sig = (over: Partial<RiskSignal>): RiskSignal => {
	n += 1;
	return { entityType: "client_network", entityKey: NET, label: NET, category: "detection", severity: "critical", at: now, ref: { source: "alert", id: `a${n}`, kind: "rasp.attack", title: `Attack ${n}` }, ...over };
};

describe("entity breakdown", () => {
	it("splits the score into factors and items that add up, largest first", () => {
		const signals = [sig({}), sig({ at: hoursAgo(72) }), sig({ category: "ioc_match", severity: undefined, confidence: 80 }), sig({ entityKey: "198.51.100.0/24", label: "198.51.100.0/24" })];
		const b = entityBreakdown(signals, "client_network", NET, now)!;
		expect(b.score).toBe(scoreEntities(signals, now).find((e) => e.entityKey === NET)!.score);
		expect(b.factors.map((f) => f.category)).toEqual(["detection", "ioc_match"]);
		expect(b.factors.reduce((s, f) => s + f.points, 0)).toBeCloseTo(b.score, 0);
		expect(b.factors.reduce((s, f) => s + f.share, 0)).toBe(100);
		const items = b.factors[0].items;
		expect(items).toHaveLength(2);
		expect(items[0]).toMatchObject({ source: "alert", base: 30, remaining: 30 });
		expect(items[1]).toMatchObject({ base: 30, remaining: 15 });
		expect(items[0].adds).toBeGreaterThan(items[1].adds);
		const all = b.factors.flatMap((f) => f.items).reduce((s, i) => s + i.adds, 0);
		expect(all).toBeCloseTo(b.score, 0);
	});

	it("is null when nothing counts, and ignores signals from the future or past the lookback", () => {
		expect(entityBreakdown([sig({ at: hoursAgo(15 * 24) })], "client_network", NET, now)).toBeNull();
		expect(entityBreakdown([sig({ at: new Date(now.getTime() + 3_600_000) })], "client_network", NET, now)).toBeNull();
	});

	it("caps the items of a factor and says how many it left out", () => {
		const many = Array.from({ length: DRILL_LIMITS.itemsPerFactor + 7 }, (_, i) => sig({ at: hoursAgo(i) }));
		const f = entityBreakdown(many, "client_network", NET, now)!.factors[0];
		expect(f.items).toHaveLength(DRILL_LIMITS.itemsPerFactor);
		expect(f.more).toBe(7);
		expect(f.signals).toBe(DRILL_LIMITS.itemsPerFactor + 7);
	});
});

describe("trend and what changed", () => {
	it("re-scores each day from the signals that counted then", () => {
		const signals = [sig({ at: hoursAgo(3 * 24 + 1) }), sig({ at: hoursAgo(1) })];
		const trend = entityTrend(signals, "client_network", NET, now);
		expect(trend).toHaveLength(7);
		expect(trend[trend.length - 1].to).toBe(now.toISOString());
		expect(trend[0].score).toBe(0);
		expect(trend[trend.length - 1].score).toBe(entityBreakdown(signals, "client_network", NET, now)!.score);
		expect(trend[trend.length - 1].added).toBe(1);
		const env = environmentTrend(signals, now);
		expect(env[env.length - 1]).toMatchObject({ total: 1, top: trend[trend.length - 1].score });
	});

	it("lists arrivals, items that aged out, and the entities that moved", () => {
		const old = sig({ at: new Date(now.getTime() - 14 * 86_400_000 - 3_600_000), entityKey: "198.51.100.0/24", label: "198.51.100.0/24" });
		const fresh = sig({ at: hoursAgo(2) });
		const c = riskChanges([old, fresh], new Date(now.getTime() - 86_400_000), now);
		expect(c.added.map((i) => i.id)).toEqual([fresh.ref!.id]);
		expect(c.added[0].adds).toBeGreaterThan(0);
		expect(c.agedOut.map((i) => i.id)).toEqual([old.ref!.id]);
		expect(c.movers.map((mv) => mv.entityKey).sort()).toEqual(["198.51.100.0/24", NET]);
		const mine = riskChanges([old, fresh], new Date(now.getTime() - 86_400_000), now, "client_network", NET);
		expect(mine.agedOut).toHaveLength(0);
		expect(mine.movers).toHaveLength(0);
	});
});

describe("signals carry their records", () => {
	it("names the alert, response and case, and keeps a case's title off the risk view", () => {
		const [a] = alertSignals([{ id: "al1", title: "SQL injection", kind: "rasp.attack", severity: "critical", firedAt: now, attributes: { app: "shop" } }]);
		expect(a.ref).toEqual({ source: "alert", id: "al1", kind: "rasp.attack", title: "SQL injection", href: "/alerts/alert/al1" });
		const [e] = alertSignals([{ id: "al2", title: "XSS", kind: "rasp.attack", severity: "warning", firedAt: now, attributes: { app: "shop", eventId: "A".repeat(32) } }]);
		expect(e.ref?.eventHref).toMatch(/^\/detections\/event\/a{32}\?/);
		const [r] = responseSignals([{ id: "ra1", ruleId: "rule_1", ruleName: "Brute force", targetKind: "client_ip", target: "203.0.113.9", trigger: "auth_failures", outcome: "applied", createdAt: now }]);
		expect(r.ref).toMatchObject({ source: "response_action", id: "ra1", title: "Brute force", href: expect.stringContaining("rule=rule_1") });
		const [c] = caseSignals([{ id: "c1", subjectType: "person", subjectHash: "a".repeat(32), severity: "high", createdAt: now, updatedAt: now }], (h) => `Person ${h.slice(0, 6)}`);
		expect(c.ref).toEqual({ source: "case", id: "c1", kind: "case", title: "", href: "/cases/c1" });
	});
});

describe("raw record masking", () => {
	it("drops credentials and shows addresses as networks unless allowed", () => {
		const record = { clientIp: "203.0.113.9", note: "from 198.51.100.23 with key sk-proj-abcdefghijklmnopqrstuvwxyz123456", headers: { authorization: "Bearer abc", cookie: "s=1" }, nested: { password: "x" } };
		const masked = maskRecord(record, { addresses: false }) as Record<string, any>;
		expect(masked.clientIp).toBe(NET);
		expect(masked.note).toContain("198.51.100.0/24");
		expect(masked.note).not.toContain("sk-proj-abcdefghijklmnopqrstuvwxyz123456");
		expect(masked.headers).toEqual({ authorization: REDACTED, cookie: REDACTED });
		expect(masked.nested.password).toBe(REDACTED);
		const open = maskRecord(record, { addresses: true }) as Record<string, any>;
		expect(open.clientIp).toBe("203.0.113.9");
		expect(open.headers.authorization).toBe(REDACTED);
	});
});

describe("the data under an entity's chart", () => {
	it("lists every factor the entity type can have, zero ones included, with counts and arrivals per day", () => {
		const signals = [sig({ entityType: "app", entityKey: "shop", label: "shop" }), sig({ entityType: "app", entityKey: "shop", label: "shop", at: hoursAgo(30) }), sig({ entityType: "app", entityKey: "shop", label: "shop", category: "policy_violation", severity: "warning" })];
		const f = entityFactors(signals, "app", "shop", now);
		expect(f.map((x) => x.category)).toEqual(["detection", "policy_violation", "ioc_match", "anomaly"]);
		const detection = f[0];
		expect(detection.count).toBe(2);
		expect(detection.trend).toHaveLength(7);
		expect(detection.trend.reduce((s, d) => s + d.count, 0)).toBe(2);
		expect(detection.trend[6].count).toBe(1);
		const b = entityBreakdown(signals, "app", "shop", now)!;
		expect(f.reduce((s, x) => s + x.points, 0)).toBeCloseTo(b.score, 0);
		expect(f.find((x) => x.category === "ioc_match")).toMatchObject({ points: 0, count: 0, latestAt: null });
		expect(entityFactors([], "person", "a".repeat(32), now).map((x) => x.category)).toEqual(["case"]);
		expect(entityFactors([], "client_network", NET, now).map((x) => x.category)).toEqual(expect.arrayContaining(["auth_failure", "containment"]));
	});

	it("lists the entity's records newest first in the window, by factor, each with its detail page, capped", () => {
		const signals = [
			sig({ at: hoursAgo(1), ref: { source: "alert", id: "new", kind: "rasp.attack", title: "Newest", href: "/alerts/alert/new" } }),
			sig({ at: hoursAgo(50) }),
			sig({ at: hoursAgo(20 * 24) }),
			sig({ category: "auth_failure", severity: undefined, at: hoursAgo(5) }),
			sig({ entityKey: "198.51.100.0/24", label: "198.51.100.0/24" }),
		];
		const all = entityRecords(signals, "client_network", NET, now, recordWindow(now));
		expect(all.total).toBe(3);
		expect(all.items.map((i) => i.at)).toEqual([...all.items.map((i) => i.at)].sort().reverse());
		expect(all.items[0]).toMatchObject({ id: "new", href: "/alerts/alert/new", eventHref: null });
		const auth = entityRecords(signals, "client_network", NET, now, { ...recordWindow(now), category: "auth_failure" });
		expect(auth.items.map((i) => i.category)).toEqual(["auth_failure"]);
		const day = entityRecords(signals, "client_network", NET, now, { from: hoursAgo(24), to: now });
		expect(day.items.map((i) => i.id).sort()).toEqual(["new", day.items.find((i) => i.category === "auth_failure")!.id].sort());
		const many = Array.from({ length: DRILL_LIMITS.records + 5 }, (_, i) => sig({ at: hoursAgo(i) }));
		const capped = entityRecords(many, "client_network", NET, now, recordWindow(now));
		expect(capped.items).toHaveLength(DRILL_LIMITS.records);
		expect(capped.total).toBe(DRILL_LIMITS.records + 5);
	});
});
