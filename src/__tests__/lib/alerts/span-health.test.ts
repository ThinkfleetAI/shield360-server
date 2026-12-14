/**
 * @jest-environment node
 *
 * SHIELD: windowed span-health rules — params are checked, the SQL binds
 * every value a person typed (nothing they typed is ever query text), an
 * ungrouped rule fires and resolves like any threshold rule, a grouped rule
 * holds one alert per group, and the fast cadence never overlaps itself,
 * never evaluates a rule twice across workers, stops at its time budget, and
 * leaves the other rule types to the five-minute job.
 */
const { createAlertsDb } = require("../../fixtures/alerts-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { buildSpanHealthQuery, healthRows, parseSpanHealthParams, SPAN_HEALTH_DEFAULTS, type HealthRow, type SpanHealthParams } from "@/lib/alerts/span-rules/health";
import { evaluateRule, formatHealthValue, isDue, runRuleEvaluation } from "@/lib/alerts/rules/evaluate";
import { fastSchedule, isFastDue, resetFastEvaluation, runFastRuleEvaluation, DEFAULT_FAST_SCHEDULE, FAST_RULE_TYPES } from "@/lib/alerts/rules/fast";
import { parseRuleInput } from "@/lib/alerts/rules/types";
import { alertRuleTemplates } from "@/lib/alerts/rules/templates";
import type { MetricSources } from "@/lib/alerts/rules/metrics";

const ORG = "org_a";
const NOW = new Date("2026-10-22T12:00:00Z");
const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);

let db: any;

const params = (over: Partial<SpanHealthParams> = {}): SpanHealthParams => ({ ...SPAN_HEALTH_DEFAULTS, groupBy: [], conditions: [], ...over });

function ruleRow(over: Record<string, unknown> = {}): any {
	const row = {
		id: `rule_${db.alertRule.rows.length + 1}`,
		organisationId: ORG,
		projectId: "proj_a",
		databaseConfigId: "cfg_a",
		name: "Errors",
		type: "span_health",
		params: params({ threshold: 0.2, minSamples: 10 }),
		severity: "warning",
		enabled: true,
		channelIds: ["chn_a"],
		cooldownMinutes: 10,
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

function healthSource(readings: HealthRow[][] | (() => Promise<HealthRow[]>)): MetricSources {
	const spanHealth = typeof readings === "function" ? jest.fn(readings) : jest.fn(async () => readings.shift() ?? []);
	return { spanHealth } as unknown as MetricSources;
}

beforeEach(() => {
	db = mockHolder.db = createAlertsDb();
	resetFastEvaluation();
	db.project.rows.push({ id: "proj_a", organisationId: ORG, name: "A" });
	db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a" });
	db.alertChannel.rows.push({ id: "chn_a", organisationId: ORG, type: "webhook", enabled: true, config: {}, secret: null });
});

describe("params", () => {
	it("accepts the defaults and every template", () => {
		expect(parseSpanHealthParams({ ...SPAN_HEALTH_DEFAULTS }, {})[0]).toBeNull();
		for (const t of alertRuleTemplates()) {
			const [err] = parseRuleInput({ name: t.name, type: t.type, params: t.params, severity: t.severity, cooldownMinutes: t.cooldownMinutes });
			expect([t.id, err]).toEqual([t.id, null]);
		}
	});

	it.each([
		["an unknown metric", { metric: "drop_table" }],
		["an unknown operator", { operator: "eq" }],
		["an error rate over 1", { metric: "error_rate", threshold: 1.5 }],
		["a negative threshold", { metric: "cost", threshold: -1 }],
		["a window under 30 seconds", { windowSec: 10 }],
		["a window over an hour", { windowSec: 3601 }],
		["a fractional window", { windowSec: 60.5 }],
		["negative minimum samples", { minSamples: -1 }],
		["a sensitive filter", { conditions: [{ field: "gen_ai.prompt", op: "exists" }] }],
		["a numeric group", { groupBy: ["cost"] }],
	])("refuses %s", (_label, over) => {
		expect(parseSpanHealthParams({ ...SPAN_HEALTH_DEFAULTS, ...over }, {})[0]).toBeTruthy();
	});
});

describe("SQL", () => {
	const nasty = "x' OR 1=1; DROP TABLE otel_traces; --";

	it("binds every value a person typed", () => {
		const p = params({
			metric: "cost",
			threshold: 25,
			windowSec: 120,
			minSamples: 5,
			groupBy: ["model", "gen_ai.tool.name"],
			conditions: [
				{ field: "service", op: "in", values: [nasty, "API"] },
				{ field: "gen_ai.tool.name", op: "contains", values: [nasty] },
				{ field: "cost", op: "gte", values: ["0.5"] },
				{ field: "http.route", op: "not_in", values: ["/health"] },
				{ field: "status", op: "exists", values: [] },
			],
		});
		const { sql, params: bound } = buildSpanHealthQuery(p, "shield360_t_a.otel_traces", NOW);
		expect(sql).not.toContain("DROP");
		expect(sql).not.toContain("OR 1=1");
		expect(sql).not.toContain("gen_ai.tool.name");
		expect(sql).not.toContain("http.route");
		expect(sql).not.toContain("/health");
		expect(sql).not.toContain("0.5");
		expect(Object.values(bound)).toEqual(
			expect.arrayContaining([NOW.getTime(), NOW.getTime() - 120_000, [nasty.toLowerCase(), "api"], nasty, 0.5, "gen_ai.tool.name", "http.route", 5])
		);
		// Every placeholder is a typed parameter that was bound.
		const placeholders = Array.from(sql.matchAll(/\{(p\d+):([A-Za-z0-9()]+)\}/g)).map((m) => m[1]);
		expect(placeholders.length).toBeGreaterThan(0);
		for (const name of placeholders) expect(bound).toHaveProperty(name);
		// No quote in the query that the builder did not write itself.
		expect(sql.match(/'/g)!.length % 2).toBe(0);
		expect(sql).toContain("FROM shield360_t_a.otel_traces");
		expect(sql).toContain("GROUP BY g0, g1");
		expect(sql).toMatch(/HAVING samples >= \{p\d+:UInt64\}/);
		expect(sql).toContain("ORDER BY value DESC");
	});

	it("reads lowest first for a below-threshold rule, and every row when minimum samples is 0", () => {
		const { sql } = buildSpanHealthQuery(params({ metric: "request_count", operator: "lt", minSamples: 0 }), "t", NOW);
		expect(sql).toContain("ORDER BY value ASC");
		expect(sql).not.toContain("HAVING");
		expect(sql).not.toContain("GROUP BY");
	});

	it("makes rows safe", () => {
		const rows = healthRows(params({ groupBy: ["model"] }), [{ g0: "gpt-4o", samples: "12", value: "0.5" }, { g0: null, samples: 3, value: "NaN" }]);
		expect(rows).toEqual([
			{ group: { model: "gpt-4o" }, samples: 12, value: 0.5 },
			{ group: { model: "" }, samples: 3, value: 0 },
		]);
		expect(healthRows(params(), "nope")).toEqual([]);
	});

	it("formats each metric in its unit", () => {
		expect(formatHealthValue("error_rate", 0.256)).toBe("25.6%");
		expect(formatHealthValue("p95_latency_ms", 31234.4)).toBe("31,234 ms");
		expect(formatHealthValue("cost", 25)).toBe("$25.00");
		expect(formatHealthValue("total_tokens", 1200000)).toBe("1,200,000");
	});
});

describe("evaluation", () => {
	it("fires and resolves an ungrouped rule like any threshold rule", async () => {
		const rule = ruleRow();
		const sources = healthSource([[{ group: {}, samples: 50, value: 0.4 }], [{ group: {}, samples: 50, value: 0.4 }], [{ group: {}, samples: 50, value: 0.05 }]]);
		expect(await evaluateRule(rule, sources, NOW)).toBe("fired");
		expect(db.alertEvent.rows[0]).toMatchObject({ kind: "span.health", openKey: `rule:${rule.id}`, value: 0.4 });
		expect(db.alertEvent.rows[0].title).toContain("40%");
		expect(db.alertDelivery.rows).toHaveLength(1);
		expect(await evaluateRule(rule, sources, at(15))).toBe("firing");
		expect(await evaluateRule(rule, sources, at(30))).toBe("resolved");
		expect(db.alertDelivery.rows.map((d: any) => d.action)).toEqual(["fire", "resolve"]);
	});

	it("does not fire without enough samples (no row)", async () => {
		const rule = ruleRow();
		expect(await evaluateRule(rule, healthSource([[]]), NOW)).toBe("clear");
		expect(db.alertEvent.rows).toHaveLength(0);
	});

	it("holds one alert per breaching group, and resolves a group that clears", async () => {
		const rule = ruleRow({ params: params({ threshold: 0.2, groupBy: ["service"] }) });
		const sources = healthSource([
			[
				{ group: { service: "api" }, samples: 30, value: 0.5 },
				{ group: { service: "web" }, samples: 30, value: 0.3 },
				{ group: { service: "jobs" }, samples: 30, value: 0.1 },
			],
			[{ group: { service: "api" }, samples: 30, value: 0.6 }],
		]);
		expect(await evaluateRule(rule, sources, NOW)).toBe("fired");
		expect(db.alertEvent.rows).toHaveLength(2);
		expect(new Set(db.alertEvent.rows.map((a: any) => a.attributes.service))).toEqual(new Set(["api", "web"]));
		expect(db.alertDelivery.rows).toHaveLength(2);

		// Within the cooldown: api still firing is counted, not sent again; web resolves.
		await evaluateRule(rule, sources, at(15));
		const api = db.alertEvent.rows.find((a: any) => a.attributes.service === "api");
		const web = db.alertEvent.rows.find((a: any) => a.attributes.service === "web");
		expect(api.status).toBe("firing");
		expect(api.occurrences).toBe(2);
		expect(web.status).toBe("resolved");
		expect(db.alertDelivery.rows.filter((d: any) => d.action === "fire")).toHaveLength(2);
		expect(db.alertDelivery.rows.filter((d: any) => d.action === "resolve")).toHaveLength(1);
	});

	it("is skipped by the five-minute job and read by the fast one", async () => {
		const rule = ruleRow();
		expect(isDue(rule, NOW)).toBe(false);
		const sources = healthSource([[{ group: {}, samples: 50, value: 0.4 }]]);
		const slow = await runRuleEvaluation(sources, { now: NOW });
		expect(slow.evaluated).toBe(0);
		// SHIELD: application logs — windowed log rules are fast too.
		expect(FAST_RULE_TYPES).toEqual(["span_health", "log_health", "infra_metric", "log_metric"]);
		const fast = await runFastRuleEvaluation(sources, { now: () => NOW });
		expect(fast.evaluated).toBe(1);
		expect(fast.outcomes).toEqual({ fired: 1 });
	});
});

describe("the fast cadence", () => {
	it("reads a rule at most once every five seconds", () => {
		expect(isFastDue({ lastEvaluatedAt: null }, NOW)).toBe(true);
		expect(isFastDue({ lastEvaluatedAt: at(-4) }, NOW)).toBe(false);
		expect(isFastDue({ lastEvaluatedAt: at(-15) }, NOW)).toBe(true);
	});

	it("skips a tick while the last run is still going", async () => {
		ruleRow();
		let release!: () => void;
		const gate = new Promise<void>((resolve) => (release = resolve));
		const sources = healthSource(async () => {
			await gate;
			return [];
		});
		const first = runFastRuleEvaluation(sources, { now: () => NOW });
		await new Promise((r) => setImmediate(r));
		const second = await runFastRuleEvaluation(sources, { now: () => NOW });
		expect(second.skipped).toBe("busy");
		release();
		expect((await first).evaluated).toBe(1);
		// Once it finished, the next tick runs.
		const third = await runFastRuleEvaluation(sources, { now: () => at(15) });
		expect(third.skipped).toBeUndefined();
	});

	it("never evaluates a rule twice when two workers tick together", async () => {
		for (let i = 0; i < 6; i++) ruleRow();
		const calls: string[] = [];
		const slowSource = (): MetricSources =>
			({
				spanHealth: jest.fn(async (tenant: string) => {
					calls.push(tenant);
					await new Promise((r) => setTimeout(r, 2));
					return [];
				}),
			}) as unknown as MetricSources;
		// Two copies of the module: two processes, each with its own overlap guard.
		let workerA!: typeof import("@/lib/alerts/rules/fast");
		let workerB!: typeof import("@/lib/alerts/rules/fast");
		jest.isolateModules(() => {
			workerA = require("@/lib/alerts/rules/fast");
		});
		jest.isolateModules(() => {
			workerB = require("@/lib/alerts/rules/fast");
		});
		const [a, b] = await Promise.all([
			workerA.runFastRuleEvaluation(slowSource(), { now: () => NOW }),
			workerB.runFastRuleEvaluation(slowSource(), { now: () => NOW }),
		]);
		expect(a.evaluated + b.evaluated).toBe(6);
		expect(calls).toHaveLength(6);
	});

	it("stops claiming rules once its time budget is spent", async () => {
		for (let i = 0; i < 5; i++) ruleRow();
		let t = NOW.getTime();
		const clock = () => new Date((t += 4_000));
		const summary = await runFastRuleEvaluation(healthSource(async () => []), { now: clock, budgetMs: 10_000 });
		expect(summary.stoppedEarly).toBe(true);
		expect(summary.evaluated).toBeLessThan(5);
		expect(db.alertRule.rows.filter((r: any) => r.lastEvaluatedAt === null).length).toBe(5 - summary.evaluated);
	});

	it("records a failed read on the rule and carries on", async () => {
		ruleRow();
		ruleRow();
		const sources = healthSource(async () => {
			throw new Error("ClickHouse timeout");
		});
		const summary = await runFastRuleEvaluation(sources, { now: () => NOW });
		expect(summary.outcomes).toEqual({ error: 2 });
		expect(db.alertRule.rows.every((r: any) => r.lastError)).toBe(true);
	});

	it("takes its schedule from ALERTS_FAST_EVALUATE_SCHEDULE", () => {
		expect(fastSchedule({})).toBe(DEFAULT_FAST_SCHEDULE);
		expect(fastSchedule({ ALERTS_FAST_EVALUATE_SCHEDULE: "*/30 * * * * *" })).toBe("*/30 * * * * *");
		expect(fastSchedule({ ALERTS_FAST_EVALUATE_SCHEDULE: "off" })).toBeNull();
		expect(fastSchedule({ ALERTS_FAST_EVALUATE_SCHEDULE: "every so often" })).toBe(DEFAULT_FAST_SCHEDULE);
	});
});
