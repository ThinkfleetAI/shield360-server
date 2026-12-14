/**
 * @jest-environment node
 *
 * SHIELD: AI analyst — natural-language alert rules and dashboards. The
 * model's answer is only a draft: rules pass the save path's parser,
 * dashboards the import normalizer and the widget SQL validator, and nothing
 * is written. The description goes to the model pseudonymised; the run
 * record counts its length, never its text.
 */
const mockRun = jest.fn();
jest.mock("@/lib/platform/analyst/service", () => ({ runAnalystTask: (...a: unknown[]) => mockRun(...a) }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { draftAlertRule, draftDashboard, extractJson, parseDescription, validateDashboardDraft, validateRuleDraft } from "@/lib/platform/analyst/builder/draft";
import { Pseudonymiser } from "@/lib/platform/analyst/privacy";

const scope = { organisationId: "org", databaseConfigId: "cfg" };
const widget = (query: string, type = "LINE_CHART") => ({ title: "Errors", type, properties: { xAxis: "t", yAxis: "n" }, config: { query } });
const SAFE = "SELECT toStartOfMinute(Timestamp) AS t, count() AS n FROM otel_traces WHERE StatusCode = 'Error' AND Timestamp >= parseDateTimeBestEffort('{{filter.timeLimit.start}}') GROUP BY t";

beforeEach(() => mockRun.mockReset());

it("reads the JSON object out of a fenced or bare answer", () => {
	expect(extractJson('Here:\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
	expect(extractJson('x {"b":2} y')).toEqual({ b: 2 });
	expect(extractJson("no json")).toBeNull();
	expect(extractJson("{broken")).toBeNull();
});

it("checks the description", () => {
	expect(parseDescription({ description: "  alert me on errors " })).toBe("alert me on errors");
	expect(parseDescription({ description: "x" })).toBeNull();
	expect(parseDescription({ description: "y".repeat(1001) })).toBeNull();
	expect(parseDescription(null)).toBeNull();
});

it("validates a rule draft with the save path's parser, and refuses an unknown type or bad params", () => {
	const ok = validateRuleDraft({ name: "Checkout errors", type: "span_health", params: { metric: "error_rate", threshold: 0.05 }, severity: "critical", cooldownMinutes: 10, explanation: "Fires on errors." });
	expect(ok).toMatchObject({ ok: true, draft: { input: { name: "Checkout errors", type: "span_health", severity: "critical", cooldownMinutes: 10 } } });
	expect(validateRuleDraft({ name: "X", type: "drop_tables", params: {} }).ok).toBe(false);
	expect(validateRuleDraft({ name: "X", type: "spend_over", params: { amount: -5 } }).ok).toBe(false);
	expect(validateRuleDraft("nope").ok).toBe(false);
});

it("validates a dashboard draft like an import, and refuses unsafe SQL, unknown widgets and too many", () => {
	const ok = validateDashboardDraft({ title: "Errors", widgets: { w1: widget(SAFE) } });
	expect(ok).toMatchObject({ ok: true, draft: { widgets: [{ key: "w1", type: "LINE_CHART" }] } });
	if (ok.ok) expect(ok.draft.dashboard).toMatchObject({ title: "Errors", isPinned: false, isMainDashboard: false });
	expect(validateDashboardDraft({ title: "X", widgets: { w1: widget("DROP TABLE otel_traces") } }).ok).toBe(false);
	expect(validateDashboardDraft({ title: "X", widgets: { w1: widget("SELECT 1; SELECT 2") } }).ok).toBe(false);
	expect(validateDashboardDraft({ title: "X", widgets: { w1: widget("SELECT * FROM system.users") } }).ok).toBe(false);
	expect(validateDashboardDraft({ title: "X", widgets: { w1: widget(SAFE, "IFRAME") } }).ok).toBe(false);
	expect(validateDashboardDraft({ title: "X", widgets: {} }).ok).toBe(false);
	const many = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`w${i}`, widget(SAFE)]));
	expect(validateDashboardDraft({ title: "X", widgets: many }).ok).toBe(false);
	expect(validateDashboardDraft({ widgets: { w1: widget(SAFE) } }).ok).toBe(false);
});

describe("drafting", () => {
	it("sends the description pseudonymised in one bounded call, and records only its length", async () => {
		mockRun.mockImplementationOnce(async (task: any) => {
			const p = new Pseudonymiser(true);
			p.alias("person", "ana.lima@acme.test");
			const prepared = await task.prepare({ pseudonymiser: p, settings: {} });
			expect(prepared.brief).not.toContain("ana.lima@acme.test");
			expect(JSON.stringify(prepared.inputSummary)).not.toContain("checkout");
			expect(prepared.inputSummary).toMatchObject({ kind: "rule" });
			expect(task).toMatchObject({ feature: "analyst.builder", maxSteps: 1 });
			return { status: "ok", runId: "r", text: '{"name":"Checkout errors","type":"span_health","params":{"metric":"error_rate","threshold":0.05},"severity":"warning","cooldownMinutes":5}', subjects: [], provider: "anthropic", model: "claude", promptTokens: 1, completionTokens: 1, costUsd: 0, steps: 1, wrappedUp: false };
		});
		const out = await draftAlertRule(scope, "tell ana.lima@acme.test when checkout errors pass 5%");
		expect(out).toMatchObject({ status: "ok", draft: { input: { type: "span_health" } } });
	});

	it("passes refusals and invalid drafts through, saving nothing", async () => {
		mockRun.mockResolvedValueOnce({ status: "refused", reason: "budget" });
		expect(await draftDashboard(scope, "latency per service")).toEqual({ status: "refused", reason: "budget" });
		mockRun.mockResolvedValueOnce({ status: "ok", runId: "r", text: '{"title":"X","widgets":{"w1":{"type":"TABLE","config":{"query":"DELETE FROM otel_traces"}}}}', subjects: [], model: "claude" });
		expect(await draftDashboard(scope, "latency per service")).toMatchObject({ status: "invalid" });
	});
});
