/**
 * @jest-environment node
 *
 * SHIELD: threshold scope — a threshold rule may count only some apps and
 * first path segments. The window reads stay bounded: still one read per kind
 * of target whatever the scopes, each scope a bound array parameter in its
 * own column's condition, the same longest window, HAVING and cap; RASP
 * findings scoped through their trace's Edge span.
 */
import { trippedHits, type RuleForDecision } from "@/lib/platform/response-rules/decide";
import { buildAgentKeyQuery, buildRequestQuery, buildTraceTargetQuery, combineRaspRows, columnKey, MAX_GROUPS, metricColumns } from "@/lib/platform/response-rules/query";
import { parseRule } from "@/lib/security/rules/model";
import { ruleForDecision } from "@/lib/security/rules/threshold-map";

const NOW = new Date("2026-11-19T12:00:00Z");
const END = Math.ceil(NOW.getTime() / 1000);
const rule = (over: Partial<RuleForDecision>): RuleForDecision => ({ id: "r", name: "r", mode: "enforce", trigger: "request_rate", groupBy: "client_ip", threshold: 100, windowSeconds: 60, action: "block", blockTtlMinutes: 60, cooldownMinutes: 15, requireApproval: false, ...over });

describe("the rule", () => {
	const threshold = { kind: "threshold", measure: "auth_failures", per: "client_ip", count: 10, windowSeconds: 60 };
	it("takes apps and one-segment paths; refuses methods and deeper paths", () => {
		const ok = parseRule({ id: "login", name: "Login brute force", trigger: threshold, target: { apps: ["shop-api"], paths: ["/login", "/api/*"] }, action: { type: "block" } });
		expect(ok.ok).toBe(true);
		if (!ok.ok) return;
		expect(ok.rule.target).toMatchObject({ apps: ["shop-api"], paths: ["/login", "/api"] });
		expect(ruleForDecision(ok.rule as never)).toMatchObject({ apps: ["shop-api"], paths: ["/api", "/login"] });
		expect(parseRule({ id: "x", name: "x", trigger: threshold, target: { paths: ["/api/login"] }, action: { type: "block" } })).toMatchObject({ ok: false, problem: "trigger_scope" });
		expect(parseRule({ id: "x", name: "x", trigger: threshold, target: { methods: ["POST"] }, action: { type: "block" } })).toMatchObject({ ok: false, problem: "trigger_scope" });
		// Unscoped: the evaluator's shape is unchanged.
		const plain = parseRule({ id: "y", name: "y", trigger: threshold, action: { type: "alert" } });
		expect(plain.ok && "apps" in ruleForDecision(plain.rule as never)).toBe(false);
	});
});

describe("the reads", () => {
	const columns = metricColumns([
		rule({ id: "all" }),
		rule({ id: "login", trigger: "auth_failures", threshold: 10, apps: ["shop-api"], paths: ["/login"] }),
		rule({ id: "login-2", trigger: "auth_failures", threshold: 5, apps: ["shop-api"], paths: ["/login"] }),
		rule({ id: "admin", trigger: "auth_failures", threshold: 10, paths: ["/admin"] }),
	]);

	it("one column per distinct scope, the lowest threshold kept", () => {
		expect(columns).toHaveLength(3);
		expect(columns[1]).toMatchObject({ apps: ["shop-api"], paths: ["/login"], minThreshold: 5 });
	});

	it("one bounded read: scopes as bound arrays in their own column, no value in the SQL", () => {
		const q = buildRequestQuery("otel_traces", "client_ip", columns, NOW);
		expect(q.sql.match(/FROM otel_traces/g)).toHaveLength(1);
		expect(q.sql).toContain(`LIMIT ${MAX_GROUPS}`);
		expect(q.sql).toContain("SpanAttributes['shield360.rasp.app'] IN {a1:Array(String)}");
		expect(q.sql).toContain("SpanAttributes['shield360.edge.path'] IN {p1:Array(String)}");
		expect(q.sql).toContain("SpanAttributes['shield360.edge.path'] IN {p2:Array(String)}");
		expect(q.sql).not.toContain("{a0:");
		expect(q.sql).not.toContain("shop-api");
		expect(q.sql).not.toContain("'/login'");
		expect(q.params).toMatchObject({ a1: ["shop-api"], p1: ["/login"], p2: ["/admin"], start: END - 60 });
		expect(q.params).not.toHaveProperty("a2");
		// The scan stays the longest window; the scope narrows columns, never the scan.
		expect(q.sql).toContain("Timestamp >= toDateTime64({start:UInt64}, 9)");
	});

	it("the agent-key read scopes the same way", () => {
		const q = buildAgentKeyQuery("otel_traces", metricColumns([rule({ trigger: "ai_tokens", groupBy: "agent_key", apps: ["bot"] })]), NOW);
		expect(q.sql).toContain("ev_ts >= toDateTime64({s0:UInt64}, 9) AND SpanAttributes['shield360.rasp.app'] IN {a0:Array(String)}");
		expect(q.params).toMatchObject({ a0: ["bot"] });
	});

	it("a scoped rule trips on its own column only", () => {
		const rows = [{ target: "203.0.113.9", metrics: { m0: 50, m1: 12, m2: 3 }, summary: {}, labels: {} }];
		const rules = [rule({ id: "all" }), rule({ id: "login", trigger: "auth_failures", threshold: 10, apps: ["shop-api"], paths: ["/login"] }), rule({ id: "admin", trigger: "auth_failures", threshold: 10, paths: ["/admin"] })];
		expect(trippedHits(rules, columns, rows).map((h) => [h.rule.id, h.observed])).toEqual([["login", 12]]);
		expect(columnKey("auth_failures", 60, [], ["shop-api"], ["/login"])).not.toBe(columnKey("auth_failures", 60));
	});

	it("RASP findings count for a scoped column only when their request was in scope", () => {
		const rasp = metricColumns([rule({ trigger: "rasp_attacks", threshold: 1 }), rule({ trigger: "rasp_attacks", threshold: 1, paths: ["/login"] })]);
		const T1 = "4bf92f3577b34da6a3ce929d0e0e4736";
		const T2 = "00f067aa0ba902b74bf92f3577b34da6";
		const rows = combineRaspRows(
			[
				{ trace_id: T1, attack: "sql_injection", findings: 3, at: END - 5 },
				{ trace_id: T2, attack: "sql_injection", findings: 2, at: END - 5 },
			],
			[
				{ trace: T1, target: "203.0.113.9", path: "/login", app: "shop-api" },
				{ trace: T2, target: "203.0.113.9", path: "/search", app: "shop-api" },
			],
			rasp,
			NOW
		);
		expect(rows[0].metrics).toEqual({ m0: 5, m1: 3 });
		expect(buildTraceTargetQuery("otel_traces", "client_ip", [T1], NOW, 60)?.sql).toContain("any(SpanAttributes['shield360.edge.path']) AS path");
	});
});
