/**
 * @jest-environment node
 *
 * SHIELD: host agent — unexpected outbound judged by the behavior engine: each
 * program on each host is a subject (host_process) whose destinations the
 * engine learns from heartbeats; its profile answers once ready (else it
 * abstains and the host keeps its own baseline); a new destination scores with
 * the engine's novelty factor and is quarantined.
 */
import { answerOf, learnWindow, observationsOf, parseOutbound, READY, subjectKey } from "@/lib/platform/host-agent/outbound";

const T0 = Date.parse("2026-11-20T00:00:00Z");
const HOUR = 3_600_000;

describe("the heartbeat's outbound summary", () => {
	it("is parsed strictly: programs, networks and ports with counts, never a full address", () => {
		expect(parseOutbound([{ process: "node", destination: "203.0.113.0/24:443", count: 3 }])).toEqual([{ process: "node", destination: "203.0.113.0/24:443", count: 3 }]);
		expect(parseOutbound([{ process: "node", destination: "203.0.113.7:443", count: 3 }, { process: "a b", destination: "203.0.113.0/24:443", count: 1 }, { process: "node", destination: "203.0.113.0/24:443", count: 0 }, "x"])).toEqual([]);
		expect(parseOutbound(new Array(600).fill({ process: "node", destination: "203.0.113.0/24:443", count: 1 }))).toHaveLength(500);
		expect(parseOutbound(undefined)).toEqual([]);
	});

	it("becomes one observation per program", () => {
		const obs = observationsOf(
			[
				{ process: "node", destination: "203.0.113.0/24:443", count: 3 },
				{ process: "node", destination: "198.51.100.0/24:5432", count: 2 },
				{ process: "curl", destination: "203.0.113.0/24:443", count: 1 },
			],
			T0 + 61_000,
		);
		expect(obs.get("node")).toMatchObject({ start: T0 + 60_000, minutes: 1, count: 5, facets: { destination: { "203.0.113.0/24:443": 3, "198.51.100.0/24:5432": 2 } } });
		expect(subjectKey("h1", "node")).toBe("h1|node");
	});
});

describe("the program's profile", () => {
	const usual = (t: number) => observationsOf([{ process: "node", destination: "203.0.113.0/24:443", count: 30 }, { process: "node", destination: "198.51.100.0/24:5432", count: 10 }], t).get("node")!;

	it("abstains while learning, then answers with what it learned", () => {
		let r = learnWindow(null, "h1|node", "web-1", usual(T0), T0);
		expect(answerOf(r.profile)).toEqual({ ready: false, destinations: [] });
		for (let t = T0 + HOUR; t <= T0 + 26 * HOUR; t += HOUR) r = learnWindow(r.profile, "h1|node", "web-1", usual(t), t);
		const a = answerOf(r.profile);
		expect(a.ready).toBe(true);
		expect(a.destinations.sort()).toEqual(["198.51.100.0/24:5432", "203.0.113.0/24:443"]);
		expect(r.anomaly).toBeNull();
		expect(READY.days).toBe(1);
	});

	it("scores a new destination with the engine's novelty factor and keeps it out of the profile", () => {
		let r = learnWindow(null, "h1|node", "web-1", usual(T0), T0);
		for (let t = T0 + HOUR; t <= T0 + 26 * HOUR; t += HOUR) r = learnWindow(r.profile, "h1|node", "web-1", usual(t), t);
		const t = T0 + 27 * HOUR;
		const odd = observationsOf([{ process: "node", destination: "192.0.2.0/24:4444", count: 60 }], t).get("node")!;
		const hit = learnWindow(r.profile, "h1|node", "web-1", odd, t);
		expect(hit.anomaly).toMatchObject({ value: "192.0.2.0/24:4444" });
		expect(hit.anomaly!.weight).toBeGreaterThan(0.3);
		expect(answerOf(hit.profile).destinations).not.toContain("192.0.2.0/24:4444");
	});
});
