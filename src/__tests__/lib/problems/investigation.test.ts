/**
 * @jest-environment node
 *
 * SHIELD: problem investigation — event ids, window bounds, deltas, the fixed
 * ranking of likely causes, and the root / alert / anomaly / detection panels
 * assembled from fixture rows, always in the caller's scope.
 */
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		problem: { findFirst: jest.fn() },
		incident: { findFirst: jest.fn() },
		alertEvent: { findFirst: jest.fn() },
		alertRule: { findFirst: jest.fn() },
		behaviorFinding: { findFirst: jest.fn() },
	},
}));
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/alerts/scope", () => {
	class AlertError extends Error {
		constructor(
			message: string,
			readonly status = 400
		) {
			super(message);
		}
	}
	return { AlertError, alertScope: jest.fn() };
});

import prisma from "@/lib/prisma";
import * as en from "@/constants/messages/en";
import { clearInvestigationCache, engineeringLink, investigate, ownedElsewhere, scalarEntries, type InvestigationDeps } from "@/lib/problems/investigation";
import {
	INVESTIGATION_LIMITS,
	aroundWindows,
	bandOf,
	changedRows,
	investigationWindows,
	parseEventId,
	rankCauses,
	statOf,
	type CauseInput,
	type RootInvestigation,
} from "@/lib/problems/investigation-shared";
import { MAX_READ_MS, buildDependenciesByPeriodQuery, buildExampleTracesQuery, buildOperationsByPeriodQuery, buildRecentLogsQuery, buildTotalsByPeriodQuery } from "@/lib/problems/investigation-sql";

const db = prisma as unknown as Record<string, Record<string, jest.Mock>>;
const SCOPE = { organisationId: "org", projectId: "proj", databaseConfigId: "cfg", userId: "u1", email: "a@b.c", canManage: true };
const T0 = Date.parse("2026-11-18T10:00:00Z");
const MIN = 60_000;

const problemRow = (over: Record<string, unknown> = {}) => ({
	id: "pb1",
	organisationId: "org",
	projectId: "proj",
	databaseConfigId: "cfg",
	status: "open",
	title: "orders degraded",
	severity: "critical",
	rootNode: "service:orders",
	rootLabel: "orders",
	rootCause: { node: "service:orders", label: "orders", kind: "service", rule: "only_node", startedAt: T0, metrics: { requests: 1, errorRate: 0.2, p95: 900 }, signalTypes: ["anomaly"], alternatives: [], topErrors: [], change: null },
	blastRadius: { nodes: [], requests: 0, failedRequests: 0 },
	signals: [
		{ type: "anomaly", sourceId: "bf1", node: "service:orders", severity: "warning", title: "latency_p95 spike", startedAt: T0 + 2 * MIN, lastAt: T0 + 12 * MIN, value: 900 },
		{ type: "alert", sourceId: "al1", node: "service:orders", severity: "critical", title: "orders 5xx", startedAt: T0 + 5 * MIN, lastAt: T0 + 20 * MIN },
		{ type: "detection", sourceId: "bf9", node: "service:orders", severity: "warning", title: "Virtual patch seen", startedAt: T0 + 6 * MIN, lastAt: T0 + 9 * MIN },
		{ type: "error_jump", sourceId: "orders", node: "service:orders", severity: "critical", title: "orders", startedAt: T0 + MIN, lastAt: T0 + 15 * MIN, value: 0.2 },
	],
	signalCount: 4,
	graph: { nodes: [], edges: [] },
	incidentId: null,
	startedAt: new Date(T0),
	lastSignalAt: new Date(T0 + 20 * MIN),
	closedAt: null,
	acknowledgedAt: null,
	acknowledgedByEmail: null,
	summary: null,
	summaryModel: null,
	summaryAt: null,
	updatedAt: new Date(T0),
	...over,
});

const lat = (p50: number, p95: number, p99: number) => [p50, p95, p99];

/** Fixture rows by query: the SQL names what it reads. */
function fakeDeps(now = T0 + 30 * MIN) {
	const calls: { kind: string; sql: string; params: Record<string, unknown> }[] = [];
	const traces = jest.fn(async (_id: string, q: { sql: string; params: Record<string, unknown> }) => {
		calls.push({ kind: "traces", ...q });
		const s = q.sql;
		if (s.includes("groupUniqArray(50)"))
			return [
				{ period: "before", requests: 600, errors: 6, latency: lat(50, 120, 300), instances: ["a", "b"], places: ["pod-1"] },
				{ period: "after", requests: 900, errors: 180, latency: lat(80, 900, 2000), instances: ["b", "c"], places: ["pod-2"] },
			];
		if (s.includes("toStartOfInterval")) return [0, 10, 20, 30, 40, 50, 60, 70].map((m, i) => ({ at: T0 - 60 * MIN + m * MIN, requests: 10 + i, errors: i > 5 ? 5 : 0, latency: lat(50, i > 5 ? 900 : 120, 300) }));
		if (s.includes("UNION ALL"))
			return [
				{ sample: "slow", traceId: "t1", spanId: "s1", operation: "POST /orders", ms: 2400, error: 0, at: T0 + 3 * MIN },
				{ sample: "error", traceId: "t2", spanId: "s2", operation: "POST /orders", ms: 30, error: 1, at: T0 + 4 * MIN },
			];
		if (s.includes("AS kind, if("))
			return [
				{ kind: "database", target: "postgresql", name: "SELECT orders", period: "before", calls: 1200, errors: 0, latency: lat(5, 10, 20) },
				{ kind: "database", target: "postgresql", name: "SELECT orders", period: "after", calls: 1800, errors: 360, latency: lat(50, 400, 800) },
				{ kind: "external", target: "api.stripe.com", name: "", period: "before", calls: 100, errors: 0, latency: lat(100, 200, 300) },
				{ kind: "external", target: "api.stripe.com", name: "", period: "after", calls: 100, errors: 0, latency: lat(100, 210, 300) },
			];
		if (s.includes("SpanName AS name"))
			return [
				{ name: "POST /orders", period: "before", calls: 300, errors: 3, latency: lat(80, 150, 300) },
				{ name: "POST /orders", period: "after", calls: 450, errors: 135, latency: lat(400, 1200, 2400) },
				{ name: "GET /health", period: "before", calls: 300, errors: 0, latency: lat(1, 2, 3) },
				{ name: "GET /health", period: "after", calls: 450, errors: 0, latency: lat(1, 2, 3) },
			];
		if (s.includes("exception.type"))
			return [
				{ operation: "POST /orders", type: "TimeoutError", period: "before", count: 2, traceId: "t0", spanId: "s0" },
				{ operation: "POST /orders", type: "TimeoutError", period: "after", count: 100, traceId: "t3", spanId: "s3" },
				{ operation: "POST /orders", type: "PoolExhausted", period: "after", count: 60, traceId: "t4", spanId: "s4" },
			];
		if (s.includes("service.version"))
			return [
				{ version: "v41", firstSeen: T0 - 60 * MIN },
				{ version: "v42", firstSeen: T0 - 3 * MIN },
			];
		return [];
	});
	const read = jest.fn(async (q: { sql: string; params: Record<string, unknown> }) => {
		calls.push({ kind: "tenant", ...q });
		if (q.sql.includes("AS template")) return [{ template: "connection pool exhausted after <num>ms", level: "error", period: "after", occurrences: 40 }];
		if (q.sql.includes("substring(Body, 1, 4000)")) return [{ Timestamp: "2026-11-18 10:04:00", SeverityText: "ERROR", ServiceName: "orders", Body: "pool exhausted", TraceId: "t4", SpanId: "s4", LogAttributes: {}, ResourceAttributes: {} }];
		if (q.sql.includes("shield360_behavior_series")) return [0, 10, 20].map((m) => ({ at: T0 + m * MIN, value: m === 0 ? 120 : 900 }));
		return [];
	});
	const deps: InvestigationDeps = {
		traces,
		tenant: jest.fn(async () => read),
		infra: jest.fn(async (_id, q) => {
			calls.push({ kind: "infra", ...q });
			return JSON.stringify(q.params).includes("cpu") ? [{ entity: "host-1", value: 0.95 }] : [{ entity: "host-1", value: 0.4 }];
		}),
		changes: jest.fn(async () => [
			{ kind: "config" as const, label: "code_security.scan.create", at: T0 - 60 * MIN, entity: null },
			{ kind: "flag" as const, label: "checkout-v2 enabled", at: T0 - 10 * MIN, entity: "another-service" },
		]),
		now: () => now,
	};
	return { deps, calls, traces, read };
}

beforeEach(() => {
	jest.clearAllMocks();
	clearInvestigationCache();
	db.problem.findFirst.mockResolvedValue(problemRow());
	db.incident.findFirst.mockResolvedValue(null);
});

describe("event ids", () => {
	it("reads root and type:sourceId, and refuses anything else", () => {
		expect(parseEventId("root")).toEqual({ kind: "root" });
		expect(parseEventId("alert:al1")).toEqual({ kind: "signal", type: "alert", sourceId: "al1" });
		expect(parseEventId("dependency_errors:database:postgresql")).toEqual({ kind: "signal", type: "dependency_errors", sourceId: "database:postgresql" });
		for (const bad of [null, "", "bogus:1", "alert:", ":x", "alert:a\nb", "x".repeat(400), 42]) expect(parseEventId(bad)).toBeNull();
	});
});

describe("windows", () => {
	it("compares the hour before the start with the start to now, at least five minutes and at most two hours", () => {
		const w = investigationWindows(T0, null, T0 + 30 * MIN);
		expect(w.baseline).toEqual({ from: T0 - 60 * MIN, to: T0 });
		expect(w.degraded).toEqual({ from: T0, to: T0 + 30 * MIN });
		expect(w.truncated).toBe(false);
		expect(investigationWindows(T0, null, T0 + 60_000).degraded.to).toBe(T0 + 60_000);
		expect(investigationWindows(T0, T0 + MIN, T0 + 60 * MIN).degraded.to).toBe(T0 + INVESTIGATION_LIMITS.minDegradedMs);
		const long = investigationWindows(T0, null, T0 + 10 * 60 * MIN);
		expect(long.degraded.to - long.degraded.from).toBe(INVESTIGATION_LIMITS.maxDegradedMs);
		expect(long.truncated).toBe(true);
		// A start in the future is held to now.
		expect(investigationWindows(T0 + 99 * MIN, null, T0).degraded.from).toBe(T0);
	});

	it("reaches 90 minutes before a spike and an hour after, never past now", () => {
		const w = aroundWindows(T0, T0 + 10 * MIN, T0 + 30 * MIN);
		expect(w.chart).toEqual({ from: T0 - 90 * MIN, to: T0 + 30 * MIN });
		expect(w.before).toEqual({ from: T0 - 60 * MIN, to: T0 });
		expect(w.spike).toEqual({ from: T0, to: T0 + 10 * MIN });
	});

	it("bounds every read to a few hours and binds every value", () => {
		const split = { from: T0 - 24 * 60 * MIN, split: T0, to: T0 + 30 * MIN };
		for (const q of [
			buildTotalsByPeriodQuery("t", split, "orders'; DROP"),
			buildOperationsByPeriodQuery("t", split, "orders'; DROP"),
			buildDependenciesByPeriodQuery("t", split, { service: "orders'; DROP" }),
			buildExampleTracesQuery("t", { from: split.from, to: split.to }, "orders'; DROP"),
		]) {
			expect(q.sql).not.toContain("DROP");
			expect(q.sql).toMatch(/LIMIT \d+/);
			const times = Object.values(q.params).filter((v): v is number => typeof v === "number" && v > 1e12);
			expect(Math.max(...times) - Math.min(...times)).toBeLessThanOrEqual(MAX_READ_MS);
		}
		const logs = buildRecentLogsQuery({ from: T0, to: T0 + MIN }, "orders");
		expect(logs.params.app).toBe("orders");
		expect(logs.sql).toContain(`LIMIT ${INVESTIGATION_LIMITS.logs}`);
	});
});

describe("deltas and why", () => {
	it("orders changed rows by added latency and failures", () => {
		const before = new Map([
			["a", statOf(100, 0, { p50: 1, p95: 10, p99: 20 })],
			["b", statOf(100, 0, { p50: 1, p95: 10, p99: 20 })],
		]);
		const after = new Map([
			["a", statOf(100, 0, { p50: 1, p95: 50, p99: 90 })],
			["b", statOf(100, 50, { p50: 1, p95: 10, p99: 20 })],
			["c", statOf(5, 0, { p50: 1, p95: 1, p99: 1 })],
		]);
		const rows = changedRows(before, after);
		expect(rows.map((r) => r.name)).toEqual(["b", "a", "c"]);
		expect(rows[1].p95Delta).toBe(40);
		expect(rows[0].errorRateDelta).toBeCloseTo(0.5);
		expect(rows[2].isNew).toBe(true);
	});

	it("draws the baseline band from points before the start only", () => {
		const band = bandOf([1, 2, 3, 100].map((v, i) => ({ at: i, value: v })), 3)!;
		expect(band.expected).toBe(2);
		expect(band.low).toBeGreaterThanOrEqual(0);
		expect(bandOf([{ at: 0, value: 1 }], 5)).toBeNull();
	});

	const base: CauseInput = { red: null, endpoints: [], dependencies: [], errors: [], patterns: [], hosts: [], newInstances: 0, goneInstances: 0, changes: [] };

	it("ranks a release just before the start above an older setting change, and drops changes outside the hour", () => {
		const causes = rankCauses({
			...base,
			changes: [
				{ kind: "config", label: "old", at: 0, minutesBefore: 50, sameEntity: false },
				{ kind: "deploy", label: "v42", at: 0, minutesBefore: 2, sameEntity: true },
				{ kind: "flag", label: "too-old", at: 0, minutesBefore: 90, sameEntity: true },
				{ kind: "flag", label: "after", at: 0, minutesBefore: -10, sameEntity: true },
			],
		});
		expect(causes.map((c) => (c.kind === "change" ? c.change.label : c.kind))).toEqual(["v42", "old"]);
		expect(causes[0].strength).toBeGreaterThan(causes[1].strength);
	});

	it("weakens a change when the root's own numbers barely moved", () => {
		const change = { kind: "deploy" as const, label: "v1", at: 0, minutesBefore: 0, sameEntity: true };
		const flat = { requests: 10, perMinute: 1, errorRate: 0, p50: 1, p95: 100, p99: 1 };
		const [moved] = rankCauses({ ...base, changes: [change] });
		const [still] = rankCauses({ ...base, red: { before: flat, after: flat }, changes: [change] });
		expect(still.strength).toBeCloseTo(moved.strength * 0.7, 3);
	});

	it("keeps at most five causes", () => {
		const changes = Array.from({ length: 9 }, (_, i) => ({ kind: "config" as const, label: `c${i}`, at: 0, minutesBefore: i, sameEntity: false }));
		expect(rankCauses({ ...base, changes })).toHaveLength(INVESTIGATION_LIMITS.causes);
	});
});

describe("the root investigation", () => {
	it("assembles RED deltas, changes, dependencies, errors, logs, infrastructure and ranked causes from bounded reads", async () => {
		const { deps, calls } = fakeDeps();
		const { investigation } = await investigate(SCOPE, "pb1", "root", { canReadLogs: true }, deps);
		const inv = investigation as RootInvestigation;
		expect(db.problem.findFirst.mock.calls[0][0].where).toEqual({ id: "pb1", organisationId: "org", projectId: "proj", databaseConfigId: "cfg" });
		expect(inv.kind).toBe("root");
		expect(inv.service).toBe("orders");
		expect(inv.red!.before.perMinute).toBe(10);
		expect(inv.red!.after.perMinute).toBe(30);
		expect(inv.red!.after.errorRate).toBeCloseTo(0.2);
		expect(inv.red!.after.p95).toBe(900);
		expect(inv.charts!.p95.band).not.toBeNull();
		expect(inv.endpoints[0].name).toBe("POST /orders");
		expect(inv.dependencies[0]).toMatchObject({ kind: "database", target: "postgresql", name: "SELECT orders" });
		expect(inv.errors.find((e) => e.type === "PoolExhausted")).toMatchObject({ isNew: true, after: 60, traceId: "t4" });
		expect(inv.patterns[0]).toMatchObject({ isNew: true, after: 40 });
		expect(inv.logs[0].Body).toBe("pool exhausted");
		expect(inv.infra).toMatchObject({ newInstances: 1, goneInstances: 1, hosts: [{ entity: "host-1", cpu: 0.95, memory: 0.4 }] });
		// The release v42 is the service's own; the flag naming another service is left out.
		expect(inv.changes.map((c) => c.label)).toEqual(["v42", "code_security.scan.create"]);
		expect(inv.traces.slowest[0]).toMatchObject({ spanId: "s1", ms: 2400, error: false });
		expect(inv.traces.failing[0]).toMatchObject({ spanId: "s2", error: true });
		// Why: the release first, then the database that regressed, the endpoint, the older setting and the new log pattern.
		expect(inv.causes.map((c) => c.kind)).toEqual(["change", "dependency", "endpoint", "change", "log_pattern"]);
		expect(inv.causes[0]).toMatchObject({ kind: "change", change: { label: "v42", minutesBefore: 3, sameEntity: true } });
		expect(inv.causes[1]).toMatchObject({ kind: "dependency", row: { target: "postgresql" } });
		expect(inv.partial).toEqual([]);
		// Every trace read names the service; none spans more than the windows.
		for (const c of calls.filter((c) => c.kind === "traces")) expect(Object.values(c.params)).toContain("orders");
		expect(calls.length).toBeLessThanOrEqual(11);
	});

	it("leaves raw logs out for a caller who may not read logs, and reuses an answer for a minute", async () => {
		const { deps, traces, read } = fakeDeps();
		const { investigation } = await investigate(SCOPE, "pb1", "root", { canReadLogs: false }, deps);
		expect((investigation as RootInvestigation).logs).toEqual([]);
		expect((investigation as RootInvestigation).partial).toContain("logs_denied");
		expect(read).not.toHaveBeenCalled();
		const reads = traces.mock.calls.length;
		await investigate(SCOPE, "pb1", "root", { canReadLogs: false }, deps);
		expect(traces.mock.calls.length).toBe(reads);
	});

	it("names a part that failed and still shows the rest", async () => {
		const { deps } = fakeDeps();
		const failing = deps.traces as jest.Mock;
		const real = failing.getMockImplementation()!;
		failing.mockImplementation(async (id: string, q: { sql: string }) => (q.sql.includes("exception.type") ? Promise.reject(new Error("boom")) : real(id, q)));
		const { investigation } = await investigate(SCOPE, "pb1", "root", { canReadLogs: true }, deps);
		expect((investigation as RootInvestigation).partial).toEqual(["errors"]);
		expect((investigation as RootInvestigation).red).not.toBeNull();
	});

	it("refuses a problem of another organization, project or environment, and an event it does not have", async () => {
		const { deps } = fakeDeps();
		db.problem.findFirst.mockResolvedValueOnce(null);
		await expect(investigate({ ...SCOPE, organisationId: "other" }, "pb1", "root", { canReadLogs: true }, deps)).rejects.toMatchObject({ status: 404 });
		expect(db.problem.findFirst.mock.calls[0][0].where.organisationId).toBe("other");
		await expect(investigate(SCOPE, "pb1", "alert:nope", { canReadLogs: true }, deps)).rejects.toMatchObject({ status: 404, message: en.PROBLEM_INV_EVENT_NOT_FOUND });
		await expect(investigate(SCOPE, "pb1", "bogus", { canReadLogs: true }, deps)).rejects.toMatchObject({ status: 400 });
		await expect(investigate(SCOPE, "../x", "root", { canReadLogs: true }, deps)).rejects.toMatchObject({ status: 404 });
		expect(deps.traces).not.toHaveBeenCalled();
	});
});

describe("signal panels", () => {
	it("an anomaly: its series, the expected band and threshold from the finding, contributors and traces at the spike", async () => {
		const { deps } = fakeDeps();
		db.behaviorFinding.findFirst.mockResolvedValue({
			kind: "spike",
			category: "observability",
			signal: "latency_p95",
			entity: "orders",
			dimension: "",
			value: 900,
			evidence: { expected: 120, spread: 30, threshold: 500 },
			occurrences: 3,
			firstSeenAt: new Date(T0),
			lastSeenAt: new Date(T0),
		});
		const { investigation } = await investigate(SCOPE, "pb1", "anomaly:bf1", { canReadLogs: true }, deps);
		expect(db.behaviorFinding.findFirst.mock.calls[0][0].where).toEqual({ id: "bf1", databaseConfigId: "cfg" });
		expect(investigation).toMatchObject({ kind: "metric", metric: "latency_p95", expected: 120, observed: 900, threshold: 500, series: { band: { expected: 120, low: 90, high: 150 } } });
		if (investigation.kind !== "metric") throw new Error("kind");
		expect(investigation.series.points).toHaveLength(3);
		expect(investigation.endpoints[0].name).toBe("POST /orders");
		expect(investigation.traces.slowest).toHaveLength(1);
	});

	it("an error-rate jump: the service's error rate around it against its baseline", async () => {
		const { deps } = fakeDeps(T0 + 30 * MIN);
		const { investigation } = await investigate(SCOPE, "pb1", "error_jump:orders", { canReadLogs: true }, deps);
		if (investigation.kind !== "metric") throw new Error("kind");
		expect(investigation.metric).toBe("error_rate");
		expect(investigation.observed).toBe(0.2);
		expect(investigation.threshold).toBeGreaterThanOrEqual(0.05);
	});

	it("an alert: its rule, condition and window, attributes without secrets, its page only when Engineering owns it", async () => {
		const { deps } = fakeDeps();
		db.alertEvent.findFirst.mockResolvedValue({
			kind: "span.health",
			status: "firing",
			value: 0.2,
			occurrences: 4,
			firedAt: new Date(T0 + 5 * MIN),
			lastSeenAt: new Date(T0 + 20 * MIN),
			resolvedAt: null,
			ruleId: "r1",
			attributes: { service: "orders", apiKey: "placeholder", threshold: 0.05, nested: { a: 1 } },
			link: "/alerts",
		});
		db.alertRule.findFirst.mockResolvedValue({ name: "Orders 5xx", type: "span.health", params: { threshold: 0.05, window: "5m", token: "x" } });
		const { investigation } = await investigate(SCOPE, "pb1", "alert:al1", { canReadLogs: true }, deps);
		expect(db.alertEvent.findFirst.mock.calls[0][0].where).toMatchObject({ id: "al1", organisationId: "org" });
		expect(db.alertRule.findFirst.mock.calls[0][0].where).toEqual({ id: "r1", organisationId: "org", projectId: "proj" });
		if (investigation.kind !== "alert") throw new Error("kind");
		expect(investigation.alert!.rule!.condition).toEqual([
			{ key: "threshold", value: "0.05" },
			{ key: "window", value: "5m" },
		]);
		expect(investigation.alert!.attributes.map((a) => a.key)).toEqual(["service", "threshold"]);
		expect(investigation.alert!.link).toBe("/alerts");
		expect(investigation.service).toBe("orders");
	});

	it("a security alert or detection: a short read-only summary, no link, no telemetry read", async () => {
		const { deps } = fakeDeps();
		db.alertEvent.findFirst.mockResolvedValue({ kind: "rasp.blocked", status: "firing", value: null, occurrences: 7, firedAt: new Date(T0), lastSeenAt: new Date(T0 + MIN), resolvedAt: null, ruleId: null, attributes: { app: "orders" }, link: "/detections" });
		const alert = await investigate(SCOPE, "pb1", "alert:al1", { canReadLogs: true }, deps);
		expect(alert.investigation).toEqual(expect.objectContaining({ kind: "elsewhere", count: 7, service: "orders" }));
		expect(JSON.stringify(alert.investigation)).not.toContain("/detections");
		db.behaviorFinding.findFirst.mockResolvedValue({ entity: "orders", occurrences: 2, firstSeenAt: new Date(T0), lastSeenAt: new Date(T0 + MIN) });
		const detection = await investigate(SCOPE, "pb1", "detection:bf9", { canReadLogs: true }, deps);
		expect(detection.investigation).toMatchObject({ kind: "elsewhere", count: 2, service: "orders", signal: { title: "Virtual patch seen" } });
		expect(deps.traces).not.toHaveBeenCalled();
	});

	it("knows which links stay in Engineering and which records are Security's", () => {
		expect(engineeringLink("/alerts")).toBe("/alerts");
		expect(engineeringLink("/telemetry/behavior?finding=1")).toBe("/telemetry/behavior?finding=1");
		expect(engineeringLink("/detections")).toBeNull();
		expect(engineeringLink("/analyst/findings?finding=1")).toBeNull();
		expect(engineeringLink("//evil.example")).toBeNull();
		expect(engineeringLink("https://evil.example")).toBeNull();
		expect(ownedElsewhere("waf.blocked", "/alerts")).toBe(true);
		expect(ownedElsewhere("span.health", "/detections")).toBe(true);
		expect(ownedElsewhere("span.health", "/alerts")).toBe(false);
		expect(scalarEntries({ passphrase: "x", Authorization: "y", ok: 1 })).toEqual([{ key: "ok", value: "1" }]);
	});
});
