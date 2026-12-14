/**
 * @jest-environment node
 *
 * SHIELD: hosted fair use — the AI analyst on Shield360's own model pauses
 * when the plan's monthly allowance is used, beside its own budget, and its
 * tokens are counted; on the organisation's own key neither happens.
 */
const { createAnalystDb } = require("../../../fixtures/analyst-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("ai", () => ({
	generateText: jest.fn(),
	stepCountIs: jest.fn((n: number) => ({ stepCount: n })),
	tool: (definition: unknown) => definition,
	jsonSchema: (schema: unknown) => schema,
}));
jest.mock("@/lib/platform/chat/stream", () => ({ getModelInstance: jest.fn(() => ({ modelId: "mock-model" })) }));
jest.mock("@/lib/platform/chat/config", () => ({ getChatConfigWithApiKey: jest.fn(), getChatConfig: jest.fn() }));
jest.mock("@/lib/platform/chat/litellm", () => ({ platformChatConfig: jest.fn(() => null) }));
jest.mock("@/lib/platform/chat/metering", () => ({ meterChatUsage: jest.fn(async () => true) }));
jest.mock("@/lib/platform/chat/tools", () => ({ getChatTools: jest.fn(() => ({})) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/collector/queries", () => ({ getVisibilityOptions: jest.fn(async () => ({ people: [], machines: [], pairs: [] })) }));
const mockCheck = jest.fn();
const mockRecord = jest.fn();
jest.mock("@/lib/billing/fair-use", () => ({
	checkPlatformAiAllowance: (...a: unknown[]) => mockCheck(...a),
	recordPlatformAiUsage: (...a: unknown[]) => mockRecord(...a),
}));

import { generateText } from "ai";
import { getChatConfigWithApiKey } from "@/lib/platform/chat/config";
import { processInvestigations } from "@/lib/platform/analyst/investigation/worker";
import { runAnalystTask } from "@/lib/platform/analyst/service";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const NOW = new Date("2026-10-01T12:00:00Z");
const DENIAL = { allowance: "platform_ai_tokens", allowed: 1000, used: 1000, retryAfterSeconds: 60 };
const MANAGED = { data: { id: "platform-litellm", provider: "litellm", model: "claude-sonnet-4-5", apiKey: "platform", vaultId: "", meta: "{}", managed: true } };
const OWN_KEY = { data: { provider: "anthropic", model: "claude-sonnet-4-5", apiKey: "k", vaultId: "v" } };

const task = () => ({
	organisationId: "org_a",
	databaseConfigId: "cfg_a",
	feature: "analyst.investigation" as const,
	subject: { type: "alert", id: "a1" },
	now: () => NOW,
	prepare: async () => ({ system: "s", brief: "b", inputSummary: {}, wrapUp: "w" }),
});

beforeEach(() => {
	jest.clearAllMocks();
	mocked(generateText).mockReset();
	mockHolder.db = createAnalystDb();
	mockHolder.db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a", environment: "production", createdAt: NOW, project: { organisationId: "org_a", isDefault: true } });
	mocked(generateText).mockResolvedValue({
		text: "## What happened\nok",
		finishReason: "stop",
		steps: [{ finishReason: "stop", toolResults: [] }],
		totalUsage: { inputTokens: 1000, outputTokens: 200 },
	});
	mockCheck.mockResolvedValue(null);
});

it("pauses on Shield360's model once the plan's allowance is used, without calling the model", async () => {
	mocked(getChatConfigWithApiKey).mockResolvedValue(MANAGED);
	mockCheck.mockResolvedValue(DENIAL);
	expect(await runAnalystTask(task())).toEqual({ status: "refused", reason: "plan_allowance" });
	expect(mockCheck).toHaveBeenCalledWith("org_a", "analyst");
	expect(generateText).not.toHaveBeenCalled();
	expect(mockHolder.db.analystRun.rows).toHaveLength(0);
});

it("records the investigation as skipped, with the reason the inbox explains", async () => {
	mocked(getChatConfigWithApiKey).mockResolvedValue(MANAGED);
	mockCheck.mockResolvedValue(DENIAL);
	mockHolder.db.alertEvent.rows.push({
		id: "alert_1",
		organisationId: "org_a",
		projectId: "proj_a",
		databaseConfigId: "cfg_a",
		ruleId: null,
		kind: "guard.sensitive_data",
		severity: "warning",
		title: "t",
		body: "b",
		link: null,
		dedupeKey: "k",
		openKey: "k",
		attributes: {},
		status: "firing",
		occurrences: 1,
		notifications: 0,
		firedAt: NOW,
		lastSeenAt: NOW,
		resolvedAt: null,
		acknowledgedAt: null,
		analystFindingId: null,
	});
	mockHolder.db.analystInvestigation.rows.push({
		id: "inv_1",
		organisationId: "org_a",
		alertEventId: "alert_1",
		alertDedupeKey: "k",
		status: "pending",
		reason: null,
		trigger: "auto",
		attempts: 0,
		lockedUntil: null,
		findingId: null,
		queuedAt: NOW,
		startedAt: null,
		finishedAt: null,
	});
	await processInvestigations({ now: NOW });
	expect(mockHolder.db.analystInvestigation.rows[0]).toMatchObject({ status: "skipped", reason: "plan_allowance" });
});

it("counts the tokens of a run on Shield360's model", async () => {
	mocked(getChatConfigWithApiKey).mockResolvedValue(MANAGED);
	expect(await runAnalystTask(task())).toMatchObject({ status: "ok" });
	expect(mockRecord).toHaveBeenCalledWith("org_a", expect.objectContaining({ tokens: 1200 }));
});

it("neither checks nor counts a run on the organization's own key", async () => {
	mocked(getChatConfigWithApiKey).mockResolvedValue(OWN_KEY);
	mockCheck.mockResolvedValue(DENIAL);
	expect(await runAnalystTask(task())).toMatchObject({ status: "ok" });
	expect(mockCheck).not.toHaveBeenCalled();
	expect(mockRecord).not.toHaveBeenCalled();
});

describe("where the limit comes from", () => {
	const recentRuns = (count: number, tokens = 0) => {
		for (let i = 0; i < count; i++) {
			mockHolder.db.analystRun.rows.push({
				id: `run_${i}`,
				organisationId: "org_a",
				feature: "analyst.investigation",
				startedAt: new Date(NOW.getTime() - 60_000),
				promptTokens: tokens,
				completionTokens: 0,
				costUsd: 0,
				outcome: "ok",
			});
		}
	};

	it("sets no cap of its own by default: on the organization's own key, past the old 20 runs an hour and $10 a day", async () => {
		mocked(getChatConfigWithApiKey).mockResolvedValue(OWN_KEY);
		recentRuns(25, 1_000_000);
		expect(await runAnalystTask(task())).toMatchObject({ status: "ok" });
	});

	it("on Shield360's model by default, the plan's allowance is the only limit", async () => {
		mocked(getChatConfigWithApiKey).mockResolvedValue(MANAGED);
		recentRuns(25, 1_000_000);
		expect(await runAnalystTask(task())).toMatchObject({ status: "ok" });
		mockCheck.mockResolvedValue(DENIAL);
		expect(await runAnalystTask(task())).toEqual({ status: "refused", reason: "plan_allowance" });
	});

	it("still applies a cap an administrator set, on either model", async () => {
		mockHolder.db.analystSettings.rows.push({ organisationId: "org_a", enabled: true, severityFloor: "warning", dailyTokenBudget: null, dailyCostBudgetUsd: null, hourlyRunCap: 2, pseudonymise: true });
		recentRuns(2);
		mocked(getChatConfigWithApiKey).mockResolvedValue(OWN_KEY);
		expect(await runAnalystTask(task())).toEqual({ status: "refused", reason: "hourly_cap" });
		mockHolder.db.analystSettings.rows[0].hourlyRunCap = null;
		mockHolder.db.analystSettings.rows[0].dailyTokenBudget = 0;
		mocked(getChatConfigWithApiKey).mockResolvedValue(MANAGED);
		expect(await runAnalystTask(task())).toEqual({ status: "refused", reason: "budget" });
		mockHolder.db.analystSettings.rows[0].dailyTokenBudget = null;
		mockHolder.db.analystSettings.rows[0].dailyCostBudgetUsd = 0;
		expect(await runAnalystTask(task())).toEqual({ status: "refused", reason: "budget" });
	});

	it.each(["analyst.builder", "analyst.story", "analyst.logs", "analyst.narrative", "analyst.auditor", "analyst.classification"] as const)(
		"meters %s against the plan's analyst allowance",
		async (feature) => {
			mocked(getChatConfigWithApiKey).mockResolvedValue(MANAGED);
			expect(await runAnalystTask({ ...task(), feature })).toMatchObject({ status: "ok" });
			expect(mockCheck).toHaveBeenCalledWith("org_a", "analyst");
			expect(mockRecord).toHaveBeenCalledWith("org_a", expect.objectContaining({ tokens: 1200 }));
		}
	);
});
