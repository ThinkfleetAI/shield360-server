/**
 * @jest-environment node
 *
 * Behaviour drift: the fingerprint query (bounded, whole weeks, only counts
 * out), the per-dimension distance and overall score, the minimum history,
 * the top movers, and the check end to end — a finding listing what changed,
 * keyed per subject and ISO week, weekly on schedule but on demand by hand,
 * never auto-resolved, and an explanation sent exactly the pseudonymised
 * figures.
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
import { connectorDataCollector } from "@/lib/platform/common";
import { runCheckScan } from "@/lib/platform/analyst/checks/scan";
import { toFindingViewFor } from "@/lib/platform/analyst/findings";
import { DRIFT_CHECK, DRIFT_SYSTEM_PROMPT, isoWeek } from "@/lib/platform/analyst/drift/check";
import { compareFingerprints, hasHistory, logChange, topMovers } from "@/lib/platform/analyst/drift/distance";
import { driftWeeks, fingerprintQuery, toFingerprints, type Fingerprints } from "@/lib/platform/analyst/drift/fingerprint";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const NOW = new Date("2026-10-01T12:00:00Z");
const TARGET = { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a" };

/** A query row: a steady baseline over four weeks, and this week as given. */
function row(subject: string, now: Partial<Record<string, number>> = {}, base: Partial<Record<string, number>> = {}) {
	const b = { calls: 400, read: 240, write: 80, execute: 60, network: 0, mcp: 20, other: 0, err: 8, retry: 8, bypass: 0, dest: 2, model: 1, hour: 8, weeks: 4, ...base };
	const c = { calls: 100, read: 60, write: 20, execute: 15, network: 0, mcp: 5, other: 0, err: 2, retry: 2, bypass: 0, dest: 2, model: 1, hour: 8, dest_new: 0, model_new: 0, hour_new: 0, ...now };
	return {
		s: subject,
		calls_cur: c.calls,
		calls_base: b.calls,
		base_weeks: b.weeks,
		read_cur: c.read,
		read_base: b.read,
		write_cur: c.write,
		write_base: b.write,
		execute_cur: c.execute,
		execute_base: b.execute,
		network_cur: c.network,
		network_base: b.network,
		mcp_cur: c.mcp,
		mcp_base: b.mcp,
		other_cur: c.other,
		other_base: b.other,
		err_cur: c.err,
		err_base: b.err,
		retry_cur: c.retry,
		retry_base: b.retry,
		bypass_cur: c.bypass,
		bypass_base: b.bypass,
		dest_cur: c.dest,
		dest_base: b.dest,
		dest_new: c.dest_new,
		model_cur: c.model,
		model_base: b.model,
		model_new: c.model_new,
		hour_cur: c.hour,
		hour_base: b.hour,
		hour_new: c.hour_new,
	};
}

/** This week: writes took over, three new destinations, retries four times as often. */
const DRIFTED = { read: 20, write: 70, execute: 10, mcp: 0, dest: 5, dest_new: 3, retry: 8 };

const findings = () => mockHolder.db.analystFinding.rows as any[];

beforeEach(() => {
	jest.clearAllMocks();
	mocked(generateText).mockReset();
	mockHolder.db = createAnalystDb();
	mocked(getChatConfigWithApiKey).mockResolvedValue({ data: null });
	visibilityOptions.mockResolvedValue({ people: [], machines: [], pairs: [] });
	mocked(connectorDataCollector).mockReset().mockResolvedValue({ data: [] });
});

describe("the fingerprint query", () => {
	it("reads whole UTC weeks: this week and the four before it", () => {
		expect(driftWeeks(NOW)).toEqual({
			baselineStart: new Date("2026-08-27T00:00:00Z"),
			currentStart: new Date("2026-09-24T00:00:00Z"),
			end: new Date("2026-10-01T00:00:00Z"),
		});
	});

	it("is bounded, compares sets inside ClickHouse, and returns only counts", () => {
		for (const type of ["agent", "person", "mcp_server"] as const) {
			const sql = fingerprintQuery(type, driftWeeks(NOW));
			expect(sql).toContain("Timestamp >= parseDateTimeBestEffort('2026-08-27 00:00:00')");
			expect(sql).toContain("Timestamp < parseDateTimeBestEffort('2026-10-01 00:00:00')");
			expect(sql).toContain("LIMIT 2000");
			expect(sql).toContain("HAVING calls_cur >= 20");
			const outer = sql.slice(0, sql.indexOf("FROM ("));
			// Sets are reduced to lengths before they leave: no domain, model or hour is returned.
			expect(outer).not.toMatch(/groupUniqArray/);
			// No set is selected bare: each appears only inside length() or has().
			expect(outer).not.toMatch(/(SELECT|,)\s*\w+_set\s*(,|$)/);
			expect(outer).toMatch(/length\(arrayFilter\(x -> NOT has\(dest_base_set, x\), dest_cur_set\)\) AS dest_new/);
		}
	});
});

describe("distance", () => {
	const fp = (now: Partial<Record<string, number>> = {}, base: Partial<Record<string, number>> = {}) => toFingerprints("agent", row("claude-code", now, base));

	it("finds nothing in a week like the others", () => {
		const result = compareFingerprints(fp());
		expect(result.score).toBe(0);
		expect(result.dimensions.every((d) => !d.changed)).toBe(true);
		expect(result.dimensions.map((d) => d.key)).toEqual(["tool_mix", "destinations", "models", "error_rate", "retry_rate", "permission_bypass", "volume", "active_hours"]);
	});

	it("explains each dimension that moved", () => {
		const result = compareFingerprints(fp(DRIFTED));
		const by = Object.fromEntries(result.dimensions.map((d) => [d.key, d]));
		expect(by.tool_mix).toMatchObject({ toward: "write", before: 0.2, after: 0.7, change: 0.5, changed: true });
		expect(by.destinations).toMatchObject({ before: 2, after: 5, added: 3, change: 0.6, changed: true });
		expect(by.retry_rate).toMatchObject({ before: 0.02, after: 0.08, changed: true });
		expect(by.retry_rate.change).toBeCloseTo(Math.log2(0.1 / 0.04) / 3, 3);
		expect(by.volume).toMatchObject({ before: 100, after: 100, change: 0, changed: false });
		expect(result.score).toBeGreaterThan(0.3);
	});

	it("scores a doubling of volume alone as small, and a sudden permission bypass as large", () => {
		expect(compareFingerprints(fp({ calls: 200, read: 120, write: 40, execute: 30, mcp: 10 })).score).toBeLessThan(0.3);
		const bypass = compareFingerprints(fp({ bypass: 80 }));
		expect(bypass.dimensions.find((d) => d.key === "permission_bypass")).toMatchObject({ before: 0, after: 0.8, change: 1, changed: true });
		expect(bypass.score).toBeGreaterThanOrEqual(0.3);
	});

	it("is symmetric in ratios and capped at an eightfold change", () => {
		expect(logChange(8, 1, 0)).toBe(1);
		expect(logChange(1, 8, 0)).toBe(1);
		expect(logChange(64, 1, 0)).toBe(1);
		expect(logChange(2, 1, 0)).toBeCloseTo(1 / 3, 5);
	});

	it("needs enough history: baseline weeks, baseline calls and calls this week", () => {
		expect(hasHistory(fp())).toBe(true);
		expect(hasHistory(fp({}, { weeks: 1 }))).toBe(false);
		expect(hasHistory(fp({}, { calls: 40 }))).toBe(false);
		expect(hasHistory(fp({ calls: 10 }))).toBe(false);
	});

	it("keeps the top movers over the threshold, most first", () => {
		const all: Fingerprints[] = [
			toFingerprints("agent", row("steady")),
			toFingerprints("agent", row("drifted", DRIFTED)),
			toFingerprints("person", row("bypasser", { bypass: 90 })),
			toFingerprints("mcp_server", row("new-ish", DRIFTED, { weeks: 1 })),
		];
		const movers = topMovers(all, { max: 10 });
		expect(movers.map((m) => m.subject)).toEqual(["bypasser", "drifted"]);
		expect(movers[0].score).toBeGreaterThan(movers[1].score);
		expect(topMovers(all, { max: 1 })).toHaveLength(1);
	});
});

describe("the drift check", () => {
	function traces(rows: Record<string, unknown[]>) {
		mocked(connectorDataCollector).mockImplementation(async ({ query }: { query: string }) => {
			if (query.includes("coding_agent.client'] AS s")) return { data: rows.agent ?? [] };
			if (query.includes("[2], '')) AS s")) return { data: rows.mcp ?? [] };
			return { data: rows.person ?? [] };
		});
	}

	const scan = (now = NOW, trigger: "schedule" | "manual" = "schedule") => runCheckScan(TARGET, { trigger, now, checks: [DRIFT_CHECK], kinds: ["drift"] });

	it("raises a finding per mover listing what changed, keyed by subject and week, not auto-resolved", async () => {
		traces({ agent: [row("claude-code", DRIFTED), row("cursor")], person: [row("ana.lima@acme.test", { bypass: 90 })] });
		const result = await scan();
		expect(result).toMatchObject({ ok: true, summary: { checks: 1, raised: 2, failedChecks: [] } });
		const agent = findings().find((f) => f.evidence.drift.subjectType === "agent");
		expect(agent).toMatchObject({ kind: "drift", sourceId: "behaviour_drift", status: "new" });
		expect(agent.title).toBe("Behavior drift: agent claude-code (tool mix, destinations, retries)");
		expect(agent.summary).toContain("- tool-call mix shifted toward file writes (20% → 70% of calls)");
		expect(agent.summary).toContain("- new destinations: 3 (5 this week, 2 in the baseline)");
		expect(agent.summary).toContain("- retries 4× (2% → 8% of calls)");
		const view = toFindingViewFor(agent, false);
		expect(view.evidence.drift).toMatchObject({ subjectType: "agent", subjectName: "claude-code", baselineWeeks: 4, week: { start: "2026-09-24T00:00:00.000Z", end: "2026-10-01T00:00:00.000Z" } });
		expect(view.evidence.drift!.dimensions).toHaveLength(8);
		const person = findings().find((f) => f.evidence.drift.subjectType === "person");
		expect(person.title).toContain("person-1");
		expect(person.title).not.toContain("ana");
		// Next week the agent looks normal again: its finding stays.
		traces({ agent: [row("claude-code")] });
		await scan(new Date(NOW.getTime() + 7 * 86_400_000));
		expect(findings().every((f) => f.status === "new")).toBe(true);
	});

	it("runs weekly on schedule, refreshes within the week by hand", async () => {
		traces({ agent: [row("claude-code", DRIFTED)] });
		await scan();
		const tomorrow = await scan(new Date(NOW.getTime() + 86_400_000));
		expect(tomorrow).toMatchObject({ ok: true, summary: { checks: 0, skipped: ["behaviour_drift"] } });
		const byHand = await scan(new Date(NOW.getTime() + 2 * 86_400_000), "manual");
		expect(byHand).toMatchObject({ ok: true, summary: { checks: 1, raised: 0, refreshed: 1 } });
		expect(findings()).toHaveLength(1);
		expect(isoWeek(new Date(NOW.getTime() + 2 * 86_400_000))).toBe(isoWeek(NOW));
		// The manual run restarted the weekly clock: the next scheduled run is a week after it.
		expect(await scan(new Date(NOW.getTime() + 7 * 86_400_000))).toMatchObject({ ok: true, summary: { checks: 0 } });
		const nextWeek = await scan(new Date(NOW.getTime() + 9 * 86_400_000));
		expect(nextWeek).toMatchObject({ ok: true, summary: { checks: 1, raised: 1 } });
		expect(findings()).toHaveLength(2);
	});

	it("names ISO weeks", () => {
		expect(isoWeek(new Date("2026-10-01T00:00:00Z"))).toBe("2026-W40");
		expect(isoWeek(new Date("2027-01-01T00:00:00Z"))).toBe("2026-W53");
	});

	it("explains a drift finding from exactly its pseudonymized figures", async () => {
		mockHolder.db.analystSettings.rows.push({ organisationId: "org_a", enabled: true, severityFloor: "warning", dailyTokenBudget: 1e6, dailyCostBudgetUsd: 10, hourlyRunCap: 20, pseudonymise: true, autoRun: true, updatedAt: NOW });
		mocked(getChatConfigWithApiKey).mockResolvedValue({ data: { provider: "anthropic", model: "claude-sonnet-4-5", apiKey: "k" } });
		mocked(generateText).mockImplementationOnce(async () => ({ text: "person-1 started bypassing prompts.", finishReason: "stop", steps: [{ finishReason: "stop" }], totalUsage: { inputTokens: 1, outputTokens: 1 } }));
		traces({ person: [row("ana.lima@acme.test", { bypass: 90 })] });
		await scan();
		const [[call]] = mocked(generateText).mock.calls;
		expect(call.system).toBe(DRIFT_SYSTEM_PROMPT);
		expect(call.messages[0].content).toBe(
			[
				"Subject: person-1 (person)",
				"This week: 2026-09-24T00:00:00.000Z to 2026-10-01T00:00:00.000Z; compared with 4 earlier active weeks.",
				`Drift score: ${findings()[0].evidence.drift.score} (flagged at 0.3).`,
				"What changed:",
				"- permission prompts bypassed on 90% of calls (was 0%)",
				"Unchanged:",
				"- tool-call mix shifted toward file reads (60% → 60% of calls)",
				"- new destinations: 0 (2 this week, 2 in the baseline)",
				"- new models: 0 (1 this week, 1 in the baseline)",
				"- errors 1× (2% → 2% of calls)",
				"- retries 1× (2% → 2% of calls)",
				"- volume 1× (100 → 100 calls a week)",
				"- active in 0 new hours of the day (8 hours this week, 8 before)",
			].join("\n")
		);
		expect(mockHolder.db.analystRun.rows[0]).toMatchObject({ feature: "analyst.drift" });
		expect(findings()[0].summary).toContain("### The analyst's explanation\nperson-1 started bypassing prompts.");
	});
});
