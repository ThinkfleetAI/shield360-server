/**
 * @jest-environment node
 *
 * The AI analyst's alert investigations, end to end against an in-memory
 * database and a mocked model: what the model is sent (no names, no content,
 * no credentials — asserted on the exact messages passed to generateText),
 * the tools it is offered, the budget and hourly cap, the wrap-up call when
 * the steps run out, failures and retries, the timeout, the finding and the
 * alert it is linked to, the run record, metering, and the "Investigation
 * ready" follow-up that carries no personal data.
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
const spendExecute = jest.fn();
jest.mock("@/lib/platform/chat/tools", () => ({
	getChatTools: jest.fn(() => ({
		get_spend_report: { description: "Spend", inputSchema: { type: "object" }, execute: (...args: unknown[]) => spendExecute(...args) },
		create_rule: { description: "Create a rule", inputSchema: { type: "object" }, execute: jest.fn() },
		query_telemetry: { description: "Read traces", inputSchema: { type: "object" }, execute: jest.fn() },
		delete_vault_secret: { description: "Delete a secret", inputSchema: { type: "object" }, execute: jest.fn() },
	})),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
const visibilityOptions = jest.fn();
jest.mock("@/lib/platform/collector/queries", () => ({ getVisibilityOptions: (...args: unknown[]) => visibilityOptions(...args) }));

import { generateText } from "ai";
import { getChatConfigWithApiKey } from "@/lib/platform/chat/config";
import { meterChatUsage } from "@/lib/platform/chat/metering";
import { processInvestigations } from "@/lib/platform/analyst/investigation/worker";
import { runAnalystTask } from "@/lib/platform/analyst/service";
import { INVESTIGATION_WRAP_UP } from "@/lib/platform/analyst/investigation/prompt";
import { buildMessage } from "@/lib/alerts/delivery";
import { formatEmail, formatSlack } from "@/lib/alerts/channels/format";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const NOW = new Date("2026-10-01T12:00:00Z");

const ALERT_TITLE = "Ana Lima (ana.lima@acme.test) pasted card numbers into ChatGPT";
const SECRETS = ["Ana", "ana.lima", "acme.test", "4111", "CONFIDENTIAL", "sk-live", "ana-macbook", "contract"];

function seedAlert(patch: Record<string, unknown> = {}) {
	const row = {
		id: `alert_${mockHolder.db.alertEvent.rows.length + 1}`,
		organisationId: "org_a",
		projectId: "proj_a",
		databaseConfigId: "cfg_a",
		ruleId: null,
		kind: "guard.sensitive_data",
		severity: "warning",
		title: ALERT_TITLE,
		body: "A guard blocked 4 requests from ana.lima@acme.test.",
		link: "/compliance/data-protection",
		dedupeKey: "guard:ana",
		openKey: "guard:ana",
		attributes: {
			user: "ana.lima@acme.test",
			host_name: "ana-macbook",
			tool: "chatgpt",
			blocked: 4,
			matched_text: "4111 1111 1111 1111",
			prompt: "Here is the CONFIDENTIAL contract",
			api_key: "sk-live-0123456789abcdef",
		},
		status: "firing",
		value: null,
		occurrences: 3,
		notifications: 1,
		firedAt: new Date(NOW.getTime() - 10 * 60_000),
		lastSeenAt: new Date(NOW.getTime() - 60_000),
		resolvedAt: null,
		acknowledgedAt: null,
		analystFindingId: null,
		...patch,
	};
	mockHolder.db.alertEvent.rows.push(row);
	return row;
}

function queue(alertId: string, patch: Record<string, unknown> = {}) {
	const row = {
		id: `inv_${alertId}`,
		organisationId: "org_a",
		alertEventId: alertId,
		alertDedupeKey: "guard:ana",
		status: "pending",
		reason: null,
		trigger: "auto",
		attempts: 0,
		lockedUntil: null,
		findingId: null,
		queuedAt: new Date(NOW.getTime() - 5 * 60_000),
		startedAt: null,
		finishedAt: null,
		...patch,
	};
	mockHolder.db.analystInvestigation.rows.push(row);
	return row;
}

/** The answer a model gives, in the sections the prompt asks for. */
const ANSWER = "## What happened\nperson-1 hit the guard 4 times.\n## Confidence\nhigh, the counts agree.";

function answers(...texts: string[]) {
	for (const text of texts) {
		mocked(generateText).mockImplementationOnce(async () => ({
			text,
			finishReason: "stop",
			steps: [{ finishReason: "stop", toolResults: [] }],
			totalUsage: { inputTokens: 1000, outputTokens: 200 },
		}));
	}
}

/** Everything the model was sent, across every call. */
const sentToModel = () => JSON.stringify(mocked(generateText).mock.calls.map(([call]) => ({ system: call.system, messages: call.messages })));

beforeEach(() => {
	jest.clearAllMocks();
	mocked(generateText).mockReset();
	mockHolder.db = createAnalystDb();
	mockHolder.db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a", environment: "production", createdAt: NOW, project: { organisationId: "org_a", isDefault: true } });
	mockHolder.db.databaseConfig.rows.push({ id: "cfg_b", projectId: "proj_b", environment: "production", createdAt: NOW, project: { organisationId: "org_b", isDefault: true } });
	mocked(getChatConfigWithApiKey).mockResolvedValue({ data: { provider: "anthropic", model: "claude-sonnet-4-5", apiKey: "k", vaultId: "v" } });
	visibilityOptions.mockResolvedValue({ people: [], machines: [], pairs: [] });
	spendExecute.mockResolvedValue({
		success: true,
		groups: [{ label: "ana.lima@acme.test", userName: "ana.lima@acme.test", apiEquivalent: 12.5 }],
		prompt: "Here is the CONFIDENTIAL contract",
	});
});

describe("what the model is sent", () => {
	it("is metadata with people aliased: no names, content or credentials, in the brief or in tool results", async () => {
		const alert = seedAlert();
		queue(alert.id);
		let toolResult: unknown;
		mocked(generateText).mockImplementationOnce(async (call: any) => {
			toolResult = await call.tools.get_spend_report.execute({ dimension: "user" }, {});
			return { text: ANSWER, finishReason: "stop", steps: [{ finishReason: "stop", toolResults: [] }], totalUsage: { inputTokens: 1000, outputTokens: 200 } };
		});

		const summary = await processInvestigations({ now: NOW });
		expect(summary).toMatchObject({ claimed: 1, done: 1 });

		const [call] = mocked(generateText).mock.calls[0];
		const sent = sentToModel();
		for (const secret of SECRETS) expect(sent).not.toContain(secret);
		expect(sent).toContain("person-1");
		expect(sent).toContain("machine-1");
		expect(sent).toContain("chatgpt");
		expect(sent).toContain('\\"blocked\\":4');
		const toolText = JSON.stringify(toolResult);
		for (const secret of SECRETS) expect(toolText).not.toContain(secret);
		expect(toolText).toContain("person-1");

		// Read-only, aggregate tools only: none of Rex's that change things or read contents.
		expect(Object.keys(call.tools).sort()).toEqual([
			"get_alert_history",
			"get_app_health",
			"get_app_logs",
			"get_behavior_findings",
			"get_error_issues",
			"get_recent_changes",
			"get_related_alerts",
			"get_spend_report",
		]);
		expect(call.stopWhen).toEqual({ stepCount: 10 });
		expect(call.maxOutputTokens).toBeGreaterThan(0);
		expect(call.abortSignal).toBeDefined();
	});

	it("sends names, never content, when the organization turns pseudonymization off", async () => {
		mockHolder.db.analystSettings.rows.push({ organisationId: "org_a", enabled: true, severityFloor: "warning", dailyTokenBudget: 1e6, dailyCostBudgetUsd: 10, hourlyRunCap: 20, pseudonymise: false, updatedAt: NOW });
		const alert = seedAlert();
		queue(alert.id);
		answers(ANSWER);
		await processInvestigations({ now: NOW });
		const sent = sentToModel();
		expect(sent).toContain("ana.lima@acme.test");
		for (const secret of ["4111", "CONFIDENTIAL", "sk-live"]) expect(sent).not.toContain(secret);
	});
});

describe("names in free text", () => {
	const TITLE = "Bo Chen exported Q3 forecasts from finance-ws-7 to an AI tool";
	const BODY = "Flagged 2 uploads; carla.diaz@acme.test was copied. Ticket #4411 opened.";

	beforeEach(() => {
		// The tenant's roster: the collector, an enrolled device, a seat with a display name, the inventory.
		visibilityOptions.mockResolvedValue({ people: ["dan.ruiz"], machines: ["finance-ws-7"], pairs: [] });
		mockHolder.db.collectorDevice.rows.push({ databaseConfigId: "cfg_a", username: "bo.chen", hostname: "bo-laptop" });
		mockHolder.db.collectorDevice.rows.push({ databaseConfigId: "cfg_b", username: "zed.other", hostname: "other-host" });
		mockHolder.db.subscriptionSeat.rows.push({ userName: "bo.chen", displayName: "Bo Chen", subscription: { databaseConfigId: "cfg_a" } });
		mockHolder.db.aiInventoryRecord.rows.push({ databaseConfigId: "cfg_a", owner: "Erin Walsh", businessOwner: "" });
	});

	it("aliases a name and machine that appear only in the title, and an email only in the body, altering nothing else", async () => {
		const alert = seedAlert({ title: TITLE, body: BODY, attributes: { tool: "chatgpt", uploads: 2 } });
		queue(alert.id);
		answers(ANSWER);
		await processInvestigations({ now: NOW });

		const brief = mocked(generateText).mock.calls[0][0].messages[0].content as string;
		const title = /- Title: (person-\d) exported Q3 forecasts from (machine-\d) to an AI tool\n/.exec(brief);
		const details = /- Details: Flagged 2 uploads; (person-\d) was copied\. Ticket #4411 opened\.\n/.exec(brief);
		expect(title).not.toBeNull();
		expect(details).not.toBeNull();
		expect(title![1]).not.toBe(details![1]);
		for (const name of ["Bo", "Chen", "finance-ws-7", "carla", "acme"]) expect(brief).not.toContain(name);
		// The roster was the run's own environment's, and only people who appeared got an alias.
		expect(visibilityOptions).toHaveBeenCalledWith(expect.anything(), "cfg_a");
		const [finding] = mockHolder.db.analystFinding.rows;
		expect(finding.subjects.map((s: any) => s.key).sort()).toEqual(["bo.chen", "carla.diaz@acme.test", "finance-ws-7"]);
		expect(finding.title).toBe(`Investigation: ${title![1]} exported Q3 forecasts from ${title![2]} to an AI tool`);
	});

	it("aliases roster names in tool results the same way", async () => {
		const alert = seedAlert({ title: "Spend rose", body: null, attributes: {} });
		queue(alert.id);
		spendExecute.mockResolvedValue({ success: true, summary: "Erin Walsh and Dan Ruiz approved; bo.chen did not.", groups: [] });
		let toolResult: unknown;
		mocked(generateText).mockImplementationOnce(async (call: any) => {
			toolResult = await call.tools.get_spend_report.execute({}, {});
			return { text: ANSWER, finishReason: "stop", steps: [], totalUsage: { inputTokens: 1, outputTokens: 1 } };
		});
		await processInvestigations({ now: NOW });
		expect((toolResult as any).summary).toBe("person-1 and person-2 approved; person-3 did not.");
	});

	it("still runs when a roster source fails", async () => {
		visibilityOptions.mockRejectedValue(new Error("ClickHouse is down"));
		const alert = seedAlert({ title: TITLE, body: null, attributes: {} });
		queue(alert.id);
		answers(ANSWER);
		expect((await processInvestigations({ now: NOW })).done).toBe(1);
		const brief = mocked(generateText).mock.calls[0][0].messages[0].content as string;
		expect(brief).toContain("- Title: person-1 exported Q3 forecasts from finance-ws-7 to an AI tool");
	});
});

describe("a finished investigation", () => {
	it("is stored as a finding linked to the alert, with aliases in its text and the mapping beside it", async () => {
		const alert = seedAlert();
		queue(alert.id);
		answers(ANSWER);
		await processInvestigations({ now: NOW });

		const [finding] = mockHolder.db.analystFinding.rows;
		expect(finding).toMatchObject({
			organisationId: "org_a",
			databaseConfigId: "cfg_a",
			kind: "investigation",
			severity: "warning",
			confidence: "high",
			sourceType: "alert",
			sourceId: alert.id,
			alertEventId: alert.id,
			dedupeKey: `investigation:${alert.id}`,
			model: "claude-sonnet-4-5",
		});
		expect(finding.title).not.toMatch(/ana/i);
		expect(finding.title).toContain("person-1");
		expect(finding.subjects).toEqual(expect.arrayContaining([{ alias: "person-1", type: "person", key: "ana.lima@acme.test" }]));
		expect(finding.evidence.links[0].href).toBe(`/alerts?status=all#${alert.id}`);

		expect(mockHolder.db.alertEvent.rows[0].analystFindingId).toBe(finding.id);
		expect(mockHolder.db.analystInvestigation.rows[0]).toMatchObject({ status: "done", findingId: finding.id, lockedUntil: null });
	});

	it("is recorded as a run — model, tokens, cost, outcome — without the prompt, and metered", async () => {
		const alert = seedAlert();
		queue(alert.id);
		answers(ANSWER);
		await processInvestigations({ now: NOW });

		const [run] = mockHolder.db.analystRun.rows;
		expect(run).toMatchObject({
			organisationId: "org_a",
			feature: "analyst.investigation",
			subjectType: "alert",
			subjectId: alert.id,
			provider: "anthropic",
			model: "claude-sonnet-4-5",
			promptTokens: 1000,
			completionTokens: 200,
			outcome: "ok",
			errorCode: null,
		});
		expect(run.costUsd).toBeCloseTo((1000 * 0.003 + 200 * 0.015) / 1000);
		expect(run.inputSummary).toMatchObject({ alertKind: "guard.sensitive_data", pseudonymised: true, subjects: 2, wrappedUp: false });
		expect(run.inputSummary.fieldsWithheld).toBeGreaterThanOrEqual(3);
		const recorded = JSON.stringify(run);
		for (const secret of SECRETS) expect(recorded).not.toContain(secret);
		expect(recorded).not.toContain("Investigate this Shield360 alert");

		expect(meterChatUsage).toHaveBeenCalledWith(
			expect.objectContaining({ organisationId: "org_a", feature: "analyst.investigation", promptTokens: 1000, completionTokens: 200, idempotencyKey: run.id })
		);
	});

	it("queues an 'Investigation ready' follow-up to the chat and email channels told about the alert, and nowhere else", async () => {
		const alert = seedAlert();
		queue(alert.id);
		for (const [id, type] of [["ch_email", "email"], ["ch_slack", "slack"], ["ch_pd", "pagerduty"], ["ch_hook", "webhook"], ["ch_teams_off", "teams"]] as const) {
			mockHolder.db.alertDelivery.rows.push({
				id: `d_${id}`,
				organisationId: "org_a",
				alertEventId: alert.id,
				channelId: id,
				ruleId: "rule_1",
				action: "fire",
				sequence: 1,
				status: "sent",
				nextAttemptAt: new Date(NOW.getTime() - 60_000),
				channel: { organisationId: "org_a", enabled: id !== "ch_teams_off", type },
			});
		}
		answers(ANSWER);
		await processInvestigations({ now: NOW });
		const followUps = mockHolder.db.alertDelivery.rows.filter((d: any) => d.action === "investigation");
		expect(followUps.map((d: any) => d.channelId).sort()).toEqual(["ch_email", "ch_slack"]);
		expect(followUps.every((d: any) => d.sequence === 1 && d.nextAttemptAt >= NOW)).toBe(true);
	});

	it("says only that an investigation is ready, with a link — no title, body or attributes", () => {
		const message = buildMessage(
			{
				id: "alert_1",
				kind: "guard.sensitive_data",
				severity: "warning",
				status: "firing",
				title: ALERT_TITLE,
				body: "from ana.lima@acme.test",
				link: "/compliance/data-protection",
				firedAt: NOW,
				resolvedAt: null,
				occurrences: 3,
				value: null,
				projectId: "proj_a",
				attributes: { user: "ana.lima@acme.test" },
				analystFindingId: "finding_9",
			},
			"investigation",
			"delivery_1",
			"Production",
			"https://app.shield360.test"
		);
		expect(message).toMatchObject({ title: "Investigation ready", body: null, attributes: {}, url: "https://app.shield360.test/analyst/findings?finding=finding_9" });
		const rendered = JSON.stringify([formatSlack(message), formatEmail(message)]);
		expect(rendered).toContain("Investigation ready");
		expect(rendered).not.toMatch(/\bana\b|lima|acme|card numbers/i);
	});
});

describe("when the steps run out", () => {
	it("asks once more, without tools, for an answer from what was gathered", async () => {
		const alert = seedAlert();
		queue(alert.id);
		mocked(generateText).mockImplementationOnce(async () => ({
			text: "",
			finishReason: "tool-calls",
			steps: [
				{ finishReason: "tool-calls", toolResults: [{ toolName: "get_related_alerts", output: { success: true, alerts: [{ kind: "spend.spike", user: "person-1" }] } }] },
				{ finishReason: "tool-calls", toolResults: [] },
			],
			totalUsage: { inputTokens: 3000, outputTokens: 100 },
		}));
		answers(ANSWER);
		await processInvestigations({ now: NOW });

		expect(generateText).toHaveBeenCalledTimes(2);
		const [wrap] = mocked(generateText).mock.calls[1];
		expect(wrap.tools).toBeUndefined();
		expect(wrap.stopWhen).toBeUndefined();
		const content = wrap.messages[0].content as string;
		expect(content).toContain(INVESTIGATION_WRAP_UP);
		expect(content).toContain("get_related_alerts");
		expect(content).toContain("spend.spike");
		for (const secret of SECRETS) expect(content).not.toContain(secret);

		expect(mockHolder.db.analystFinding.rows[0].summary).toContain("person-1 hit the guard");
		expect(mockHolder.db.analystRun.rows[0]).toMatchObject({ promptTokens: 4000, completionTokens: 300, steps: 3 });
		expect(mockHolder.db.analystRun.rows[0].inputSummary.wrappedUp).toBe(true);
	});
});

describe("budgets and caps", () => {
	it("skips the run, without calling the model, once today's token budget is spent", async () => {
		mockHolder.db.analystSettings.rows.push({ organisationId: "org_a", enabled: true, severityFloor: "warning", dailyTokenBudget: 5000, dailyCostBudgetUsd: 10, hourlyRunCap: 20, pseudonymise: true, updatedAt: NOW });
		mockHolder.db.analystRun.rows.push({ id: "old", organisationId: "org_a", startedAt: new Date(NOW.getTime() - 3 * 3_600_000), promptTokens: 4000, completionTokens: 1000, costUsd: 0.1 });
		const alert = seedAlert();
		queue(alert.id);
		const summary = await processInvestigations({ now: NOW });
		expect(summary.skipped).toBe(1);
		expect(generateText).not.toHaveBeenCalled();
		expect(mockHolder.db.analystInvestigation.rows[0]).toMatchObject({ status: "skipped", reason: "budget" });
		expect(mockHolder.db.analystRun.rows).toHaveLength(1);
	});

	it("skips once today's cost budget is spent, counting only today", async () => {
		mockHolder.db.analystSettings.rows.push({ organisationId: "org_a", enabled: true, severityFloor: "warning", dailyTokenBudget: 1e9, dailyCostBudgetUsd: 1, hourlyRunCap: 20, pseudonymise: true, updatedAt: NOW });
		mockHolder.db.analystRun.rows.push({ id: "yesterday", organisationId: "org_a", startedAt: new Date("2026-09-30T23:00:00Z"), promptTokens: 1, completionTokens: 1, costUsd: 50 });
		const first = seedAlert();
		queue(first.id);
		answers(ANSWER);
		expect((await processInvestigations({ now: NOW })).done).toBe(1);

		mockHolder.db.analystRun.rows.push({ id: "pricey", organisationId: "org_a", startedAt: NOW, promptTokens: 1, completionTokens: 1, costUsd: 1 });
		const second = seedAlert({ dedupeKey: "guard:other", openKey: "guard:other" });
		queue(second.id, { alertDedupeKey: "guard:other" });
		expect((await processInvestigations({ now: NOW })).skipped).toBe(1);
		expect(mockHolder.db.analystInvestigation.rows[1]).toMatchObject({ status: "skipped", reason: "budget" });
	});

	it("holds runs past the hourly cap in the queue for a later tick", async () => {
		mockHolder.db.analystSettings.rows.push({ organisationId: "org_a", enabled: true, severityFloor: "warning", dailyTokenBudget: 1e9, dailyCostBudgetUsd: 1e3, hourlyRunCap: 2, pseudonymise: true, updatedAt: NOW });
		for (let i = 0; i < 4; i++) {
			const alert = seedAlert({ id: `alert_s${i}`, dedupeKey: `k${i}`, openKey: `k${i}` });
			queue(alert.id, { alertDedupeKey: `k${i}`, queuedAt: new Date(NOW.getTime() - (10 - i) * 60_000) });
		}
		answers(ANSWER, ANSWER);
		const summary = await processInvestigations({ now: NOW, limit: 4 });
		expect(summary).toMatchObject({ claimed: 4, done: 2, deferred: 2 });
		expect(generateText).toHaveBeenCalledTimes(2);
		const statuses = mockHolder.db.analystInvestigation.rows.map((r: any) => r.status);
		expect(statuses).toEqual(["done", "done", "pending", "pending"]);
	});

	it("skips, saying why, when the analyst is off or no model is configured", async () => {
		mocked(getChatConfigWithApiKey).mockResolvedValue({ err: "Chat configuration not found." });
		const alert = seedAlert();
		queue(alert.id);
		await processInvestigations({ now: NOW });
		expect(mockHolder.db.analystInvestigation.rows[0]).toMatchObject({ status: "skipped", reason: "no_model" });
		expect(generateText).not.toHaveBeenCalled();
	});
});

describe("failures", () => {
	it("retries a rate-limited run once, later, then fails it — and never touches the alert", async () => {
		const alert = seedAlert();
		queue(alert.id);
		mocked(generateText).mockRejectedValue(Object.assign(new Error("429 from provider: key sk-live-xyz"), { statusCode: 429 }));

		expect((await processInvestigations({ now: NOW })).deferred).toBe(1);
		const inv = mockHolder.db.analystInvestigation.rows[0];
		expect(inv).toMatchObject({ status: "pending", attempts: 1 });
		expect(inv.lockedUntil.getTime()).toBeGreaterThan(NOW.getTime());

		// Not before its retry time…
		expect((await processInvestigations({ now: NOW })).claimed).toBe(0);
		// …then once more, and that is the last try.
		const later = new Date(NOW.getTime() + 11 * 60_000);
		expect((await processInvestigations({ now: later })).failed).toBe(1);
		expect(inv).toMatchObject({ status: "failed", reason: "error" });
		expect(mockHolder.db.analystRun.rows.map((r: any) => r.errorCode)).toEqual(["rate_limited", "rate_limited"]);
		expect(JSON.stringify(mockHolder.db.analystRun.rows)).not.toContain("sk-live");
		expect(mockHolder.db.alertEvent.rows[0]).toMatchObject({ status: "firing", analystFindingId: null });
	});

	it("stops a run at its timeout", async () => {
		mockHolder.db.alertEvent.rows.length = 0;
		mocked(generateText).mockImplementation(
			(call: any) =>
				new Promise((_resolve, reject) => {
					call.abortSignal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
				})
		);
		const result = await runAnalystTask({
			organisationId: "org_a",
			databaseConfigId: "cfg_a",
			feature: "analyst.investigation",
			subject: { type: "alert", id: "a1" },
			timeoutMs: 20,
			prepare: async () => ({ system: "s", brief: "b", inputSummary: {}, wrapUp: "w" }),
		});
		expect(result).toMatchObject({ status: "failed", errorCode: "timeout" });
		expect(mockHolder.db.analystRun.rows[0]).toMatchObject({ outcome: "timeout", errorCode: "timeout" });
	});

	it("drops work that waited more than a day", async () => {
		const alert = seedAlert();
		queue(alert.id, { queuedAt: new Date(NOW.getTime() - 25 * 3_600_000) });
		expect((await processInvestigations({ now: NOW })).expired).toBe(1);
		expect(mockHolder.db.analystInvestigation.rows[0]).toMatchObject({ status: "skipped", reason: "expired" });
	});

	it("never investigates an alert of another organization through a forged queue row", async () => {
		const alert = seedAlert({ organisationId: "org_b", databaseConfigId: "cfg_b" });
		queue(alert.id, { organisationId: "org_a" });
		await processInvestigations({ now: NOW });
		expect(generateText).not.toHaveBeenCalled();
		expect(mockHolder.db.analystFinding.rows).toHaveLength(0);
	});
});
