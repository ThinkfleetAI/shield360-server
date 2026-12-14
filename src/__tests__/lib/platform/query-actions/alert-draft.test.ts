// SHIELD: query actions — "Create alert rule": the link carries only the
// query, the rules page turns it into a log or span count rule, and the rule
// keeps the clauses, checks them strictly, and evaluates them as bound
// predicates.
import { alertPrefillHref, queryFromPrefillParams, ruleDraftFromQuery, ruleWindowSeconds } from "@/lib/platform/query-actions/alert-draft";
import { queryRuleDraftFromParams } from "@/components/(playground)/alerts/query-rule-prefill";
import { parseRuleParams } from "@/lib/alerts/rules/types";
import { buildLogHealthQuery, LOG_HEALTH_DEFAULTS } from "@/lib/alerts/log-rules/health";
import { buildSpanHealthQuery, SPAN_HEALTH_DEFAULTS } from "@/lib/alerts/span-rules/health";
import { parseRuleFilterClauses } from "@/lib/alerts/rules/filter-clauses";
import * as en from "@/constants/messages/en";
import type { FilterClause } from "@/lib/platform/filter-query/model";

const EVIL = "x') OR 1=1 --";
const service: FilterClause = { scope: "field", key: "service", op: "is", values: ["checkout"] };
const route: FilterClause = { scope: "attribute", key: "http.route", op: "contains", values: [EVIL] };
const severity: FilterClause = { scope: "field", key: "severity", op: "is", values: ["error"] };

describe("the prefill link", () => {
	it("round-trips the query and nothing else", () => {
		const href = alertPrefillHref("logs", { clauses: [service, route], time: { type: "24H" } });
		expect(href.startsWith("/alerts/rules?from=query&signal=logs&")).toBe(true);
		const params = new URLSearchParams(href.split("?")[1]);
		expect(queryFromPrefillParams(params)).toEqual({ signal: "logs", state: { clauses: [service, route], time: { type: "24H" } } });
	});

	it("carries no query unless it came from one, and refuses malformed clauses", () => {
		expect(queryFromPrefillParams(new URLSearchParams("signal=logs"))).toBeNull();
		expect(queryFromPrefillParams(new URLSearchParams("from=query&signal=metrics"))).toBeNull();
		const bad = new URLSearchParams(`from=query&signal=logs&fq=${encodeURIComponent(JSON.stringify([["field", "nope", "is", "x"]]))}`);
		expect(queryFromPrefillParams(bad)?.state.clauses).toEqual([]);
	});
});

describe("the rule draft", () => {
	it("is a log count rule over the clauses, named after them", () => {
		const draft = queryRuleDraftFromParams(new URLSearchParams(alertPrefillHref("logs", { clauses: [service], time: { type: "24H" } }).split("?")[1]));
		expect(draft).toEqual({
			name: en.QUERY_ACTION_ALERT_NAME("logs", "Service is checkout"),
			type: "log_health",
			severity: "warning",
			cooldownMinutes: 15,
			params: expect.objectContaining({ metric: "log_count", operator: "gt", threshold: 0, windowSec: 3600, groupBy: [], clauses: [service] }),
		});
	});

	it("is a span count rule for traces, without clauses the spans lack", () => {
		const draft = ruleDraftFromQuery("traces", { clauses: [service, severity], time: null }, "n");
		expect(draft.type).toBe("span_health");
		expect(draft.params).toEqual(expect.objectContaining({ metric: "request_count", clauses: [service] }));
	});

	it("takes the window from a short custom range", () => {
		expect(ruleWindowSeconds({ type: "CUSTOM", start: "2026-11-09T10:00:00.000Z", end: "2026-11-09T10:15:00.000Z" })).toBe(900);
		expect(ruleWindowSeconds({ type: "CUSTOM", start: "2026-11-09T10:00:00.000Z", end: "2026-11-09T10:00:05.000Z" })).toBe(30);
		expect(ruleWindowSeconds({ type: "7D" })).toBe(3600);
	});

	it("passes the server's rule check as drafted", () => {
		const logs = ruleDraftFromQuery("logs", { clauses: [service, route], time: null }, "n");
		const [err, params] = parseRuleParams("log_health", logs.params);
		expect(err).toBeNull();
		expect(params).toEqual(expect.objectContaining({ metric: "log_count", clauses: [service, route] }));
		const spans = ruleDraftFromQuery("traces", { clauses: [service], time: null }, "n");
		expect(parseRuleParams("span_health", spans.params)[0]).toBeNull();
	});
});

describe("rule clauses", () => {
	it("are left out of a rule that has none, as before", () => {
		const [, params] = parseRuleParams("log_health", { ...LOG_HEALTH_DEFAULTS });
		expect(params).not.toHaveProperty("clauses");
	});

	it.each([
		["not a list", "service = 'x'"],
		["a malformed clause", [{ scope: "field", key: "service", op: "is", values: [] }]],
		["an unknown field", [{ scope: "field", key: "query", op: "is", values: ["x"] }]],
		["a field logs lack", [{ scope: "field", key: "span_name", op: "is", values: ["x"] }]],
		["a whole-body comparison", [{ scope: "field", key: "body", op: "is", values: ["x"] }]],
		["a secret attribute", [{ scope: "attribute", key: "http.request.header.authorization", op: "exists", values: [] }]],
		["a personal attribute", [{ scope: "attribute", key: "user.email", op: "is", values: ["a@b.c"] }]],
	])("refuse %s", (_name, clauses) => {
		const [err] = parseRuleParams("log_health", { ...LOG_HEALTH_DEFAULTS, clauses });
		expect(err).toBeTruthy();
	});

	it("allow a personal attribute the deployment lists", () => {
		const clause = { scope: "attribute", key: "user.email", op: "is", values: ["a@b.c"] };
		expect(parseRuleFilterClauses([clause], "logs", {})[0]).toBe(en.ALERT_RULE_INVALID_FILTER_CLAUSE_KEY("user.email"));
		expect(parseRuleFilterClauses([clause], "logs", { SHIELD360_SIGNAL_ATTRIBUTES: "user.email" })).toEqual([null, [clause]]);
	});

	it("are evaluated as bound predicates, by the lists' compiler", () => {
		const now = new Date("2026-11-09T12:00:00.000Z");
		const { sql, params } = buildLogHealthQuery({ ...LOG_HEALTH_DEFAULTS, metric: "log_count", clauses: [service, route] }, now);
		expect(sql).toContain("toString(ServiceName) IN {fq0_v:Array(String)}");
		expect(sql).toContain("multiSearchAnyCaseInsensitiveUTF8(toString(LogAttributes[{fq1_k:String}]), {fq1_v:Array(String)})");
		expect(sql).not.toContain(EVIL);
		expect(sql).not.toContain("checkout");
		expect(params).toEqual(expect.objectContaining({ fq0_v: ["checkout"], fq1_k: "http.route", fq1_v: [EVIL] }));
		// The window and its other bound values are untouched.
		expect(sql).toContain("Timestamp >= fromUnixTimestamp64Milli({p1:Int64})");

		const spans = buildSpanHealthQuery({ ...SPAN_HEALTH_DEFAULTS, metric: "request_count", clauses: [{ scope: "resource", key: "host.name", op: "not_exists", values: [] }] }, "db.otel_traces", now);
		expect(spans.sql).toContain("NOT mapContains(ResourceAttributes, {fq0_k:String})");
		expect(spans.params).toEqual(expect.objectContaining({ fq0_k: "host.name" }));
	});

	it("leave a rule without clauses reading as before", () => {
		const now = new Date("2026-11-09T12:00:00.000Z");
		expect(buildLogHealthQuery({ ...LOG_HEALTH_DEFAULTS }, now).sql).not.toContain("fq0");
	});
});
