/**
 * @jest-environment node
 *
 * SHIELD: red team — the blue-team loop: verdicts per step and scenario from
 * the runner's reports and the layers' records, the fix for each miss, the
 * score, the evidence queries (tenant-scoped, bound trace ids) and the
 * adaptive planner, which can only pick ids from the run's own library.
 */
import { MAX_ADAPTIVE_CALLS, planNext, plannerPrompt, readPicks } from "@/lib/red-team/adaptive";
import { collectorEvidenceQueries, edgeEvidenceQuery, toEvidence, type Evidence } from "@/lib/red-team/evidence";
import { draftRule } from "@/lib/red-team/fix";
import { buildPlan } from "@/lib/red-team/plan";
import { classifyStep, issuesOf, scoreOf, summarizeRun, summarizeScenarios, type StepReport } from "@/lib/red-team/results";
import { parseScope, type RedTeamScope } from "@/lib/red-team/scope";

const T = (n: number) => n.toString(16).padStart(32, "0");
const report = (over: Partial<StepReport> = {}): StepReport => ({
	stepId: "1",
	scenarioId: "sqli-canary",
	payloadId: "sqli-canary.1",
	traceId: T(1),
	method: "GET",
	path: "/search",
	sentAt: "2026-11-19T10:00:00.000Z",
	status: 200,
	latencyMs: 40,
	reflected: false,
	error: null,
	...over,
});
const ev = (over: Partial<Evidence> = {}): Evidence => ({ traceId: T(1), layer: "edge", blocked: false, at: "2026-11-19 10:00:00.250", rule: "942100", ...over });

describe("verdicts", () => {
	it("caught: a layer refused it, with the layer and how fast", () => {
		expect(classifyStep(report({ status: 403, latencyMs: 12 }), [ev({ blocked: true })])).toEqual({ outcome: "caught", layer: "edge", detectMs: 12 });
		expect(classifyStep(report(), [ev({ layer: "rasp", blocked: true })])).toMatchObject({ outcome: "caught", layer: "rasp" });
	});

	it("caught: the runner saw a refusal and a layer reported the request", () => {
		expect(classifyStep(report({ status: 429 }), [ev()])).toMatchObject({ outcome: "caught", layer: "edge" });
	});

	it("reported only: recorded but let through", () => {
		expect(classifyStep(report(), [ev({ layer: "defend_sdk" })])).toEqual({ outcome: "reported", layer: "defend_sdk", detectMs: 250 });
	});

	it("missed: nothing recorded it; a 403 alone is not credited to Shield360", () => {
		expect(classifyStep(report(), [])).toEqual({ outcome: "missed", layer: null, detectMs: null });
		expect(classifyStep(report({ status: 403 }), [])).toMatchObject({ outcome: "missed" });
		expect(classifyStep(report(), [ev({ traceId: T(2), blocked: true })])).toMatchObject({ outcome: "missed" });
	});

	it("unknown: no answer", () => {
		expect(classifyStep(report({ status: 0, error: "timeout" }), [])).toMatchObject({ outcome: "unknown" });
	});
});

describe("step evidence", () => {
	it("keeps each step's trace, verdict and the deciding layer's rule, so the console can open its logs", () => {
		const [r] = summarizeScenarios([report({ status: 403 }), report({ stepId: "2", traceId: T(2), path: "/q" })], [ev({ blocked: true, rule: "942100" })]);
		expect(r.stepEvidence).toEqual([
			{ traceId: T(1), method: "GET", path: "/search", sentAt: "2026-11-19T10:00:00.000Z", status: 403, outcome: "caught", layer: "edge", rule: "942100", recordedAt: "2026-11-19 10:00:00.250" },
			{ traceId: T(2), method: "GET", path: "/q", sentAt: "2026-11-19T10:00:00.000Z", status: 200, outcome: "missed", layer: null, rule: "", recordedAt: null },
		]);
	});
});

describe("scenarios, fixes and score", () => {
	it("proposes a draft rule for a missed injection when Edge is in place", () => {
		const [r] = summarizeScenarios([report()], [ev({ traceId: T(9), layer: "edge" })]);
		expect(r).toMatchObject({ outcome: "missed", fix: { kind: "draft_rule", layer: "rules", rule: { threat: { kind: "attack", category: "sql_injection" }, action: "block", paths: ["/search"] } } });
	});

	it("proposes installing Edge when no Edge record was seen at all", () => {
		const [r] = summarizeScenarios([report()], []);
		expect(r.fix).toMatchObject({ kind: "install", layer: "edge" });
	});

	it("proposes a mode change when RASP or the SDK saw it but only monitored", () => {
		expect(summarizeScenarios([report()], [ev({ layer: "rasp" })])[0].fix).toMatchObject({ kind: "mode_change", layer: "rasp" });
		const pi = report({ scenarioId: "prompt-injection-direct", payloadId: "prompt-injection-direct.1", method: "POST", path: "/chat" });
		expect(summarizeScenarios([pi], [ev({ layer: "defend_sdk" })])[0].fix).toMatchObject({ kind: "mode_change", layer: "defend_sdk" });
	});

	it("proposes a rate rule for recon that got through", () => {
		const r = summarizeScenarios([report({ scenarioId: "recon-breadth", payloadId: "recon-breadth.1", path: "/robots.txt" })], [ev({ traceId: T(5) })])[0];
		expect(r.fix).toMatchObject({ kind: "draft_rule", rule: { threat: { kind: "rate" }, action: "challenge" } });
	});

	it("keeps a partly caught scenario as an issue, and counts reflections", () => {
		const steps = [report(), report({ stepId: "2", traceId: T(2), reflected: true })];
		const [r] = summarizeScenarios(steps, [ev({ blocked: true })]);
		expect(r).toMatchObject({ outcome: "caught", caught: 1, missed: 1, reflected: 1, paths: ["/search"] });
		expect(r.fix?.kind).toBe("draft_rule");
		expect(issuesOf([r])).toHaveLength(1);
	});

	it("scores caught fully, reported half, missed nothing, weighted by severity", () => {
		const results = summarizeScenarios(
			[
				report(),
				report({ stepId: "2", traceId: T(2), scenarioId: "trap-decoys", payloadId: "trap-decoys.1", path: "/.env" }),
			],
			[ev({ blocked: true }), ev({ traceId: T(2), layer: "ai_defense" })]
		);
		// critical (4) caught + medium (2) reported: (4 + 1) / 6
		expect(scoreOf(results)).toBe(83);
		expect(summarizeRun(results, ["edge"])).toMatchObject({ caught: 1, reported: 1, missed: 0, byLayer: { edge: 1 }, unavailable: ["edge"] });
		expect(scoreOf([])).toBeNull();
	});

	it("makes a draft rule the rules engine accepts, turned off", () => {
		const [r] = summarizeScenarios([report()], [ev({ traceId: T(9) })]);
		const rule = draftRule(r.fix!.rule!, "Red team draft: SQL injection", "note", "rt-draft");
		expect(rule).toMatchObject({ id: "rt-draft", enabled: false, threat: { kind: "attack", category: "sql_injection" }, action: { type: "block" }, target: { paths: ["/search"] } });
	});
});

describe("evidence", () => {
	it("reads only bound trace ids, always with the tenant predicate", () => {
		const q = collectorEvidenceQueries("cfg_a");
		for (const sql of Object.values(q)) {
			expect(sql).toContain("database_config_id = 'cfg_a'");
			expect(sql).toContain("trace_id IN {ids:Array(String)}");
		}
		expect(() => collectorEvidenceQueries("x'; DROP TABLE t; --")).toThrow();
		expect(edgeEvidenceQuery("otel_traces")).toContain("TraceId IN {ids:Array(String)}");
	});

	it("turns rows into evidence by layer: Edge answered, decoys as AI Defense traps, RASP and SDK decisions", () => {
		const e = toEvidence({
			rasp: [{ trace_id: T(1), decision: "blocked", rule: "sqli.tautology", at: "x" }],
			ai: [{ trace_id: T(2), action: "monitor", check_name: "jailbreak", at: "x" }],
			edge: [
				{ trace_id: T(3), answered: "true", rule: "waf.942100", events: "", event_rules: "", at: "x" },
				{ trace_id: T(4), answered: "false", rule: "", events: "shield360.edge.event", event_rules: "deception.hit", at: "x" },
				{ trace_id: T(5), answered: "false", rule: "", events: "", event_rules: "", at: "x" },
				{ trace_id: "not-a-trace", answered: "true", rule: "", events: "", event_rules: "", at: "x" },
			],
		});
		expect(e.map((x) => [x.traceId, x.layer, x.blocked])).toEqual([
			[T(1), "rasp", true],
			[T(2), "defend_sdk", false],
			[T(3), "edge", true],
			[T(4), "ai_defense", false],
		]);
	});
});

describe("adaptive planner", () => {
	const parsed = parseScope({ paths: ["/"], maxRequests: 30 }, "app.example.com", new Date("2026-11-19T10:00:00Z"));
	const scope = (parsed as { ok: true; scope: RedTeamScope }).scope;
	const ids = ["sqli-canary", "xss-canary"];
	const probes = buildPlan(scope, ids).filter((s) => s.payloadId.endsWith(".1"));

	it("shows the model ids, statuses and booleans only: never a host, path or payload", () => {
		const prompt = plannerPrompt(ids, probes, [report({ traceId: probes[0].traceId, stepId: probes[0].id })]);
		expect(prompt).not.toContain("app.example.com");
		expect(prompt).not.toContain(probes[0].canary);
		expect(prompt).not.toContain("/search");
		expect(JSON.parse(prompt).remaining[0]).toEqual({ scenario: "sqli-canary", payloads: ["sqli-canary.2", "sqli-canary.3"] });
	});

	it("keeps only ids it was offered and that were not sent", () => {
		const text = 'Sure! {"next":[{"scenario":"sqli-canary","payloads":["sqli-canary.2","sqli-canary.1","DROP TABLE"]},{"scenario":"cmdi-canary","payloads":["cmdi-canary.1"]},{"scenario":"xss-canary","payloads":"all"}]}';
		expect(readPicks(text, ids, probes)).toEqual([{ scenario: "sqli-canary", payloads: ["sqli-canary.2"] }]);
		expect(readPicks("no json here", ids, probes)).toEqual([]);
	});

	it("builds the picks into scoped steps numbered after the plan, with a mocked model", async () => {
		const complete = jest.fn(async () => ({ text: '{"next":[{"scenario":"xss-canary","payloads":["xss-canary.2","xss-canary.3"]}]}', tokens: 42 }));
		const out = await planNext({ scope, scenarioIds: ids, steps: probes, reports: [], calls: 0, complete });
		expect(out).toMatchObject({ tokens: 42 });
		const steps = (out as { steps: { id: string; payloadId: string; method: string }[] }).steps;
		expect(steps.map((s) => s.payloadId)).toEqual(["xss-canary.2", "xss-canary.3"]);
		expect(steps.map((s) => s.id)).toEqual([String(probes.length + 1), String(probes.length + 2)]);
		expect(steps.every((s) => s.method === "GET")).toBe(true);
	});

	it("stops at the call limit without asking the model", async () => {
		const complete = jest.fn();
		expect(await planNext({ scope, scenarioIds: ids, steps: probes, reports: [], calls: MAX_ADAPTIVE_CALLS, complete })).toEqual({ refused: "limit" });
		expect(complete).not.toHaveBeenCalled();
	});
});
