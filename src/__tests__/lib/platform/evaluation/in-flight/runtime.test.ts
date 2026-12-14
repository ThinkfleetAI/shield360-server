/**
 * @jest-environment node
 *
 * SHIELD: in-flight evaluation, end to end from the retention tap to the
 * ClickHouse writes, with the judge mocked:
 *
 *   - with content not stored, a selected span is judged and only scores,
 *     labels and cleaned explanations are written — no content, even when
 *     the judge quotes it — and the buffer is empty afterwards;
 *   - with content stored (opted in) nothing happens here: the scheduled
 *     evaluation reads stored spans as before;
 *   - spans sampled out, over budget or failing are recorded as such.
 */
jest.mock("@/lib/platform/evaluation/run-evaluation", () => ({ runEvaluation: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({
	dataCollector: jest.fn(),
	intelligenceDataCollector: jest.fn(),
	OTEL_TRACES_TABLE_NAME: "otel_traces",
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/platform/evaluation/config", () => ({ getEvaluationConfig: jest.fn(), getEvaluationConfigById: jest.fn(), getEvaluationConfigByDbConfigId: jest.fn() }));
jest.mock("@/lib/platform/cron-log", () => ({ getLastRunCronLogByCronId: jest.fn(), getLastFailureCronLogBySpanId: jest.fn(), insertCronLog: jest.fn() }));
jest.mock("@/lib/db-config", () => ({ getDBConfigById: jest.fn(), getDBConfigByIdInternal: jest.fn() }));
jest.mock("@/lib/platform/traces/read", () => ({ getTraceSpanRecord: jest.fn() }));
jest.mock("@/helpers/server/platform", () => ({ getFilterPreviousParams: jest.fn((p) => p) }));
jest.mock("@/helpers/server/trace", () => ({ getTraceMappingKeyFullPath: jest.fn((key: string) => `Events.Attributes[0].${key}`) }));
jest.mock("@/lib/platform/evaluation/rule-engine-context", () => ({
	getContextFromRuleEngineForTrace: jest.fn().mockResolvedValue({ contextContents: [], matchingRuleIds: [], contextEntityIds: [] }),
	getContextFromRulesWithPriority: jest.fn().mockResolvedValue({ contextContents: [], matchingRuleIds: [], contextEntityIds: [] }),
}));
jest.mock("@/lib/platform/rule-engine/evaluate", () => ({ evaluateRules: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/evaluation/evaluation-type-defaults", () => ({ getEvaluationTypeDefaultPrompts: jest.fn().mockResolvedValue({}) }));
jest.mock("@/lib/platform/providers/provider-registry", () => ({ ProviderRegistry: { getModel: jest.fn() } }));

import { dataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import { runEvaluation } from "@/lib/platform/evaluation/run-evaluation";
import { evaluateTraceRow } from "@/lib/platform/evaluation";
import { handleInFlightContent, inFlightRuntime, resetInFlightRuntime, type TenantInFlightSettings } from "@/lib/platform/evaluation/in-flight";
import { shouldAutoEvaluateSpan } from "@/lib/platform/evaluation/sampling";
import type { InFlightContent, InFlightSpan } from "@/lib/platform/retention/in-flight";

const PROMPT = "What is the refund policy for order 4471 placed by Jane Example at jane@example.com";
const RESPONSE = "Refunds for order 4471 are available within ninety days of delivery to the original card";
const TENANT = "db-1";

const notStored = { storeContent: false, storeToolContent: false, storeSensitiveValues: false, storeFreeText: false, storeActions: false, maskPii: true };

const span = (spanId: string): InFlightSpan => ({
	traceId: "ab".repeat(16),
	spanId,
	name: "chat gpt-4o",
	kind: "3",
	statusCode: "1",
	startTime: "2026-10-01 10:00:00.000000000",
	attributes: { "gen_ai.operation.name": "chat", "gen_ai.request.model": "gpt-4o" },
	resourceAttributes: { "service.name": "support-bot" },
	content: [
		{ family: "prompt", key: "gen_ai.input.messages", location: "span", text: PROMPT },
		{ family: "prompt", key: "gen_ai.output.messages", location: "span", text: RESPONSE },
	],
});

const content = (spans: InFlightSpan[], settings = notStored): InFlightContent => ({ tenantId: TENANT, signal: "traces", settings, items: [], spans });

const settings = (over: Partial<TenantInFlightSettings> = {}): TenantInFlightSettings => ({
	config: {
		id: "cfg",
		provider: "openai",
		model: "gpt-4o-mini",
		databaseConfigId: TENANT,
		auto: true,
		secret: { value: "judge-key" },
		evaluationTypes: [{ id: "hallucination", enabled: true, defaultPrompt: "[Hallucination evaluation context]" }],
	} as never,
	sampleRate: 1,
	caps: { perMinute: 60, dailyCalls: 100, dailyCostUsd: 0 },
	...over,
});

let loadSettings: jest.Mock;

function writes(): string {
	const all = [...(dataCollector as jest.Mock).mock.calls, ...(intelligenceDataCollector as jest.Mock).mock.calls]
		.filter(([, kind]) => kind === "insert")
		.map(([params]) => params);
	return JSON.stringify(all);
}

const coverageRows = () =>
	(intelligenceDataCollector as jest.Mock).mock.calls.filter(([p, kind]) => kind === "insert" && p.table === "shield360_evaluation_coverage").flatMap(([p]) => p.values);

async function settle(runtime = inFlightRuntime()) {
	for (let i = 0; i < 50; i += 1) {
		await new Promise((r) => setImmediate(r));
		const s = runtime.buffer.stats();
		if (s.queued === 0 && s.running === 0) break;
	}
	await runtime.recorder.flush();
}

beforeEach(() => {
	jest.clearAllMocks();
	resetInFlightRuntime();
	(dataCollector as jest.Mock).mockImplementation(async (_p: unknown, kind: string) => (kind === "insert" ? { err: null } : { data: [{ calls: 0, cost: 0 }] }));
	(intelligenceDataCollector as jest.Mock).mockResolvedValue({ err: null });
	(runEvaluation as jest.Mock).mockResolvedValue({
		success: true,
		result: [
			{
				evaluation: "Hallucination",
				classification: "factual_inaccuracy",
				// A judge that quotes despite being told not to.
				explanation: `The response says "${RESPONSE}" but the user asked ${PROMPT}`,
				verdict: "yes",
				score: 0.8,
			},
		],
	});
	loadSettings = jest.fn().mockResolvedValue(settings());
	inFlightRuntime({ loadSettings, evaluate: evaluateTraceRow });
});

afterAll(() => resetInFlightRuntime());

it("judges a span as it arrives and writes no content anywhere", async () => {
	await handleInFlightContent(content([span("0000000000000001")]));
	await settle();

	expect(runEvaluation).toHaveBeenCalledWith(expect.objectContaining({ prompt: PROMPT, response: RESPONSE, forbidQuotes: true }));
	const written = writes();
	expect(written).toContain("shield360_evaluation");
	expect(written).not.toContain("refund policy");
	expect(written).not.toContain("ninety days");
	expect(written).not.toContain("jane@example.com");
	expect(written).not.toContain("Jane Example");
	const insert = (dataCollector as jest.Mock).mock.calls.find(([p, kind]) => kind === "insert" && p.table === "shield360_evaluation")[0];
	expect(insert.values[0]).toMatchObject({
		span_id: "0000000000000001",
		meta: expect.objectContaining({ source: "in_flight", contentStored: "no", traceId: "ab".repeat(16) }),
		"evaluationData.classification": ["factual_inaccuracy"],
		"evaluationData.verdict": ["yes"],
		scores: { Hallucination: 0.8 },
	});
	expect(coverageRows()).toEqual([expect.objectContaining({ span_id: "0000000000000001", outcome: "evaluated", reason: "judged" })]);
	expect(inFlightRuntime().buffer.stats()).toMatchObject({ queued: 0, running: 0, evaluated: 1 });
});

it("does nothing when content is stored: the scheduled evaluation reads it back", async () => {
	await handleInFlightContent(content([span("0000000000000001")], { ...notStored, storeContent: true }));
	await settle();
	expect(loadSettings).not.toHaveBeenCalled();
	expect(runEvaluation).not.toHaveBeenCalled();
	expect(writes()).toBe("[]");
	expect(inFlightRuntime().buffer.stats().offered).toBe(0);
});

it("buffers nothing for an environment without automatic evaluation, or for other operations", async () => {
	loadSettings.mockResolvedValue(null);
	await handleInFlightContent(content([span("0000000000000001")]));
	const embed = { ...span("0000000000000002"), attributes: { "gen_ai.operation.name": "embeddings" } };
	await handleInFlightContent(content([embed]));
	await settle();
	expect(inFlightRuntime().buffer.stats().offered).toBe(0);
	expect(runEvaluation).not.toHaveBeenCalled();
});

it("records spans sampled out without buffering their content", async () => {
	loadSettings.mockResolvedValue(settings({ sampleRate: 0.5 }));
	const ids = Array.from({ length: 12 }, (_, i) => (i + 1).toString(16).padStart(16, "0"));
	await handleInFlightContent(content(ids.map(span)));
	await settle();
	const outside = ids.filter((id) => !shouldAutoEvaluateSpan(id, 0.5));
	expect(inFlightRuntime().buffer.stats().offered).toBe(ids.length - outside.length);
	expect(coverageRows().filter((r: { outcome: string }) => r.outcome === "skipped").map((r: { span_id: string }) => r.span_id)).toEqual(outside);
	expect(JSON.stringify(coverageRows())).not.toContain("refund");
});

it("checks the budget before calling the judge", async () => {
	loadSettings.mockResolvedValue(settings({ caps: { perMinute: 60, dailyCalls: 0, dailyCostUsd: 0 } }));
	await handleInFlightContent(content([span("0000000000000001")]));
	await settle();
	expect(runEvaluation).not.toHaveBeenCalled();
	expect(coverageRows()).toEqual([expect.objectContaining({ outcome: "capped", reason: "daily_calls" })]);
});

it("records a judge failure and still lets the content go", async () => {
	(runEvaluation as jest.Mock).mockResolvedValue({ success: false, error: `provider echoed ${PROMPT}` });
	await handleInFlightContent(content([span("0000000000000001")]));
	await settle();
	expect(coverageRows()).toEqual([expect.objectContaining({ outcome: "failed", reason: "judge_error" })]);
	expect(writes()).not.toContain("refund policy");
	expect(inFlightRuntime().buffer.stats()).toMatchObject({ queued: 0, running: 0, failed: 1 });
});
