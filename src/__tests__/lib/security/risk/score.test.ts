/**
 * @jest-environment node
 *
 * SHIELD: risk scoring — the math (points, decay, saturation), the
 * explanation (factors add up to the score), determinism, the threshold
 * trigger, and turning alerts, response actions and cases into signals
 * (people as pseudonyms, addresses as their network).
 */

import { basePoints, clientNetworkOf, crossedUp, decayFactor, HALF_LIFE_HOURS, riskBand, scoreEntities, scoreOf, type RiskSignal } from "@/lib/security/risk/score";
import { alertSignals, caseSignals, entitiesOfAlert, responseSignals } from "@/lib/security/risk/signals";

const now = new Date("2027-02-15T10:00:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);
const sig = (over: Partial<RiskSignal>): RiskSignal => ({ entityType: "client_network", entityKey: "203.0.113.0/24", label: "203.0.113.0/24", category: "detection", severity: "critical", at: now, ...over });

describe("score math", () => {
	it("gives fixed points per signal", () => {
		expect(basePoints({ category: "detection", severity: "critical" })).toBe(30);
		expect(basePoints({ category: "detection", severity: "warning" })).toBe(12);
		expect(basePoints({ category: "ioc_match", confidence: 100 })).toBe(25);
		expect(basePoints({ category: "ioc_match", confidence: 0 })).toBe(5);
		expect(basePoints({ category: "auth_failure" })).toBe(15);
		expect(basePoints({ category: "case", severity: "critical" })).toBe(25);
	});

	it("halves points every half-life and drops them after the lookback", () => {
		expect(decayFactor(0)).toBe(1);
		expect(decayFactor(HALF_LIFE_HOURS * 3_600_000)).toBeCloseTo(0.5, 10);
		expect(decayFactor(2 * HALF_LIFE_HOURS * 3_600_000)).toBeCloseTo(0.25, 10);
		expect(decayFactor(15 * 86_400_000)).toBe(0);
	});

	it("saturates below 100", () => {
		expect(scoreOf(0)).toBe(0);
		expect(scoreOf(30)).toBe(53);
		expect(scoreOf(60)).toBe(78);
		expect(scoreOf(10_000)).toBe(100);
	});

	it("one fresh critical detection is 53; three days later 31", () => {
		expect(scoreEntities([sig({})], now)[0].score).toBe(53);
		expect(scoreEntities([sig({ at: hoursAgo(72) })], now)[0].score).toBe(31);
	});

	it("explains itself: factors by category, largest first, adding up to the score", () => {
		const [e] = scoreEntities([sig({}), sig({ category: "ioc_match", confidence: 80, severity: undefined }), sig({ category: "auth_failure", severity: undefined, at: hoursAgo(10) })], now);
		expect(e.factors.map((f) => f.category)).toEqual(["detection", "ioc_match", "auth_failure"]);
		const sum = e.factors.reduce((a, f) => a + f.points, 0);
		expect(Math.abs(sum - e.score)).toBeLessThan(0.5);
		expect(e.factors[0].signals).toBe(1);
	});

	it("is deterministic and orders entities by score, then label", () => {
		const signals = [sig({ entityKey: "b", label: "b" }), sig({ entityKey: "a", label: "a" }), sig({ entityKey: "c", label: "c", severity: "warning" })];
		const one = scoreEntities(signals, now);
		const two = scoreEntities([...signals].reverse(), now);
		expect(one).toEqual(two);
		expect(one.map((e) => e.entityKey)).toEqual(["a", "b", "c"]);
	});

	it("ignores signals past the lookback", () => {
		expect(scoreEntities([sig({ at: hoursAgo(24 * 15) })], now)).toEqual([]);
	});

	it("fires the threshold trigger only on the way up", () => {
		expect(crossedUp(60, 75, 70)).toBe(true);
		expect(crossedUp(72, 80, 70)).toBe(false);
		expect(crossedUp(80, 60, 70)).toBe(false);
		expect(riskBand(70)).toBe("high");
		expect(riskBand(40)).toBe("medium");
	});
});

describe("signals", () => {
	it("an address is its network, never itself", () => {
		expect(clientNetworkOf("203.0.113.7")).toBe("203.0.113.0/24");
		expect(clientNetworkOf("2001:db8:aa:1::5")).toBe("2001:db8:aa::/48");
		expect(clientNetworkOf("nope")).toBeNull();
		expect(entitiesOfAlert({ clientIp: "203.0.113.7", agentId: "agent_1", app: "shop" })).toEqual([
			{ entityType: "client_network", entityKey: "203.0.113.0/24", label: "203.0.113.0/24" },
			{ entityType: "agent", entityKey: "agent_1", label: "agent_1" },
			{ entityType: "app", entityKey: "shop", label: "shop" },
		]);
	});

	it("reads security alerts only, by category", () => {
		const rows = [
			{ kind: "rasp.attack", severity: "critical", firedAt: now, attributes: { app: "shop" } },
			{ kind: "threat_intel.match", severity: "critical", firedAt: now, attributes: { clientIp: "203.0.113.7", confidence: 90 } },
			{ kind: "behavior.finding", severity: "warning", firedAt: now, attributes: { agentId: "a1" } },
			{ kind: "budget.exceeded", severity: "critical", firedAt: now, attributes: { app: "shop" } },
			{ kind: "response_rule.fired", severity: "critical", firedAt: now, attributes: { app: "shop" } },
		];
		expect(alertSignals(rows).map((s) => [s.category, s.entityType])).toEqual([
			["detection", "app"],
			["ioc_match", "client_network"],
			["anomaly", "agent"],
		]);
	});

	it("auth-failure bursts and containments from response actions", () => {
		const out = responseSignals([
			{ targetKind: "client_ip", target: "198.51.100.9", trigger: "auth_failures", outcome: "blocked", createdAt: now },
			{ targetKind: "client_ip", target: "198.51.100.9", trigger: "path_scan", outcome: "monitored", createdAt: now },
			{ targetKind: "client_ip", target: "198.51.100.9", trigger: "path_scan", outcome: "skipped", createdAt: now },
			{ targetKind: "agent_key", target: "k1", trigger: "ai_tokens", outcome: "alerted", createdAt: now },
		]);
		expect(out.map((s) => s.category)).toEqual(["auth_failure", "containment"]);
		expect(out[0].entityKey).toBe("198.51.100.0/24");
	});

	it("people only by the case's pseudonym", () => {
		const out = caseSignals(
			[
				{ subjectType: "person", subjectHash: "3f9a1c0d3f9a1c0d3f9a1c0d3f9a1c0d", severity: "high", createdAt: now, updatedAt: now },
				{ subjectType: "person", subjectHash: "alice@example.com", severity: "high", createdAt: now, updatedAt: now },
				{ subjectType: "machine", subjectHash: "3f9a1c0d3f9a1c0d3f9a1c0d3f9a1c0d", severity: "low", createdAt: now, updatedAt: now },
			],
			(h) => `Person ${h.slice(0, 6)}`
		);
		expect(out).toHaveLength(1);
		expect(out[0]).toMatchObject({ entityType: "person", label: "Person 3f9a1c", category: "case", severity: "critical" });
	});
});
