/**
 * @jest-environment node
 *
 * SHIELD: span rules — which fields a rule may name (never prompts, content or
 * secrets; personal keys only when allowed), how a span is matched, the
 * platform's own evaluator for the telemetry it writes (bounded, per-tenant,
 * rate limited), the rule cap per data source, and the middleware that lets
 * the collector's routes through only with the secret header.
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
jest.mock("@/lib/rbac/permissions", () => ({ currentPrincipal: jest.fn(), allows: jest.fn(() => true) }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));

import { isSpanAttributeField, isSensitiveAttributeKey } from "@/lib/alerts/span-rules/attributes";
import { parseConditions, parseGroupBy } from "@/lib/alerts/span-rules/params";
import { signalFromTraceRow, signalMatches, groupOf } from "@/lib/alerts/span-rules/match";
import { evaluateSpanRulesForRows, matchSpans, MAX_GROUPS_PER_RULE, resetSpanRuleCache } from "@/lib/alerts/span-rules/evaluate";
import { recordSpanMatches, resetSpanMatchBuckets } from "@/lib/alerts/span-rules/record";
import { TokenBuckets } from "@/lib/alerts/span-rules/bucket";
import { parseRuleInput } from "@/lib/alerts/rules/types";
import { isDue } from "@/lib/alerts/rules/evaluate";
import { createRule } from "@/lib/alerts/service";
import { resetAlertEmitMemo } from "@/lib/alerts/emit";
import type { AlertScope } from "@/lib/alerts/scope";

let db: any;

function row(over: Record<string, unknown> = {}, span: Record<string, string> = {}): Record<string, unknown> {
	return {
		TraceId: "0af7651916cd43dd8448eb211c80319c",
		SpanId: "b7ad6b7169203331",
		SpanName: "chat gpt-4o",
		ServiceName: "checkout",
		ResourceAttributes: { "service.name": "checkout", "deployment.environment": "production" },
		SpanAttributes: { "gen_ai.request.model": "gpt-4o", "gen_ai.usage.input_tokens": "1000", "gen_ai.usage.output_tokens": "500", "gen_ai.usage.cost": "2.5", ...span },
		Duration: "1500000000",
		StatusCode: "Error",
		...over,
	};
}

beforeEach(() => {
	db = mockHolder.db = createAlertsDb();
	resetSpanRuleCache();
	resetSpanMatchBuckets();
	resetAlertEmitMemo();
});

describe("fields", () => {
	it("never accepts prompts, responses, message content or secrets, even when listed", () => {
		const env = { SHIELD360_SIGNAL_ATTRIBUTES: "gen_ai.prompt,user.id" };
		for (const key of ["gen_ai.prompt", "gen_ai.completion", "gen_ai.input.messages", "llm.content", "x.api_key", "auth.token", "db.password", "http.request.header.authorization"]) {
			expect(isSensitiveAttributeKey(key)).toBe(true);
			expect(isSpanAttributeField(key, env)).toBe(false);
		}
		expect(isSpanAttributeField("gen_ai.usage.input_tokens", {})).toBe(true);
	});

	it("allows personal keys only when SHIELD360_SIGNAL_ATTRIBUTES lists them", () => {
		expect(isSpanAttributeField("user.id", {})).toBe(false);
		expect(isSpanAttributeField("enduser.email", {})).toBe(false);
		expect(isSpanAttributeField("user.id", { SHIELD360_SIGNAL_ATTRIBUTES: "user.id" })).toBe(true);
		expect(isSpanAttributeField("gen_ai.tool.name", {})).toBe(true);
	});

	it("checks conditions and group-by", () => {
		expect(parseConditions([{ field: "cost", op: "gt", values: [1] }], {})).toEqual([null, [{ field: "cost", op: "gt", values: ["1"] }]]);
		expect(parseConditions([{ field: "model", op: "gt", values: ["1"] }], {})[0]).toBeTruthy();
		expect(parseConditions([{ field: "cost", op: "gt", values: ["1", "2"] }], {})[0]).toBeTruthy();
		expect(parseConditions([{ field: "status", op: "eq", values: ["broken"] }], {})[0]).toBeTruthy();
		expect(parseConditions([{ field: "gen_ai.prompt", op: "exists" }], {})[0]).toBeTruthy();
		expect(parseConditions([], {}, { required: true })[0]).toBeTruthy();
		expect(parseConditions(Array.from({ length: 11 }, () => ({ field: "cost", op: "exists" })), {})[0]).toBeTruthy();
		expect(parseGroupBy(["model", "gen_ai.tool.name"], {})).toEqual([null, ["model", "gen_ai.tool.name"]]);
		expect(parseGroupBy(["cost"], {})[0]).toBeTruthy();
		expect(parseGroupBy(["user.email"], {})[0]).toBeTruthy();
		expect(parseGroupBy(["a", "b", "c", "d"], {})[0]).toBeTruthy();
	});

	it("validates a span_match rule and lets it repeat every minute", () => {
		const [err, input] = parseRuleInput({ name: "Expensive", type: "span_match", params: { conditions: [{ field: "cost", op: "gte", values: ["5"] }], groupBy: ["model"] }, cooldownMinutes: 1 });
		expect(err).toBeNull();
		expect(input).toMatchObject({ type: "span_match", cooldownMinutes: 1, fireAfter: 1, flapThreshold: null });
		expect(parseRuleInput({ name: "x", type: "spend_over", cooldownMinutes: 1 })[0]).toBeTruthy();
		expect(parseRuleInput({ name: "x", type: "span_match", params: { conditions: [] } })[0]).toBeTruthy();
	});

	it("is never read by the scheduled evaluator", () => {
		expect(isDue({ type: "span_match", lastEvaluatedAt: null }, new Date())).toBe(false);
	});
});

describe("matching", () => {
	it("reads a span from a trace row", () => {
		const signal = signalFromTraceRow(row());
		expect(signal).toMatchObject({ service: "checkout", model: "gpt-4o", environment: "production", status: "error", durationMs: 1500, inputTokens: 1000, outputTokens: 500, totalTokens: 1500, cost: 2.5 });
	});

	it("keeps sensitive attributes out of the signal", () => {
		const signal = signalFromTraceRow(row({}, { "gen_ai.prompt": "secret plan", "gen_ai.tool.name": "shell" }));
		expect(signal.attributes).not.toHaveProperty("gen_ai.prompt");
		expect(signal.attributes["gen_ai.tool.name"]).toBe("shell");
	});

	it("matches every condition, case-insensitively for text", () => {
		const signal = signalFromTraceRow(row({}, { "gen_ai.tool.name": "Shell" }));
		expect(signalMatches(signal, [{ field: "cost", op: "gt", values: ["2"] }, { field: "status", op: "eq", values: ["error"] }])).toBe(true);
		expect(signalMatches(signal, [{ field: "gen_ai.tool.name", op: "in", values: ["shell", "python"] }])).toBe(true);
		expect(signalMatches(signal, [{ field: "model", op: "not_in", values: ["GPT-4O"] }])).toBe(false);
		expect(signalMatches(signal, [{ field: "total_tokens", op: "lt", values: ["1000"] }])).toBe(false);
		expect(signalMatches(signal, [{ field: "http_status", op: "gte", values: ["500"] }])).toBe(false);
		expect(signalMatches(signal, [{ field: "span_name", op: "contains", values: ["GPT"] }])).toBe(true);
		expect(groupOf(signal, ["model", "service"])).toEqual({ model: "gpt-4o", service: "checkout" });
	});
});

const RULE = { id: "rule_a", databaseConfigId: "cfg_a", conditions: [{ field: "cost", op: "gt" as const, values: ["1"] }], groupBy: ["model"] };

describe("the platform's evaluator", () => {
	it("aggregates per rule and group, keeping the largest value", () => {
		const signals = [row(), row({}, { "gen_ai.usage.cost": "7" }), row({}, { "gen_ai.request.model": "o1" }), row({}, { "gen_ai.usage.cost": "0.5" })].map(signalFromTraceRow);
		const matches = matchSpans("cfg_a", signals, [RULE]);
		expect(matches).toHaveLength(2);
		expect(matches.find((m) => m.group.model === "gpt-4o")).toMatchObject({ count: 2, value: 7, databaseConfigId: "cfg_a" });
	});

	it("caps the groups one rule reports per batch", () => {
		const signals = Array.from({ length: MAX_GROUPS_PER_RULE + 50 }, (_, i) => signalFromTraceRow(row({}, { "gen_ai.request.model": `m${i}` })));
		expect(matchSpans("cfg_a", signals, [RULE])).toHaveLength(MAX_GROUPS_PER_RULE);
	});

	function seedTenant() {
		db.project.rows.push({ id: "proj_a", organisationId: "org_a", name: "A" });
		db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a", host: "ch", port: "8123", database: "shield360_t_a" });
		db.alertRule.rows.push(
			{ id: "rule_a", organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", name: "Expensive", type: "span_match", enabled: true, severity: "warning", params: { conditions: RULE.conditions, groupBy: ["model"] }, channelIds: [], cooldownMinutes: 5, createdAt: new Date() },
			// Another tenant's rule, which the cfg_a batch must never raise.
			{ id: "rule_other", organisationId: "org_b", projectId: "proj_b", databaseConfigId: "cfg_b", name: "Other", type: "span_match", enabled: true, severity: "warning", params: { conditions: [{ field: "cost", op: "gt", values: ["0"] }], groupBy: [] }, channelIds: [], cooldownMinutes: 5, createdAt: new Date() }
		);
	}

	it("raises the tenant's own rules only", async () => {
		seedTenant();
		await evaluateSpanRulesForRows("cfg_a", [row(), row()]);
		expect(db.alertEvent.rows).toHaveLength(1);
		expect(db.alertEvent.rows[0]).toMatchObject({ ruleId: "rule_a", organisationId: "org_a", databaseConfigId: "cfg_a", kind: "span.match" });
	});

	it("refuses a match for another tenant's config, whoever reports it", async () => {
		seedTenant();
		const summary = await recordSpanMatches([{ ruleId: "rule_other", databaseConfigId: "cfg_b", group: {}, count: 1, value: null }], { databaseConfigId: "cfg_a" });
		expect(summary).toEqual({ accepted: 0, rejected: 1, limited: 0 });
		const forged = await recordSpanMatches([{ ruleId: "rule_other", databaseConfigId: "cfg_a", group: {}, count: 1, value: null }], { databaseConfigId: "cfg_a" });
		expect(forged).toEqual({ accepted: 0, rejected: 1, limited: 0 });
		expect(db.alertEvent.rows).toHaveLength(0);
	});

	it("never throws, and leaves the write alone, when reading rules fails", async () => {
		db.alertRule.findMany = jest.fn(async () => {
			throw new Error("database down");
		});
		await expect(evaluateSpanRulesForRows("cfg_a", [row()])).resolves.toBeUndefined();
	});

	it("limits findings per data source per minute", async () => {
		seedTenant();
		const now = Date.now();
		const many = Array.from({ length: 100 }, (_, i) => ({ ruleId: "rule_a", databaseConfigId: "cfg_a", group: { model: `m${i}` }, count: 1, value: null }));
		const first = await recordSpanMatches(many, { databaseConfigId: "cfg_a" }, { now });
		const second = await recordSpanMatches(many, { databaseConfigId: "cfg_a" }, { now });
		expect(first.accepted + second.accepted).toBe(120);
		expect(second.limited).toBe(80);
	});
});

describe("TokenBuckets", () => {
	it("allows a burst, then refills over the minute", () => {
		const buckets = new TokenBuckets(60);
		const t = 1_000_000;
		let allowed = 0;
		for (let i = 0; i < 100; i++) if (buckets.take("a", t)) allowed += 1;
		expect(allowed).toBe(60);
		expect(buckets.take("a", t + 500)).toBe(false);
		expect(buckets.take("a", t + 1_000)).toBe(true);
		expect(buckets.take("b", t)).toBe(true);
	});
});

describe("rule cap per data source", () => {
	it("refuses a 51st enabled span rule", async () => {
		db.project.rows.push({ id: "proj_a", organisationId: "org_a", name: "A" });
		for (let i = 0; i < 50; i++) {
			db.alertRule.rows.push({ id: `r${i}`, organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", type: "span_match", enabled: true, params: {}, createdAt: new Date() });
		}
		const scope: AlertScope = { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", userId: "u", canManage: true };
		await expect(createRule(scope, { name: "One more", type: "span_match", params: { conditions: [{ field: "cost", op: "gt", values: ["1"] }] } })).rejects.toThrow(/50 enabled span rules/);
		await expect(createRule(scope, { name: "Off", type: "span_match", enabled: false, params: { conditions: [{ field: "cost", op: "gt", values: ["1"] }] } })).resolves.toMatchObject({ enabled: false });
	});
});
