/**
 * @jest-environment node
 *
 * SHIELD: service level objectives — reading an SLO against a simulated trace
 * table: the hours are filled a week at a time (newest first) and then only
 * the new hours, each ClickHouse read bounded; the window's edges; the budget
 * and burn rates that come out; uptime SLOs from the monitor's checks; and
 * the burn-rate rule firing on a fast burn and resolving once it stops.
 */
const { createAlertsDb, model } = require("../../fixtures/alerts-db");

const mockHolder: { db: any; reader: any } = { db: null, reader: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({ currentPrincipal: jest.fn(), allows: jest.fn(() => true) }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/slo/read", () => ({
	...jest.requireActual("@/lib/slo/read"),
	traceReader: () => (q: any) => mockHolder.reader(q),
}));

import { buildPoints, listSlos, refreshSlo, sloDetail, suggestSlo } from "@/lib/slo/store";
import { evaluateRule } from "@/lib/alerts/rules/evaluate";
import { FILL_MAX_MS } from "@/lib/slo/sql";
import type { AlertScope } from "@/lib/alerts/scope";
import type { MetricSources } from "@/lib/alerts/rules/metrics";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = new Date("2026-11-09T12:30:00Z");
let db: any;

/** A trace table: `perMinute` requests a minute, of which `badShare(t)` are bad. */
function traffic(badShare: (minuteMs: number) => number, perMinute = 100) {
	const reads: { kind: "hours" | "windows"; from: number; to: number }[] = [];
	const sum = (from: number, to: number) => {
		let good = 0;
		let total = 0;
		for (let t = Math.ceil(from / MIN) * MIN; t < to; t += MIN) {
			total += perMinute;
			good += perMinute * (1 - badShare(t));
		}
		return { good, total };
	};
	const reader = async (q: { sql: string; params: Record<string, unknown> }) => {
		const times = Object.values(q.params).filter((v): v is number => typeof v === "number" && v > 1e12);
		if (q.sql.includes("GROUP BY hour")) {
			const [from, to] = times;
			reads.push({ kind: "hours", from, to });
			const rows = [];
			for (let h = from; h < to; h += HOUR) {
				const c = sum(h, h + HOUR);
				rows.push({ hour: String(h), total: String(c.total), good: String(c.good) });
			}
			return rows;
		}
		if (q.sql.includes("countIf(Timestamp >=")) {
			const until = times[times.length - 1];
			const starts = times.slice(0, -2);
			reads.push({ kind: "windows", from: times[times.length - 2], to: until });
			const row: Record<string, number> = {};
			starts.forEach((s, i) => {
				const c = sum(s, until);
				row[`t${i}`] = c.total;
				row[`g${i}`] = c.good;
			});
			return [row];
		}
		throw new Error(`unexpected query ${q.sql}`);
	};
	return { reader, reads };
}

const scope = (over: Partial<AlertScope> = {}): AlertScope => ({ organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", userId: "u1", canManage: true, ...over });

function slo(over: Record<string, unknown> = {}) {
	const row = {
		id: `slo_${db.serviceLevelObjective.rows.length + 1}`,
		organisationId: "org_a",
		projectId: "proj_a",
		databaseConfigId: "cfg_a",
		name: "Checkout availability",
		description: "",
		service: "checkout",
		indicator: "availability",
		latencyThresholdMs: null,
		uptimeMonitorId: null,
		target: 99.9,
		windowDays: 28,
		filledFrom: null,
		filledThrough: null,
		snapshot: null,
		refreshedAt: null,
		lastError: null,
		createdAt: new Date("2026-10-01T00:00:00Z"),
		...over,
	};
	db.serviceLevelObjective.rows.push(row);
	return row;
}

beforeEach(() => {
	db = mockHolder.db = createAlertsDb();
	db.serviceLevelObjective = model("serviceLevelObjective", { prefix: "slo" });
	db.sloHour = model("sloHour", { prefix: "h", unique: [["sloId", "hour"]] });
	db.$transaction = async (ops: Promise<unknown>[]) => Promise.all(ops);
	db.project.rows.push({ id: "proj_a", organisationId: "org_a", name: "A" }, { id: "proj_b", organisationId: "org_b", name: "B" });
	db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a" }, { id: "cfg_a2", projectId: "proj_a" }, { id: "cfg_b", projectId: "proj_b" });
});

describe("reading an SLO", () => {
	it("fills the window a week at a time, newest first, and then only new hours", async () => {
		const t = traffic(() => 0.0005);
		mockHolder.reader = t.reader;
		let row: any = slo();
		const passes: { complete: boolean; reads: number }[] = [];
		for (let i = 0; i < 5; i++) {
			const before = t.reads.length;
			const { row: next, computed } = await refreshSlo(row as any, { now: new Date(NOW.getTime() + i * 5 * MIN) });
			row = next;
			const reads = t.reads.slice(before);
			for (const r of reads) expect(r.to - r.from).toBeLessThanOrEqual(r.kind === "hours" ? FILL_MAX_MS : 12 * HOUR);
			passes.push({ complete: computed.snapshot.complete, reads: reads.filter((r) => r.kind === "hours").length });
		}
		// 28 days: the newest week, then three more weeks back, then the window is held.
		expect(passes.map((p) => p.complete)).toEqual([false, false, false, true, true]);
		expect(passes.every((p) => p.reads <= 2)).toBe(true);
		const first = t.reads.find((r) => r.kind === "hours")!;
		expect(first.to).toBe(Date.parse("2026-11-09T12:00:00Z"));
		expect(first.to - first.from).toBe(FILL_MAX_MS);
		// Once held, a pass re-reads only the last few hours.
		const lastHours = t.reads.filter((r) => r.kind === "hours").pop()!;
		expect(lastHours.to - lastHours.from).toBeLessThanOrEqual(3 * HOUR);
		const snap = (row as any).snapshot;
		expect(snap.status).toBe("healthy");
		expect(snap.budgetRemaining).toBeCloseTo(0.5, 6);
		expect(snap.burnRate).toBeCloseTo(0.5, 6);
		expect(snap.sli).toBeCloseTo(0.9995, 9);
		// Nothing older than the window (and a day of slack) is kept.
		const oldest = Math.min(...db.sloHour.rows.map((h: any) => h.hour.getTime()));
		expect(oldest).toBeGreaterThanOrEqual(Date.parse("2026-10-12T12:00:00Z") - DAY);
	});

	it("counts the window from its first whole hour to now, current hour included", async () => {
		const start = Date.parse("2026-10-12T12:00:00Z");
		// Only the window's first hour and the current partial hour have errors.
		const t = traffic((m) => (m >= start && m < start + HOUR ? 0.5 : m >= Date.parse("2026-11-09T12:00:00Z") ? 0.1 : 0));
		mockHolder.reader = t.reader;
		let row: any = slo();
		for (let i = 0; i < 4; i++) row = (await refreshSlo(row, { now: NOW })).row;
		const snap = row.snapshot;
		const total = 28 * 24 * 60 * 100 + 30 * 100;
		const bad = 60 * 50 + 30 * 10;
		expect(snap.total).toBe(total);
		expect(snap.total - snap.good).toBeCloseTo(bad, 6);
		// An hour before the window does not count.
		const before = traffic((m) => (m >= start - HOUR && m < start ? 1 : 0));
		mockHolder.reader = before.reader;
		let other: any = slo();
		for (let i = 0; i < 4; i++) other = (await refreshSlo(other, { now: NOW })).row;
		expect(other.snapshot.good).toBe(other.snapshot.total);
	});

	it("pages on a fast burn while it lasts, and lists the SLO as at risk", async () => {
		const incident = NOW.getTime() - 10 * MIN;
		const t = traffic((m) => (m >= incident ? 0.5 : 0));
		mockHolder.reader = t.reader;
		slo();
		const list = await listSlos(scope(), {}, { now: NOW });
		const snap = list.items[0].snapshot!;
		expect(snap.tiers[0]).toMatchObject({ id: "page_fast", firing: true });
		expect(snap.tiers[0].shortBurn).toBeCloseTo(500, 6);
		expect(snap.tiers[0].longBurn).toBeCloseTo((10 * 50) / (60 * 100) / 0.001, 6);
		expect(snap.status).toBe("at_risk");
	});

	it("reads an uptime SLO from the monitor's checks and days, in its own project only", async () => {
		db.uptimeMonitor.rows.push({ id: "mon_a", organisationId: "org_a", projectId: "proj_a", name: "Home", service: "web" });
		for (let i = 0; i < 60; i++) db.uptimeCheck.rows.push({ id: `c${i}`, monitorId: "mon_a", organisationId: "org_a", checkedAt: new Date(NOW.getTime() - i * MIN), ok: i >= 3 });
		db.uptimeDay.rows.push({ monitorId: "mon_a", organisationId: "org_a", day: new Date("2026-11-09T00:00:00Z"), checks: 1000, failures: 3 });
		const row: any = slo({ indicator: "uptime", uptimeMonitorId: "mon_a", service: "web" });
		const { computed } = await refreshSlo(row, { now: NOW });
		expect(computed.snapshot.sli).toBeCloseTo(0.997, 9);
		expect(computed.snapshot.tiers[0].shortBurn).toBeCloseTo((3 / 6) / 0.001, 6);
		// A monitor of another project is not read.
		db.uptimeMonitor.rows[0].projectId = "proj_b";
		await expect(refreshSlo(row, { now: NOW })).rejects.toMatchObject({ status: 409 });
		expect(db.serviceLevelObjective.rows[0].lastError).toBeTruthy();
	});

	it("draws the budget burn-down against the whole window", () => {
		const points = buildPoints(
			[
				{ at: 0, good: 999, total: 1000 },
				{ at: 1, good: 1000, total: 1000 },
				{ at: 2, good: 998, total: 1000 },
			],
			99.9,
			3000
		);
		const left = points.map((p) => p.budgetRemaining!);
		expect(left[0]).toBeCloseTo(2 / 3, 9);
		expect(left[1]).toBeCloseTo(2 / 3, 9);
		expect(left[2]).toBeCloseTo(0, 9);
		expect(points[0].sli).toBeCloseTo(0.999, 9);
	});

	it("suggests from the last day of requests when the rollups are off", async () => {
		mockHolder.reader = traffic(() => 0.0004).reader;
		const s = await suggestSlo(scope(), new URLSearchParams({ service: "checkout", indicator: "availability" }), { now: NOW });
		expect(s).toMatchObject({ basis: "requests_24h", suggestedTarget: 99.95 });
		expect(s.observed).toBeCloseTo(0.9996, 9);
		await expect(suggestSlo(scope(), new URLSearchParams({ service: "checkout", indicator: "latency", latencyThresholdMs: "0" }), { now: NOW })).rejects.toMatchObject({ status: 400 });
	});
});

describe("burn-rate rules", () => {
	function rule(over: Record<string, unknown> = {}) {
		const row = {
			id: `rule_${db.alertRule.rows.length + 1}`,
			organisationId: "org_a",
			projectId: "proj_a",
			databaseConfigId: "cfg_a",
			name: "Checkout fast burn",
			type: "slo_burn_rate",
			params: { sloId: "slo_1", alertOn: ["page"] },
			severity: "critical",
			enabled: true,
			channelIds: [],
			cooldownMinutes: 60,
			quietHours: null,
			lastEvaluatedAt: null,
			lastNotifiedAt: null,
			state: {},
			fireAfter: 1,
			resolveAfter: 1,
			breachStreak: 0,
			clearStreak: 0,
			flapThreshold: null,
			flapWindowMinutes: 60,
			transitions: [],
			flapping: false,
			flappingSince: null,
			escalationChannelIds: [],
			...over,
		};
		db.alertRule.rows.push(row);
		return row;
	}
	const sources = {} as MetricSources;
	const incident = (m: number) => (m >= NOW.getTime() - 3 * MIN && m < NOW.getTime() - MIN ? 0.5 : 0);

	it("fires on a fast burn and resolves once the short window recovers", async () => {
		// Two minutes at 50% errors: 100 bad requests, 16.7x over the hour, 200x over 5 minutes.
		// Not enough for the 6-hour page tier (216) or the ticket tier (432 over 3 days).
		mockHolder.reader = traffic(incident).reader;
		slo();
		const r = rule();
		expect(await evaluateRule(r as any, sources, NOW)).toBe("fired");
		const alert = db.alertEvent.rows[0];
		expect(alert).toMatchObject({ kind: "slo.burn_rate", status: "firing", ruleId: r.id, link: "/telemetry/slos/slo_1" });
		expect(alert.attributes).toMatchObject({ sloId: "slo_1", service: "checkout", tier: "page_fast" });
		expect(alert.title).toContain("Checkout availability");

		// 10 minutes later the 5-minute window is clean: resolved.
		const later = new Date(NOW.getTime() + 10 * MIN);
		expect(await evaluateRule({ ...db.alertRule.rows[0] } as any, sources, later)).toBe("resolved");
		expect(db.alertEvent.rows[0].status).toBe("resolved");

		const detail = await sloDetail(scope(), "slo_1", { now: later });
		expect(detail.alerts.map((a) => a.id)).toEqual([alert.id]);
		expect(detail.rules.map((x) => x.alertOn)).toEqual([["page"]]);
	});

	it("does not page a ticket-only rule, and refuses an SLO from another environment", async () => {
		mockHolder.reader = traffic(incident).reader;
		slo();
		expect(await evaluateRule(rule({ params: { sloId: "slo_1", alertOn: ["ticket"] } }) as any, sources, NOW)).toBe("clear");
		slo({ databaseConfigId: "cfg_a2" });
		expect(await evaluateRule(rule({ params: { sloId: "slo_2", alertOn: ["page"] } }) as any, sources, NOW)).toBe("error");
		expect(db.alertRule.rows[1].lastError).toBeTruthy();
	});
});
