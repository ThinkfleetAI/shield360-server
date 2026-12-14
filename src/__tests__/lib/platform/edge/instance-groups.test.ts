import type { EdgeInstanceRow } from "@/lib/platform/edge/store";
import {
	countClearableEdgeInstances,
	EDGE_CLEAR_AFTER_MS,
	EDGE_OLD_AFTER_MS,
	groupEdgeInstances,
	isClearableEdgeInstance,
	isOldEdgeInstance,
} from "@/lib/platform/edge/instance-groups";
import { edgePageTabOf } from "@/lib/platform/edge/page-tabs";

// SHIELD: Edge instances page — instances grouped by deployment, dead pods folded away.

const NOW = Date.parse("2026-11-22T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MIN = 60 * 1000;
const HOUR = 60 * MIN;

let seq = 0;
const row = (over: Partial<EdgeInstanceRow>): EdgeInstanceRow => ({
	id: `i${++seq}`,
	deviceId: `d${seq}`,
	name: "edge-prod",
	version: "1.4.0",
	health: "ok",
	policyVersion: "",
	routes: [],
	counters: {},
	enrolledAt: ago(30 * 24 * HOUR),
	lastSeenAt: ago(MIN),
	revokedAt: null,
	status: "active",
	...over,
});
const stale = (lastSeenMs: number, over: Partial<EdgeInstanceRow> = {}) => row({ status: "stale", lastSeenAt: ago(lastSeenMs), ...over });

describe("isOldEdgeInstance / isClearableEdgeInstance", () => {
	it("keeps active and recently stale instances live, folds the rest", () => {
		expect(isOldEdgeInstance(row({}), NOW)).toBe(false);
		expect(isOldEdgeInstance(stale(10 * MIN), NOW)).toBe(false);
		expect(isOldEdgeInstance(stale(EDGE_OLD_AFTER_MS + MIN), NOW)).toBe(true);
		expect(isOldEdgeInstance(row({ status: "revoked", revokedAt: ago(MIN) }), NOW)).toBe(true);
		// Never reported: judged by its enrollment.
		expect(isOldEdgeInstance(row({ status: "never", lastSeenAt: null, enrolledAt: ago(5 * MIN) }), NOW)).toBe(false);
		expect(isOldEdgeInstance(row({ status: "never", lastSeenAt: null, enrolledAt: ago(2 * HOUR) }), NOW)).toBe(true);
	});

	it("clears only stale or never-reported instances silent for more than a day", () => {
		expect(isClearableEdgeInstance(stale(EDGE_CLEAR_AFTER_MS + MIN), NOW)).toBe(true);
		expect(isClearableEdgeInstance(stale(EDGE_CLEAR_AFTER_MS - MIN), NOW)).toBe(false);
		expect(isClearableEdgeInstance(row({ status: "never", lastSeenAt: null, enrolledAt: ago(2 * EDGE_CLEAR_AFTER_MS) }), NOW)).toBe(true);
		expect(isClearableEdgeInstance(row({}), NOW)).toBe(false);
		expect(isClearableEdgeInstance(row({ status: "revoked", revokedAt: ago(3 * EDGE_CLEAR_AFTER_MS), lastSeenAt: ago(3 * EDGE_CLEAR_AFTER_MS) }), NOW)).toBe(false);
	});
});

describe("groupEdgeInstances", () => {
	it("folds the prod pile-up into one deployment: 2 of 2 running, 91 stale and 10 revoked as old", () => {
		const routes = Array.from({ length: 21 }, (_, n) => ({ name: `route-${String(n).padStart(2, "0")}`, ai: n === 0, ...(n === 0 ? { vendor: "openai" } : {}) }));
		const rows = [
			row({ routes, counters: { requests: 100, blocked: 4 } }),
			row({ routes, counters: { requests: 50, blocked: 1 }, health: "degraded" }),
			...Array.from({ length: 91 }, (_, n) => stale(2 * HOUR + n * HOUR, { routes, counters: { requests: 999, blocked: 999 } })),
			...Array.from({ length: 10 }, () => row({ status: "revoked", revokedAt: ago(HOUR), lastSeenAt: ago(5 * 24 * HOUR), routes })),
		];
		const groups = groupEdgeInstances(rows, NOW);
		expect(groups).toHaveLength(1);
		const [g] = groups;
		expect(g).toMatchObject({ name: "edge-prod", running: 2, health: "degraded", requests: 150, blocked: 5, versions: ["1.4.0"], mixedVersions: false });
		expect(g.live).toHaveLength(2);
		expect(g.old).toHaveLength(101);
		// Routes once per group, sorted.
		expect(g.routes).toHaveLength(21);
		expect(g.routes[0]).toEqual({ name: "route-00", ai: true, vendor: "openai" });
		expect(g.lastSeenAt).toBe(rows[0].lastSeenAt);
		expect(countClearableEdgeInstances(rows, NOW)).toBe(68);
	});

	it("flags mixed versions among live pods and orders active before restarting ones", () => {
		const restarting = stale(10 * MIN, { version: "1.5.0" });
		const active = row({ version: "1.4.0" });
		const [g] = groupEdgeInstances([restarting, active], NOW);
		expect(g.versions).toEqual(["1.4.0", "1.5.0"]);
		expect(g.mixedVersions).toBe(true);
		expect(g.live.map((r) => r.id)).toEqual([active.id, restarting.id]);
		expect(g.running).toBe(1);
	});

	it("describes a deployment with nothing live by its newest old instance, with no health", () => {
		const newer = stale(3 * HOUR, { version: "2.0.0", routes: [{ name: "web", ai: false }] });
		const older = stale(9 * HOUR, { version: "1.0.0", routes: [{ name: "legacy", ai: false }] });
		const [g] = groupEdgeInstances([older, newer], NOW);
		expect(g).toMatchObject({ running: 0, health: null, versions: ["2.0.0"], requests: 0, blocked: 0 });
		expect(g.routes.map((r) => r.name)).toEqual(["web"]);
		expect(g.old.map((r) => r.id)).toEqual([newer.id, older.id]);
	});

	it("puts deployments with running pods first, then the most recently seen, then by name", () => {
		const groups = groupEdgeInstances(
			[stale(2 * HOUR, { name: "b-dead" }), stale(5 * HOUR, { name: "a-dead" }), row({ name: "z-live" }), stale(2 * HOUR, { name: "c-dead" })],
			NOW
		);
		expect(groups.map((g) => g.name)).toEqual(["z-live", "b-dead", "c-dead", "a-dead"]);
	});

	it("is empty with no instances", () => {
		expect(groupEdgeInstances([], NOW)).toEqual([]);
	});
});

describe("edgePageTabOf", () => {
	it("reads the known tabs and defaults to instances", () => {
		expect(edgePageTabOf("tokens")).toBe("tokens");
		expect(edgePageTabOf("firewall")).toBe("firewall");
		expect(edgePageTabOf("nope")).toBe("instances");
		expect(edgePageTabOf(null)).toBe("instances");
	});
});
