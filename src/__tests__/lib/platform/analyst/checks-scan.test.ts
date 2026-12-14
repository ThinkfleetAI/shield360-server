/**
 * @jest-environment node
 *
 * A scan of the analyst's own checks, end to end against an in-memory
 * database: one finding per environment, check and subject however often it
 * runs; triage kept on refresh; a cleared condition auto-resolved, a returning
 * one reopened; a dismissed finding left dismissed unless its evidence
 * materially changed; a failed check resolving nothing; environments kept
 * apart; the lease; the hit cap; the daily schedule; the savings total; and
 * the optional AI explanation — only with the analyst on, and with exactly
 * the pseudonymised finding as the model's input.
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
jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(async () => ({ data: [] })),
	dataCollector: jest.fn(async () => ({ data: [] })),
	connectorDataCollector: jest.fn(async () => ({ data: [] })),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
const visibilityOptions = jest.fn();
jest.mock("@/lib/platform/collector/queries", () => ({
	...jest.requireActual("@/lib/platform/collector/queries"),
	getVisibilityOptions: (...args: unknown[]) => visibilityOptions(...args),
}));

import { generateText } from "ai";
import { getChatConfigWithApiKey } from "@/lib/platform/chat/config";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { runCheckScan } from "@/lib/platform/analyst/checks/scan";
import { runDueCheckScans } from "@/lib/platform/analyst/checks/schedule";
import { checkDedupeKey } from "@/lib/platform/analyst/checks/store";
import { monthlySavings, checksStatus } from "@/lib/platform/analyst/checks/status";
import { CHECK_EXPLANATION_SYSTEM_PROMPT } from "@/lib/platform/analyst/checks/explain";
import { ALL_CHECKS } from "@/lib/platform/analyst/checks/registry";
import type { CheckDefinition, CheckHit } from "@/lib/platform/analyst/checks/types";
import { toFindingViewFor } from "@/lib/platform/analyst/findings";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const NOW = new Date("2026-10-01T12:00:00Z");
const LATER = new Date("2026-10-02T12:00:00Z");
const TARGET = { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a" };

type Fake = { userName: string; hostName: string; fingerprint?: string; estimate?: number };

/** A check whose data is whatever the test says, rendered like the real ones. */
function fakeCheck(id: string, data: () => Fake[] | Promise<Fake[]>, kind: "auditor" | "cost" = "auditor"): CheckDefinition<Fake[]> {
	return {
		id,
		kind,
		severity: "warning",
		windowDays: 7,
		links: () => [{ label: "Fleet", href: "/visibility?tab=fleet" }],
		load: async () => data(),
		evaluate: (rows) =>
			rows.map(
				(row): CheckHit => ({
					subjectKey: `${row.userName}|${row.hostName}`,
					confidence: "high",
					render: (p) => ({ title: `${p.alias("machine", row.hostName)} is enrolled twice`, summary: `${p.alias("person", row.userName)} on ${p.alias("machine", row.hostName)} reports twice.` }),
					counts: [{ label: "Collector ids", value: 2 }],
					fingerprint: row.fingerprint ?? "2",
					...(row.estimate !== undefined ? { estimate: { monthlyLow: row.estimate / 2, monthlyHigh: row.estimate, currency: "USD" } } : {}),
				})
			),
	};
}

const findings = () => mockHolder.db.analystFinding.rows as any[];
const ANA = { userName: "ana.lima@acme.test", hostName: "ana-macbook" };
const BO = { userName: "bo.chen", hostName: "bo-pc" };

function settings(patch: Record<string, unknown> = {}) {
	// One row per organisation: a later call replaces the earlier one.
	const table = mockHolder.db.analystSettings.rows as { organisationId: string }[];
	for (let i = table.length - 1; i >= 0; i -= 1) if (table[i].organisationId === "org_a") table.splice(i, 1);
	mockHolder.db.analystSettings.rows.push({ organisationId: "org_a", enabled: true, severityFloor: "warning", dailyTokenBudget: 1e6, dailyCostBudgetUsd: 10, hourlyRunCap: 20, pseudonymise: true, autoRun: true, updatedAt: NOW, ...patch });
}

function answer(text: string) {
	mocked(generateText).mockImplementationOnce(async () => ({ text, finishReason: "stop", steps: [{ finishReason: "stop", toolResults: [] }], totalUsage: { inputTokens: 300, outputTokens: 80 } }));
}

/** Releases the lease the last scan took, as finishing does, so the next scan in a test may run. */
const run = (check: CheckDefinition<any>, now = NOW, target = TARGET) => runCheckScan(target, { trigger: "schedule", now, checks: [check], kinds: [check.kind] });

beforeEach(() => {
	jest.clearAllMocks();
	mocked(generateText).mockReset();
	mockHolder.db = createAnalystDb();
	mockHolder.db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a", environment: "production", createdAt: NOW, project: { organisationId: "org_a", isDefault: true } });
	mockHolder.db.databaseConfig.rows.push({ id: "cfg_b", projectId: "proj_b", environment: "production", createdAt: NOW, project: { organisationId: "org_b", isDefault: true } });
	// No model by default: explanations are opt-in per test.
	mocked(getChatConfigWithApiKey).mockResolvedValue({ data: null });
	visibilityOptions.mockResolvedValue({ people: [], machines: [], pairs: [] });
	mocked(intelligenceDataCollector).mockReset().mockResolvedValue({ data: [] });
});

describe("findings from a scan", () => {
	it("raises one finding per subject, aliased, keyed without the names", async () => {
		const result = await run(fakeCheck("duplicate_enrolment", () => [ANA, BO]));
		expect(result).toMatchObject({ ok: true, summary: { checks: 1, raised: 2, failedChecks: [] } });
		expect(findings()).toHaveLength(2);
		const [row] = findings();
		expect(row).toMatchObject({ organisationId: "org_a", databaseConfigId: "cfg_a", kind: "auditor", sourceType: "check", sourceId: "duplicate_enrolment", status: "new", severity: "warning", confidence: "high" });
		expect(row.title).toBe("machine-1 is enrolled twice");
		expect(row.summary).toBe("person-1 on machine-1 reports twice.");
		expect(row.dedupeKey).toBe(checkDedupeKey("cfg_a", "duplicate_enrolment", `${ANA.userName}|${ANA.hostName}`));
		expect(JSON.stringify([row.dedupeKey, row.title, row.summary, row.evidence])).not.toMatch(/ana\.lima|macbook|acme/i);
		expect(row.subjects).toEqual([
			{ alias: "machine-1", type: "machine", key: "ana-macbook" },
			{ alias: "person-1", type: "person", key: "ana.lima@acme.test" },
		]);
		expect(row.evidence.check).toMatchObject({ id: "duplicate_enrolment", fingerprint: "2", autoResolved: false, docs: expect.stringContaining("#duplicate-enrolment") });
		expect(row.evidence.timeRange).toEqual({ start: "2026-09-24T12:00:00.000Z", end: NOW.toISOString() });

		// Shown to a viewer who may see people, with names; to anyone else, aliases only and never the fingerprint.
		const view = toFindingViewFor(row, true);
		expect(view.title).toBe("ana-macbook is enrolled twice");
		expect(view.evidence.check).toEqual(expect.objectContaining({ id: "duplicate_enrolment", remediation: expect.any(String) }));
		expect(view.evidence.check).not.toHaveProperty("fingerprint");
		expect(toFindingViewFor(row, false).title).toBe("machine-1 is enrolled twice");
	});

	it("stores names as they are when the organization turned pseudonymization off", async () => {
		settings({ pseudonymise: false, enabled: false });
		await run(fakeCheck("duplicate_enrolment", () => [ANA]));
		expect(findings()[0].title).toBe("ana-macbook is enrolled twice");
		expect(toFindingViewFor(findings()[0], false).title).toBe("machine-1 is enrolled twice");
	});

	it("refreshes rather than repeats on a second scan, keeping the triage", async () => {
		const check = fakeCheck("duplicate_enrolment", () => [ANA]);
		await run(check);
		findings()[0].status = "acknowledged";
		findings()[0].feedback = "useful";
		const again = await run(check, new Date(NOW.getTime() + 3_600_000));
		expect(again).toMatchObject({ ok: true, summary: { raised: 0, refreshed: 1 } });
		expect(findings()).toHaveLength(1);
		expect(findings()[0]).toMatchObject({ status: "acknowledged", feedback: "useful" });
	});

	it("resolves a finding whose condition cleared, marked as the scan's doing, and reopens it when it returns", async () => {
		let rows: Fake[] = [ANA, BO];
		const check = fakeCheck("duplicate_enrolment", () => rows);
		await run(check);
		rows = [BO];
		const cleared = await run(check, LATER);
		expect(cleared).toMatchObject({ ok: true, summary: { resolved: 1, refreshed: 1 } });
		const ana = findings().find((f) => f.subjects[0].key === "ana-macbook");
		expect(ana).toMatchObject({ status: "resolved", statusByUserId: null, statusChangedAt: LATER });
		expect(ana.evidence.check.autoResolved).toBe(true);
		expect(toFindingViewFor(ana, true).evidence.check?.autoResolved).toBe(true);

		rows = [ANA, BO];
		const back = await run(check, new Date(LATER.getTime() + 86_400_000));
		expect(back).toMatchObject({ ok: true, summary: { reopened: 1 } });
		expect(ana.status).toBe("new");
		expect(ana.evidence.check.autoResolved).toBe(false);
	});

	it("leaves a dismissed finding dismissed, unless its evidence materially changed", async () => {
		let fingerprint = "2";
		const check = fakeCheck("duplicate_enrolment", () => [{ ...ANA, fingerprint }]);
		await run(check);
		const row = findings()[0];
		row.status = "dismissed";
		const before = { ...row };
		const quiet = await run(check, LATER);
		expect(quiet).toMatchObject({ ok: true, summary: { suppressed: 1, reopened: 0, resolved: 0 } });
		expect(row).toEqual(before);

		fingerprint = "5";
		const changed = await run(check, new Date(LATER.getTime() + 86_400_000));
		expect(changed).toMatchObject({ ok: true, summary: { reopened: 1 } });
		expect(row.status).toBe("new");
		expect(row.evidence.check.fingerprint).toBe("5");
	});

	it("does not resolve a failed check's findings, and records the failure", async () => {
		let fail = false;
		const check = fakeCheck("duplicate_enrolment", () => {
			if (fail) throw new Error("ClickHouse is down");
			return [ANA];
		});
		await run(check);
		fail = true;
		const result = await run(check, LATER);
		expect(result).toMatchObject({ ok: true, summary: { failedChecks: ["duplicate_enrolment"], resolved: 0 } });
		expect(findings()[0].status).toBe("new");
		expect(mockHolder.db.analystCheckScan.rows[0]).toMatchObject({ lastOutcome: "failed", lockedUntil: null });
	});

	it("keeps environments apart: the same subject in another environment is its own finding, and is never resolved from here", async () => {
		await run(fakeCheck("duplicate_enrolment", () => [ANA]), NOW, { organisationId: "org_b", projectId: "proj_b", databaseConfigId: "cfg_b" });
		await run(fakeCheck("duplicate_enrolment", () => [ANA]));
		expect(findings().map((f) => f.databaseConfigId).sort()).toEqual(["cfg_a", "cfg_b"]);
		await run(fakeCheck("duplicate_enrolment", () => []), LATER);
		expect(findings().find((f) => f.databaseConfigId === "cfg_a").status).toBe("resolved");
		expect(findings().find((f) => f.databaseConfigId === "cfg_b").status).toBe("new");
	});

	it("keeps the most important hits when a check finds too many", async () => {
		const many = Array.from({ length: 30 }, (_, i) => ({ userName: `user${i}`, hostName: `host${i}`, estimate: i }));
		await run(fakeCheck("idle_seats", () => many, "cost"));
		expect(findings()).toHaveLength(25);
		expect(Math.min(...findings().map((f) => f.evidence.estimate.monthlyHigh))).toBe(5);
	});

	it("does not run two scans of one environment at once", async () => {
		mockHolder.db.analystCheckScan.rows.push({ id: "scan_1", databaseConfigId: "cfg_a", organisationId: "org_a", lockedUntil: new Date(NOW.getTime() + 60_000), lastStartedAt: NOW, summary: {} });
		expect(await run(fakeCheck("duplicate_enrolment", () => [ANA]))).toEqual({ ok: false, reason: "busy" });
		expect(findings()).toHaveLength(0);
	});
});

describe("the real checks", () => {
	it("all run against an empty environment and find nothing", async () => {
		const result = await runCheckScan(TARGET, { trigger: "manual", userId: "user_a", now: NOW });
		expect(result).toEqual({ ok: true, summary: expect.objectContaining({ checks: ALL_CHECKS.length, failedChecks: [], raised: 0 }) });
		expect(mockHolder.db.analystCheckScan.rows[0]).toMatchObject({ lastOutcome: "ok", lastTrigger: "manual", lastRequestedByUserId: "user_a" });
		for (const [arg, , tenant] of mocked(intelligenceDataCollector).mock.calls) {
			expect((arg as { query: string }).query).toContain("database_config_id = 'cfg_a'");
			expect(tenant).toBe("cfg_a");
		}
	});

	it("carry on when one source fails, and say which checks could not run", async () => {
		mocked(intelligenceDataCollector).mockImplementation(async ({ query }: { query: string }) => (query.includes("heartbeats") ? { err: "boom" } : { data: [] }));
		const result = await runCheckScan(TARGET, { trigger: "schedule", now: NOW });
		expect(result.ok && result.summary.failedChecks.sort()).toEqual(["collector_clock_skew", "duplicate_enrolment", "heartbeats_without_data"]);
		expect(mockHolder.db.analystCheckScan.rows[0].lastOutcome).toBe("partial");
	});
});

describe("the AI explanation", () => {
	beforeEach(() => {
		mocked(getChatConfigWithApiKey).mockResolvedValue({ data: { provider: "anthropic", model: "claude-sonnet-4-5", apiKey: "k" } });
		// SHIELD: AI analyst on demand — a scheduled scan explains only with automatic runs on.
		settings({});
	});

	// SHIELD: AI analyst on demand.
	it("is not asked for on a scheduled scan while automatic runs are off", async () => {
		mockHolder.db.analystSettings.rows.length = 0;
		settings({ autoRun: false });
		expect(await run(fakeCheck("duplicate_enrolment", () => [ANA]))).toMatchObject({ ok: true, summary: { explained: 0 } });
		expect(generateText).not.toHaveBeenCalled();
	});

	it("is asked for on Scan now even while automatic runs are off", async () => {
		mockHolder.db.analystSettings.rows.length = 0;
		settings({ autoRun: false });
		answer("Most likely a reinstall.");
		const manual = await runCheckScan(TARGET, { trigger: "manual", now: NOW, checks: [fakeCheck("duplicate_enrolment", () => [ANA])], kinds: ["auditor"] });
		expect(manual).toMatchObject({ ok: true, summary: { explained: 1 } });
	});

	it("is asked for with the analyst on, sent exactly the pseudonymized finding, and stored with it", async () => {
		answer("Most likely the collector was reinstalled without its identity on machine-1; check person-1's enrollments.");
		const result = await run(fakeCheck("duplicate_enrolment", () => [ANA]));
		expect(result).toMatchObject({ ok: true, summary: { explained: 1 } });
		expect(generateText).toHaveBeenCalledTimes(1);
		const [call] = mocked(generateText).mock.calls[0];
		expect(call.system).toBe(CHECK_EXPLANATION_SYSTEM_PROMPT);
		expect(call.tools).toBeUndefined();
		expect(call.messages).toEqual([
			{
				role: "user",
				content: [
					"Finding: machine-1 is enrolled twice",
					"",
					"person-1 on machine-1 reports twice.",
					"",
					"Figures: Collector ids: 2",
					`Suggested remediation: ${findings()[0].evidence.check.remediation}`,
					"Window: 2026-09-24T12:00:00.000Z to 2026-10-01T12:00:00.000Z",
				].join("\n"),
			},
		]);
		expect(JSON.stringify(call)).not.toMatch(/ana\.lima|macbook|acme/i);

		const row = findings()[0];
		expect(row.summary).toBe("person-1 on machine-1 reports twice.\n\n### The analyst's explanation\nMost likely the collector was reinstalled without its identity on machine-1; check person-1's enrollments.");
		expect(row.model).toBe("claude-sonnet-4-5");
		expect(mockHolder.db.analystRun.rows[0]).toMatchObject({ feature: "analyst.auditor", subjectType: "finding", subjectId: row.id, findingId: row.id });
		expect(toFindingViewFor(row, true).summary).toContain("check ana.lima@acme.test's enrollments");
	});

	it("keeps the explanation while the evidence holds, and asks again only when it changes", async () => {
		let fingerprint = "2";
		const check = fakeCheck("duplicate_enrolment", () => [{ ...ANA, fingerprint }]);
		answer("First explanation about machine-1.");
		await run(check);
		await run(check, LATER);
		expect(generateText).toHaveBeenCalledTimes(1);
		expect(findings()[0].summary).toContain("First explanation");
		fingerprint = "4";
		answer("Second explanation.");
		await run(check, new Date(LATER.getTime() + 86_400_000));
		expect(generateText).toHaveBeenCalledTimes(2);
		expect(findings()[0].summary).toContain("Second explanation");
		expect(findings()[0].summary).not.toContain("First explanation");
	});

	it("is not asked for with the analyst off, and the finding is raised all the same", async () => {
		settings({ enabled: false });
		const result = await run(fakeCheck("duplicate_enrolment", () => [ANA]));
		expect(result).toMatchObject({ ok: true, summary: { raised: 1, explained: 0 } });
		expect(generateText).not.toHaveBeenCalled();
		expect(mockHolder.db.analystRun.rows).toHaveLength(0);
	});

	it("is not asked for without a model, or beyond the scan's cap", async () => {
		mocked(getChatConfigWithApiKey).mockResolvedValue({ data: null });
		await run(fakeCheck("duplicate_enrolment", () => [ANA]));
		expect(generateText).not.toHaveBeenCalled();
		mocked(getChatConfigWithApiKey).mockResolvedValue({ data: { provider: "anthropic", model: "claude-sonnet-4-5", apiKey: "k" } });
		for (let i = 0; i < 5; i++) answer(`Explanation ${i}.`);
		const many = Array.from({ length: 5 }, (_, i) => ({ userName: `u${i}`, hostName: `h${i}` }));
		await run(fakeCheck("identical_durations", () => many), LATER);
		expect(generateText).toHaveBeenCalledTimes(3);
	});
});

describe("the daily schedule", () => {
	it("scans the environments due, oldest first, and skips one scanned today or being scanned", async () => {
		mockHolder.db.databaseConfig.rows.push({ id: "cfg_c", projectId: "proj_c", environment: "staging", createdAt: NOW, project: { organisationId: "org_a" } });
		mockHolder.db.databaseConfig.rows.push({ id: "cfg_x", projectId: null, environment: "orphan", createdAt: NOW, project: null });
		mockHolder.db.analystCheckScan.rows.push({ id: "s_b", databaseConfigId: "cfg_b", organisationId: "org_b", lastStartedAt: new Date(NOW.getTime() - 3_600_000), lockedUntil: null, summary: {} });
		mockHolder.db.analystCheckScan.rows.push({ id: "s_c", databaseConfigId: "cfg_c", organisationId: "org_a", lastStartedAt: new Date(NOW.getTime() - 2 * 86_400_000), lockedUntil: new Date(NOW.getTime() + 60_000), summary: {} });
		const summary = await runDueCheckScans({ now: NOW });
		expect(summary).toEqual({ due: 1, scanned: 1, busy: 0, failed: 0, narratives: expect.any(Object) });
		expect(mockHolder.db.analystCheckScan.rows.find((r: any) => r.databaseConfigId === "cfg_a")).toMatchObject({ lastTrigger: "schedule", lastStartedAt: NOW });
	});

	it("caps the environments per tick", async () => {
		for (let i = 0; i < 4; i++) mockHolder.db.databaseConfig.rows.push({ id: `cfg_n${i}`, projectId: "p", createdAt: NOW, project: { organisationId: "org_a" } });
		const summary = await runDueCheckScans({ now: NOW, limit: 2 });
		expect(summary).toMatchObject({ due: 6, scanned: 2 });
	});
});

describe("the savings total", () => {
	it("sums the open cost findings' ranges in this environment only", async () => {
		const cost = (id: string, status: string, configId: string, low: number, high: number) =>
			findings().push({ id, organisationId: "org_a", databaseConfigId: configId, kind: "cost", sourceType: "check", sourceId: "idle_seats", status, evidence: { estimate: { monthlyLow: low, monthlyHigh: high, currency: "USD" } } });
		cost("f1", "new", "cfg_a", 90, 120);
		cost("f2", "acknowledged", "cfg_a", 0, 185.5);
		cost("f3", "dismissed", "cfg_a", 1000, 1000);
		cost("f4", "resolved", "cfg_a", 1000, 1000);
		cost("f5", "new", "cfg_b", 1000, 1000);
		expect(await monthlySavings("cfg_a")).toEqual({ monthlyLow: 90, monthlyHigh: 305.5, currency: "USD", findings: 2 });
		const status = await checksStatus("cfg_a", true, NOW);
		expect(status).toMatchObject({ lastScan: null, savings: { findings: 2 }, canManage: true, nextManualRunAt: null });
		expect(status.checks).toHaveLength(ALL_CHECKS.length);
	});
});
