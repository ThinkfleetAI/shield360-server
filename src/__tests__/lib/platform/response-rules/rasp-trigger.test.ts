/**
 * @jest-environment node
 */
import crs from "@/lib/security/runtime-events/crs-rules.json";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { trippedHits, type RuleForDecision } from "@/lib/platform/response-rules/decide";
import { buildRaspTraceQuery, buildRequestQuery, buildTraceTargetQuery, combineRaspRows, MAX_GROUPS, MAX_RASP_TRACES, metricColumns, QUERY_SETTINGS } from "@/lib/platform/response-rules/query";
import { parseFilter, parseRuleBody, RESPONSE_LIMITS, TRIGGER_DEFAULTS, WAF_TRIGGER_CATEGORIES } from "@/lib/platform/response-rules/shared";
import { CRS_CATEGORIES_OF } from "@/lib/security/rules/compile";

// SHIELD: RASP triggers for response rules — runtime attacks per client
// address (RASP findings joined to the Edge span of the same trace), and a
// category filter on firewall matches.

const NOW = new Date("2026-11-19T12:00:00Z");
const END = Math.ceil(NOW.getTime() / 1000);
const T1 = "4bf92f3577b34da6a3ce929d0e0e4736";
const T2 = "00f067aa0ba902b74bf92f3577b34da6";
const T3 = "a3ce929d0e0e47364bf92f3577b34da6";

const body = (over: Record<string, unknown> = {}) => ({ name: "Runtime attacks", trigger: "rasp_attacks", groupBy: "client_ip", threshold: 5, windowSeconds: 120, action: "block", ...over });

describe("rule input", () => {
	it("takes a RASP attack-type filter, and a WAF category filter on firewall matches only", () => {
		expect(parseRuleBody(body({ filter: ["shell_spawn", "sql_injection", "sql_injection"] }))).toMatchObject({ ok: true, rule: { filter: ["shell_spawn", "sql_injection"] } });
		expect(parseRuleBody(body())).toMatchObject({ ok: true, rule: { filter: [] } });
		expect(parseRuleBody(body({ filter: ["baseline"] }))).toEqual({ ok: false, field: "filter" });
		expect(parseRuleBody(body({ filter: "sql_injection" }))).toEqual({ ok: false, field: "filter" });
		expect(parseRuleBody(body({ trigger: "waf_matches", filter: ["sqli", "rce"] }))).toMatchObject({ ok: true, rule: { filter: ["rce", "sqli"] } });
		expect(parseRuleBody(body({ trigger: "waf_matches", filter: ["sql_injection"] }))).toEqual({ ok: false, field: "filter" });
		expect(parseRuleBody(body({ trigger: "path_scan", filter: ["sqli"] }))).toEqual({ ok: false, field: "filter" });
		expect(parseFilter("request_rate", [])).toEqual([]);
		// An address is needed to challenge or block; a network owner only alerts.
		expect(parseRuleBody(body({ groupBy: "asn" }))).toEqual({ ok: false, field: "action" });
		expect(parseRuleBody(body({ groupBy: "agent_key", action: "alert" }))).toEqual({ ok: false, field: "groupBy" });
		expect(TRIGGER_DEFAULTS.rasp_attacks.groupBy).toBe("client_ip");
	});

	it("offers the WAF categories the rules engine maps, each one Edge reports", () => {
		const engine = new Set(Object.values(CRS_CATEGORIES_OF).flat());
		const reported = new Set(Object.values((crs as { rules: Record<string, { category?: string }> }).rules).map((r) => r.category));
		for (const c of WAF_TRIGGER_CATEGORIES) {
			expect(engine.has(c)).toBe(true);
			expect(reported.has(c)).toBe(true);
		}
	});
});

describe("reads", () => {
	const columns = metricColumns([
		{ trigger: "rasp_attacks", windowSeconds: 600, threshold: 5, filter: [] },
		{ trigger: "rasp_attacks", windowSeconds: 60, threshold: 2, filter: ["sql_injection"] },
	]);

	it("the RASP side first: tenant-scoped, bound, the longest window only, capped", () => {
		const q = buildRaspTraceQuery("db_a", columns, NOW);
		expect(q.sql).toContain("shield360_rasp_events");
		expect(q.sql).toContain(tenantPredicate("db_a"));
		expect(q.sql).toContain(`LIMIT ${MAX_RASP_TRACES}`);
		expect(q.sql).toContain("attack != 'baseline'");
		expect(q.params).toMatchObject({ start: END - RESPONSE_LIMITS.maxWindowSeconds, end: END });
		// One column counts every type: no type list narrows the read.
		expect(q.params.types).toBeUndefined();
		const narrow = buildRaspTraceQuery("db_a", metricColumns([{ trigger: "rasp_attacks", windowSeconds: 60, threshold: 2, filter: ["xss", "sql_injection"] }]), NOW);
		expect(narrow.params.types).toEqual(["sql_injection", "xss"]);
		expect(narrow.sql).toContain("attack IN {types:Array(String)}");
		expect(QUERY_SETTINGS.max_execution_time).toBe(10);
	});

	it("then only those traces' Edge request spans, by bound id list, a few columns, capped", () => {
		const q = buildTraceTargetQuery("otel_traces", "client_ip", [T1, T1.toUpperCase(), "not-a-trace", ""], NOW, 600);
		expect(q?.params.traces).toEqual([T1]);
		expect(q?.sql).toContain("TraceId IN {traces:Array(String)}");
		expect(q?.sql).toContain("shield360.edge.request_id");
		expect(q?.sql).toContain(`LIMIT ${MAX_RASP_TRACES}`);
		expect(q?.params.start).toBe(END - 600 - 60);
		expect(buildTraceTargetQuery("otel_traces", "client_ip", ["", "zz"], NOW, 60)).toBeNull();
	});

	it("never puts runtime attacks in the request-span read", () => {
		expect(() => buildRequestQuery("otel_traces", "client_ip", columns, NOW)).toThrow();
	});

	it("narrows firewall matches to the categories named, as a bound parameter", () => {
		const cols = metricColumns([
			{ trigger: "waf_matches", windowSeconds: 60, threshold: 10, filter: ["sqli"] },
			{ trigger: "waf_matches", windowSeconds: 60, threshold: 20 },
		]);
		expect(cols).toHaveLength(2);
		const q = buildRequestQuery("otel_traces", "client_ip", cols, NOW);
		expect(q.params.k0).toEqual(["sqli"]);
		expect(q.params.k1).toBeUndefined();
		expect(q.sql).toContain("{k0:Array(String)}");
	});
});

describe("joining findings to addresses", () => {
	const columns = metricColumns([
		{ trigger: "rasp_attacks", windowSeconds: 600, threshold: 5, filter: [] },
		{ trigger: "rasp_attacks", windowSeconds: 60, threshold: 2, filter: ["sql_injection"] },
	]);
	const findings = [
		{ trace_id: T1, attack: "sql_injection", findings: 3, at: END - 10 },
		{ trace_id: T1, attack: "xss", findings: 2, at: END - 10 },
		{ trace_id: T2, attack: "shell_spawn", findings: 1, at: END - 300 },
		// Not behind Edge: no span for this trace, and one with no trace at all.
		{ trace_id: T3, attack: "sql_injection", findings: 9, at: END - 5 },
		{ trace_id: "", attack: "sql_injection", findings: 4, at: END - 5 },
	];
	const spans = [
		{ trace: T1, target: "203.0.113.9", country: "NL" },
		{ trace: T2, target: "203.0.113.9" },
	];

	it("counts each column in its own window and filter, per address; unaddressed findings are never a target", () => {
		const rows = combineRaspRows(findings, spans, columns, NOW);
		expect(rows).toEqual([
			{ target: "203.0.113.9", metrics: { m0: 6, m1: 3 }, summary: { rasp_findings: 6, requests: 2, unattributed: 13 }, labels: { country: "NL" } },
		]);
	});

	it("drops addresses below every threshold, and trips only the rule whose column matches its filter", () => {
		expect(combineRaspRows(findings.slice(2, 3), spans, columns, NOW)).toEqual([]);
		const rows = combineRaspRows(findings, spans, columns, NOW);
		const rule = (over: Partial<RuleForDecision>): RuleForDecision => ({ id: "r", name: "r", mode: "enforce", trigger: "rasp_attacks", groupBy: "client_ip", threshold: 2, windowSeconds: 60, action: "block", blockTtlMinutes: 60, cooldownMinutes: 15, requireApproval: false, ...over });
		expect(trippedHits([rule({ filter: ["sql_injection"] })], columns, rows).map((h) => h.observed)).toEqual([3]);
		// No column for a filter the read did not build: nothing trips.
		expect(trippedHits([rule({ filter: ["xss"] })], columns, rows)).toEqual([]);
	});

	it("caps the groups", () => {
		const many = Array.from({ length: MAX_GROUPS + 5 }, (_, i) => ({ trace_id: `1${i.toString(16)}`.padStart(32, "0"), attack: "xss", findings: 9, at: END - 1 }));
		const where = many.map((f, i) => ({ trace: f.trace_id, target: `198.51.100.${i % 250}x${i}` }));
		expect(combineRaspRows(many, where, columns, NOW)).toHaveLength(MAX_GROUPS);
	});
});
