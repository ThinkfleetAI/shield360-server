// SHIELD: home posture — the arithmetic behind the funnel, coverage, risk
// exposure and telemetry health (pure).

import {
	computeCoverage,
	hostAgentsInService,
	computeRiskExposure,
	connectorHealth,
	countHealth,
	cvePoints,
	healthHref,
	healthOf,
	riskBandOf,
	stageShare,
	summarizeCves,
	sumKnown,
	utcDay,
	windowOf,
	type WorkFunnel,
} from "@/lib/security/home-posture/shared";

const NOW = new Date("2026-12-01T12:00:00.000Z");

const funnel = (over: Partial<WorkFunnel> = {}): WorkFunnel => ({
	start: "",
	end: "",
	observed: 1000,
	events: { total: 100, rasp: 60, host: 30, edge: 10 },
	detections: 20,
	triaged: 15,
	escalated: { total: 3, alerts: 2, findings: 1 },
	prevented: { edge: 1, sdk: 2, virtualPatches: 3 },
	unavailable: [],
	restricted: [],
	...over,
});

describe("windows", () => {
	it("ends the range now and counts ledgers by UTC day", () => {
		expect(windowOf("7d", NOW).start.toISOString()).toBe("2026-11-24T12:00:00.000Z");
		expect(utcDay(new Date("2026-12-01T23:59:00.000Z")).toISOString()).toBe("2026-12-01T00:00:00.000Z");
	});
});

describe("funnel", () => {
	it("gives each stage's share of the one above only when it is a share", () => {
		expect(stageShare(funnel(), "observed")).toBeNull();
		expect(stageShare(funnel(), "events")).toBe(10);
		expect(stageShare(funnel(), "triaged")).toBe(75);
		// More detections than events (different sources): no share is claimed.
		expect(stageShare(funnel({ detections: 500 }), "detections")).toBeNull();
		expect(stageShare(funnel({ events: null }), "detections")).toBeNull();
	});

	it("sums only the numbers it knows", () => {
		expect(sumKnown([1, null, 2])).toBe(3);
		expect(sumKnown([null, undefined])).toBeNull();
	});
});

describe("coverage", () => {
	it("averages the layers in use and leaves out those not set up", () => {
		const c = computeCoverage({
			apps: ["a", "b", "c", "d"],
			edgeApps: new Set(["a", "b"]),
			sdkApps: new Set(["a", "b", "c"]),
			hostAgents: { enrolled: 0, reporting: 0 },
			connectors: { configured: 2, active: 1 },
		});
		expect(c.layers.map((l) => [l.id, l.state, l.score])).toEqual([
			["edge", "measured", 50],
			["sdk", "measured", 75],
			["host", "not_set_up", null],
			["connectors", "measured", 50],
		]);
		expect(c.score).toBe(58);
		expect(c.uncoveredApps).toEqual(["d"]);
	});

	it("says what could not be read or is outside the role, never zero", () => {
		const c = computeCoverage({ apps: null, edgeApps: null, sdkApps: new Set(), hostAgents: null, connectors: { configured: 1, active: 1 }, restricted: { connectors: true } });
		expect(c.layers.map((l) => l.state)).toEqual(["unavailable", "unavailable", "unavailable", "restricted"]);
		expect(c.score).toBeNull();
	});
});

describe("risk exposure", () => {
	it("weights a CVE by severity, KEV, EPSS, reach and protection", () => {
		expect(cvePoints({ severity: "critical", kev: true, epss: 0.6, reach: "reached", coverage: "upgrade" })).toBe(4 * 3 * 2 * 1.5);
		expect(cvePoints({ severity: "LOW", kev: false, epss: null, coverage: "patched" })).toBe(0.25);
		expect(cvePoints({ severity: "high", kev: false, epss: 0.2, reach: "not_loaded", coverage: "guarded" })).toBe(3 * 1.5 * 0.5 * 0.5);
	});

	it("caps each part and bands the total", () => {
		const cves = summarizeCves([{ severity: "critical", kev: true, epss: 0.9, reach: "reached", coverage: "upgrade" }]);
		expect(cves).toMatchObject({ open: 1, kev: 1, critical: 1, reached: 1, upgradeOnly: 1, points: 36 });
		const r = computeRiskExposure({ cves, alerts: { critical: 1, warning: 0, info: 0, acknowledged: 0 }, coverage: 50 });
		// 50 × (1 − e^(−36/25)) = 38.2; 30 × (1 − e^(−5/15)) = 8.5; 20 × 0.5 = 10
		expect(r.parts).toEqual({ cves: 38.2, alerts: 8.5, coverage: 10 });
		expect(r.score).toBe(57);
		expect(r.band).toBe("high");
		expect(r.missing).toEqual([]);
	});

	it("adds nothing for a part it could not read, and names it", () => {
		const r = computeRiskExposure({ cves: null, alerts: null, coverage: 100 });
		expect(r.score).toBe(0);
		expect(r.band).toBe("low");
		expect(r.missing).toEqual(["cves", "alerts"]);
	});

	it("bands at 25, 50 and 75", () => {
		expect([0, 24, 25, 49, 50, 74, 75, 100].map(riskBandOf)).toEqual(["low", "low", "medium", "medium", "high", "high", "critical", "critical"]);
	});
});

describe("telemetry health", () => {
	it("classifies by last report", () => {
		const ago = (ms: number) => new Date(NOW.getTime() - ms);
		expect(healthOf("edge", ago(60_000), NOW)).toBe("healthy");
		expect(healthOf("edge", ago(60_000), NOW, true)).toBe("attention");
		expect(healthOf("edge", ago(3_600_000), NOW)).toBe("attention");
		expect(healthOf("edge", ago(2 * 86_400_000), NOW)).toBe("disconnected");
		expect(healthOf("collectors", ago(12 * 3_600_000), NOW)).toBe("healthy");
		expect(healthOf("collectors", ago(3 * 86_400_000), NOW)).toBe("attention");
		expect(healthOf("host", null, NOW)).toBe("disconnected");
		expect(countHealth(["healthy", "attention", "healthy"])).toEqual({ healthy: 2, attention: 1, disconnected: 0 });
	});

	it("reads a connector's stored status", () => {
		expect(["active", "failed", "paused"].map(connectorHealth)).toEqual(["healthy", "attention", "disconnected"]);
	});

	it("opens each kind's fleet list", () => {
		expect(healthHref("sdk", "disconnected")).toBe("/waf-rasp?view=not_reporting");
		expect(healthHref("edge", "healthy")).toBe("/security/waf/edge");
		expect(healthHref("collectors", "attention")).toBe("/visibility/computers");
	});
});

describe("hostAgentsInService", () => {
	const now = new Date("2026-12-03T12:00:00Z");
	const ago = (min: number) => new Date(now.getTime() - min * 60_000);
	const agent = (node: string, min: number, cluster = "prod") => ({ node, cluster, sensor: "ebpf", lastHeartbeatAt: ago(min) });

	it("drops a quiet agent whose node left a cluster that still reports its nodes", () => {
		const live = new Map([["prod", new Set(["n1"])]]);
		const kept = hostAgentsInService([agent("n1", 1), agent("n2", 120)], live, now);
		expect(kept.map((a) => a.node)).toEqual(["n1"]);
	});

	it("keeps a quiet agent on a node that is still there, so it needs attention", () => {
		const live = new Map([["prod", new Set(["n1", "n2"])]]);
		expect(hostAgentsInService([agent("n1", 1), agent("n2", 120)], live, now)).toHaveLength(2);
	});

	it("keeps everything when node lists are unknown, for other clusters and for hosts outside Kubernetes", () => {
		const quiet = [agent("n2", 120), agent("n3", 120, "other"), agent("", 120, "")];
		expect(hostAgentsInService(quiet, null, now)).toHaveLength(3);
		expect(hostAgentsInService(quiet, new Map([["prod", new Set(["n1"])]]), now).map((a) => a.node)).toEqual(["n3", ""]);
	});

	it("keeps a healthy agent even when its node is not yet listed", () => {
		expect(hostAgentsInService([agent("new", 0)], new Map([["prod", new Set(["n1"])]]), now)).toHaveLength(1);
	});
});
