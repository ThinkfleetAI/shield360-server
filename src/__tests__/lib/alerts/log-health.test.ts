/**
 * @jest-environment node
 *
 * SHIELD: application logs — windowed log rules (log_health). Params are
 * checked (no sensitive or personal attribute, the body searched never
 * grouped, severities are the six OpenTelemetry levels), the SQL binds every
 * value a person typed, and the rule fires, groups and resolves on the fast
 * cadence like a span-health rule, through the same channels.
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

import {
	buildLogHealthQuery,
	formatLogHealthValue,
	isLogRuleField,
	parseLogHealthParams,
	LOG_HEALTH_DEFAULTS,
	type LogHealthParams,
} from "@/lib/alerts/log-rules/health";
import { evaluateRule } from "@/lib/alerts/rules/evaluate";
import { resetFastEvaluation, runFastRuleEvaluation } from "@/lib/alerts/rules/fast";
import { parseRuleInput, RULE_TYPE_DEFINITIONS, isSpanRuleType } from "@/lib/alerts/rules/types";
import { alertRuleTemplates } from "@/lib/alerts/rules/templates";
import { alertKinds } from "@/lib/alerts/kinds";
import type { HealthRow } from "@/lib/alerts/span-rules/health";
import type { MetricSources } from "@/lib/alerts/rules/metrics";

const ORG = "org_a";
const NOW = new Date("2026-10-29T12:00:00Z");
const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);

let db: any;

const params = (over: Partial<LogHealthParams> = {}): LogHealthParams => ({ ...LOG_HEALTH_DEFAULTS, groupBy: [], conditions: [], ...over });

function ruleRow(over: Record<string, unknown> = {}): any {
	const row = {
		id: `rule_${db.alertRule.rows.length + 1}`,
		organisationId: ORG,
		projectId: "proj_a",
		databaseConfigId: "cfg_a",
		name: "Log errors",
		type: "log_health",
		params: params({ threshold: 0.1, minSamples: 10 }),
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

function logSource(readings: HealthRow[][]): MetricSources & { logHealth: jest.Mock } {
	const logHealth = jest.fn(async () => readings.shift() ?? []);
	return { logHealth } as unknown as MetricSources & { logHealth: jest.Mock };
}

beforeEach(() => {
	db = mockHolder.db = createAlertsDb();
	resetFastEvaluation();
	db.project.rows.push({ id: "proj_a", organisationId: ORG, name: "A" });
	db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a" });
	db.alertChannel.rows.push({ id: "chn_a", organisationId: ORG, type: "webhook", enabled: true, config: {}, secret: null });
});

describe("log rule params", () => {
	it("accepts the defaults and every template", () => {
		expect(parseLogHealthParams({ ...LOG_HEALTH_DEFAULTS }, {})[0]).toBeNull();
		const templates = alertRuleTemplates().filter((t) => t.type === "log_health");
		expect(templates.map((t) => t.id)).toEqual(["log_error_rate", "log_errors", "log_text"]);
		for (const t of templates) expect(parseLogHealthParams(t.params as Record<string, unknown>, {})[0]).toBeNull();
	});

	it("is a fast rule raising log.health, sharing the span rules' cooldown and limit", () => {
		expect(RULE_TYPE_DEFINITIONS.log_health).toMatchObject({ kind: "log.health", cadence: "fast" });
		expect(isSpanRuleType("log_health")).toBe(true);
		expect(alertKinds().some((k) => k.kind === "log.health" && k.source === "rule")).toBe(true);
		const [err, input] = parseRuleInput({ name: "Log errors", type: "log_health", cooldownMinutes: 1, params: { metric: "error_log_count", threshold: 5 } });
		expect(err).toBeNull();
		expect(input?.params).toMatchObject({ metric: "error_log_count", threshold: 5, windowSec: 300 });
	});

	it.each([
		["an unknown metric", { metric: "p95_latency_ms" }],
		["a rate above 1", { metric: "error_log_rate", threshold: 1.5 }],
		["a window under 30 seconds", { windowSec: 10 }],
		["a severity that is not a level", { conditions: [{ field: "severity", op: "eq", values: ["loud"] }] }],
		["comparing the whole body", { conditions: [{ field: "body", op: "eq", values: ["x"] }] }],
		["at least on a field other than severity", { conditions: [{ field: "service", op: "gte", values: ["api"] }] }],
		["a sensitive attribute", { conditions: [{ field: "http.request.header.authorization", op: "exists" }] }],
		["a personal attribute", { conditions: [{ field: "user.email", op: "eq", values: ["a@b.c"] }] }],
		["grouping by the body", { groupBy: ["body"] }],
		["grouping by a personal attribute", { groupBy: ["user.id"] }],
	])("refuses %s", (_label, over) => {
		expect(parseLogHealthParams({ ...LOG_HEALTH_DEFAULTS, ...over }, {})[0]).toBeTruthy();
	});

	it("allows a personal attribute only when the deployment lists it", () => {
		expect(isLogRuleField("user.id", {})).toBe(false);
		expect(isLogRuleField("user.id", { SHIELD360_SIGNAL_ATTRIBUTES: "user.id" })).toBe(true);
		expect(isLogRuleField("exception.type", {})).toBe(true);
	});

	it("lower-cases severities and keeps a body search", () => {
		const [err, p] = parseLogHealthParams(
			{ ...LOG_HEALTH_DEFAULTS, conditions: [{ field: "severity", op: "gte", values: ["WARN"] }, { field: "body", op: "contains", values: ["timeout"] }] },
			{}
		);
		expect(err).toBeNull();
		expect(p?.conditions).toEqual([
			{ field: "severity", op: "gte", values: ["warn"] },
			{ field: "body", op: "contains", values: ["timeout"] },
		]);
	});
});

describe("log rule SQL", () => {
	it("binds every value a person typed and reads only otel_logs", () => {
		const hostile = "x'); DROP TABLE otel_logs; --";
		const p = params({
			metric: "error_log_rate",
			groupBy: ["service", "exception.type"],
			minSamples: 5,
			conditions: [
				{ field: "body", op: "contains", values: [hostile] },
				{ field: "severity", op: "gte", values: ["warn"] },
				{ field: "service", op: "in", values: ["api", hostile] },
				{ field: "http.route", op: "exists", values: [] },
			],
		});
		const { sql, params: bound } = buildLogHealthQuery(p, NOW);
		expect(sql).not.toContain("DROP");
		expect(sql).not.toContain("timeout");
		expect(sql).not.toContain("exception.type");
		expect(sql).not.toContain("http.route");
		expect(sql).toContain("FROM otel_logs");
		expect(sql).toContain("positionCaseInsensitiveUTF8(Body, {p");
		expect(sql).toContain("GROUP BY g0, g1");
		expect(sql).toContain("HAVING samples >= {p");
		expect(Object.values(bound)).toEqual(expect.arrayContaining([hostile, "exception.type", "http.route", ["api", hostile.toLowerCase()], 4]));
		// The window: [now - 300 s, now], in milliseconds.
		expect(Object.values(bound)).toEqual(expect.arrayContaining([NOW.getTime(), NOW.getTime() - 300_000]));
	});

	it("counts errors by the OpenTelemetry level, not the text alone", () => {
		const { sql } = buildLogHealthQuery(params({ metric: "error_log_count" }), NOW);
		expect(sql).toContain("SeverityNumber BETWEEN 1 AND 24");
		expect(sql).toContain("IN ('error', 'fatal')");
	});

	it("formats values in the metric's unit", () => {
		expect(formatLogHealthValue("error_log_rate", 0.125)).toBe("12.5%");
		expect(formatLogHealthValue("log_count", 1234.4)).toBe("1,234");
	});
});

describe("evaluation", () => {
	it("fires an ungrouped rule, links to the Logs tab, and resolves", async () => {
		const rule = ruleRow();
		const sources = logSource([[{ group: {}, samples: 40, value: 0.3 }], [{ group: {}, samples: 40, value: 0.01 }]]);
		expect(await evaluateRule(rule, sources, NOW)).toBe("fired");
		expect(sources.logHealth).toHaveBeenCalledWith("cfg_a", rule.params, NOW);
		const alert = db.alertEvent.rows[0];
		expect(alert.kind).toBe("log.health");
		expect(alert.link).toBe("/logs");
		expect(alert.title).toContain("Error log rate 30%");
		expect(await evaluateRule(rule, sources, at(15))).toBe("resolved");
		expect(db.alertDelivery.rows.map((d: any) => d.action)).toEqual(["fire", "resolve"]);
	});

	it("holds one alert per breaching service", async () => {
		const rule = ruleRow({ params: params({ metric: "error_log_count", threshold: 10, groupBy: ["service"] }) });
		const sources = logSource([
			[
				{ group: { service: "api" }, samples: 90, value: 40 },
				{ group: { service: "web" }, samples: 90, value: 12 },
				{ group: { service: "jobs" }, samples: 90, value: 2 },
			],
		]);
		expect(await evaluateRule(rule, sources, NOW)).toBe("fired");
		expect(new Set(db.alertEvent.rows.map((a: any) => a.attributes.service))).toEqual(new Set(["api", "web"]));
		expect(db.alertEvent.rows.every((a: any) => a.kind === "log.health")).toBe(true);
	});

	it("is read by the fast cadence", async () => {
		ruleRow();
		const sources = logSource([[{ group: {}, samples: 50, value: 0.4 }]]);
		const fast = await runFastRuleEvaluation(sources, { now: () => NOW });
		expect(fast.evaluated).toBe(1);
		expect(fast.outcomes).toEqual({ fired: 1 });
	});

	it("records an error when the source cannot read logs", async () => {
		const rule = ruleRow();
		expect(await evaluateRule(rule, {} as MetricSources, NOW)).toBe("error");
		expect(db.alertRule.rows[0].lastError).toBeTruthy();
	});
});
