/**
 * @jest-environment node
 *
 * The story pass end to end against an in-memory database and a fake
 * ClickHouse: what it reads (every collector query with the tenant's
 * predicate, a time range and a LIMIT; traces on the tenant's own
 * connection; no content selected), a source that fails named and the rest
 * carrying on, a story raised with its bounded timeline and score, one story
 * per subject, fingerprint and day however often the pass runs, earlier
 * stories never auto-resolved, the analyst off (no narrative, the story
 * stands), the narrative with exactly the pseudonymised aggregates as the
 * model's input, and feedback weighting the pattern for the next pass.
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
import { connectorDataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import { runCheckScan } from "@/lib/platform/analyst/checks/scan";
import { changeFinding, toFindingViewFor } from "@/lib/platform/analyst/findings";
import { STORY_CHECK } from "@/lib/platform/analyst/stories/check";
import { gatherStoryRows, guardQuery, heartbeatGapQuery, newKeyMachineQuery, simpleQuery, spikes, usageQuery, agentActivityQuery, firstSeenToolQuery } from "@/lib/platform/analyst/stories/gather";
import { STORY_SYSTEM_PROMPT } from "@/lib/platform/analyst/stories/narrate";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const NOW = new Date("2026-10-01T12:00:00Z");
const T0 = Date.parse("2026-10-01T08:00:00Z");
const MIN = 60_000;
const TARGET = { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a" };
const WINDOW = { start: new Date(NOW.getTime() - 24 * 3_600_000), end: NOW };
const WHO = { person: "ana.lima@acme.test", machine: "ana-mac", agent: "claude-code" };

const findings = () => mockHolder.db.analystFinding.rows as any[];

/** Traces: a new MCP tool, a spike in file reads, outbound calls to a domain never seen before — in that order. */
function exfiltrationTraces({ withDomains = true } = {}) {
	mocked(connectorDataCollector).mockImplementation(async ({ query }: { query: string }) => {
		if (query.includes("reads_now")) {
			return { data: [{ ...WHO, mcp: "", reads_now: 120, reads_before: 70, reads_first: T0 + 10 * MIN, reads_last: T0 + 40 * MIN, bypass_n: 0, bypass_first: 0, bypass_last: 0 }] };
		}
		if (query.includes("HAVING min(at_ms)") && query.includes("(mcp != '')")) {
			return { data: [{ ...WHO, mcp: "github", n: 3, first_ms: T0, last_ms: T0 + 5 * MIN, dests: 1 }] };
		}
		if (withDomains && query.includes("HAVING min(at_ms)") && query.includes("domain != ''")) {
			return { data: [{ ...WHO, mcp: "", n: 4, first_ms: T0 + 45 * MIN, last_ms: T0 + 50 * MIN, dests: 2 }] };
		}
		return { data: [] };
	});
}

function settings(patch: Record<string, unknown> = {}) {
	mockHolder.db.analystSettings.rows.push({
		organisationId: "org_a",
		enabled: true,
		severityFloor: "warning",
		dailyTokenBudget: 1e6,
		dailyCostBudgetUsd: 10,
		hourlyRunCap: 20,
		pseudonymise: true,
		storyWindowHours: 24,
		storyTopN: 5,
		storyScoreFloor: 8,
		updatedAt: NOW,
		...patch,
	});
}

const pass = (now = NOW, trigger: "schedule" | "manual" = "manual") => runCheckScan(TARGET, { trigger, now, checks: [STORY_CHECK], kinds: ["story"] });

beforeEach(() => {
	jest.clearAllMocks();
	mocked(generateText).mockReset();
	mockHolder.db = createAnalystDb();
	mockHolder.db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a", environment: "production", createdAt: NOW, project: { organisationId: "org_a", isDefault: true } });
	mocked(getChatConfigWithApiKey).mockResolvedValue({ data: null });
	visibilityOptions.mockResolvedValue({ people: [], machines: [], pairs: [] });
	mocked(intelligenceDataCollector).mockReset().mockResolvedValue({ data: [] });
	mocked(connectorDataCollector).mockReset().mockResolvedValue({ data: [] });
});

describe("what the pass reads", () => {
	const collectorQueries = () => [guardQuery("cfg_a", WINDOW), simpleQuery("cfg_a", WINDOW, "injection_detections"), simpleQuery("cfg_a", WINDOW, "policy_violations"), heartbeatGapQuery("cfg_a", WINDOW), newKeyMachineQuery("cfg_a", WINDOW), usageQuery("cfg_a", WINDOW)];

	it("holds every collector query to the tenant, a time range and a LIMIT, and selects no content", () => {
		for (const sql of collectorQueries()) {
			expect(sql).toContain("database_config_id = 'cfg_a'");
			// From the window's start, or a baseline or first-sighting lookback of at most 30 days before it.
			expect(sql).toMatch(/>= parseDateTimeBestEffort\('2026-(09-30|09-23|08-31) 12:00:00'\)/);
			expect(sql).toContain("< parseDateTimeBestEffort('2026-10-01 12:00:00')");
			expect(sql).toMatch(/LIMIT 5000/);
			expect(sql).not.toMatch(/\b(prompt|content|snippet|matched_text|args)\b/i);
		}
		// A key first seen on a machine is compared only with keys of the same tenant.
		expect(newKeyMachineQuery("cfg_a", WINDOW).match(/database_config_id = 'cfg_a'/g)).toHaveLength(2);
	});

	it("reads traces without returning arguments, domains or arrays, bounded in time and rows", () => {
		for (const sql of [agentActivityQuery(WINDOW), firstSeenToolQuery(WINDOW, "mcp"), firstSeenToolQuery(WINDOW, "domain")]) {
			expect(sql).toContain("Timestamp < parseDateTimeBestEffort('2026-10-01 12:00:00')");
			expect(sql).toContain("LIMIT 5000");
			const outer = sql.slice(0, sql.indexOf("FROM ("));
			expect(outer).not.toMatch(/args|groupArray/);
			// A domain is only ever counted.
			expect(outer.replace("uniqExact(domain)", "")).not.toMatch(/domain/);
		}
		// First sighting looks back thirty days before the window.
		expect(firstSeenToolQuery(WINDOW, "mcp")).toContain("Timestamp >= parseDateTimeBestEffort('2026-08-31 12:00:00')");
	});

	it("refuses a tenant id that is not one", () => {
		expect(() => guardQuery("cfg_a' OR 1=1 --", WINDOW)).toThrow();
	});

	it("maps every source's rows to subjects and families, and names a source that failed", async () => {
		mocked(intelligenceDataCollector).mockImplementation(async ({ query }: { query: string }) => {
			if (query.includes("shield360_guard_events")) return { data: [{ person: "bo", machine: "bo-pc", agent: "cursor", family: "sent_anyway", n: 3, first_ms: T0, last_ms: T0 + MIN, dests: 1 }] };
			if (query.includes("shield360_collector_heartbeats")) return { err: "boom" };
			if (query.includes("shield360_collector_network_observations")) return { data: [{ machine: "bo-pc", person: "bo", n: 1, first_ms: T0, last_ms: T0, dests: 1 }] };
			return { data: [] };
		});
		mockHolder.db.alertEvent.rows.push({
			databaseConfigId: "cfg_a",
			kind: "detection.match",
			attributes: { subjectType: "person", subject: "bo", ruleId: "rule_1" },
			firedAt: new Date(T0 + 2 * MIN),
			lastSeenAt: new Date(T0 + 3 * MIN),
			occurrences: 2,
		});
		mockHolder.db.alertEvent.rows.push({ databaseConfigId: "cfg_b", kind: "collector.tamper", attributes: { hostName: "bo-pc" }, firedAt: new Date(T0), lastSeenAt: new Date(T0), occurrences: 1 });
		mockHolder.db.agentIdentity.rows.push({ id: "ag_1", databaseConfigId: "cfg_a", name: "Support bot", agentKey: "support-bot" });
		mockHolder.db.toolResource.rows.push({ id: "res_1", databaseConfigId: "cfg_a", kind: "mcp_server", slug: "jira" });
		mockHolder.db.agentGrant.rows.push({ databaseConfigId: "cfg_a", agentId: "ag_1", resourceKind: "tool_resource", resourceId: "res_1", createdAt: new Date(T0) });
		const { rows, unavailable } = await gatherStoryRows("cfg_a", WINDOW);
		expect(unavailable).toEqual(["heartbeats"]);
		const seen = rows.map((r) => `${r.subjectType}:${r.subject}:${r.family}`).sort();
		expect(seen).toEqual(
			[
				"agent:cursor:sent_anyway",
				"agent:support-bot:gateway_grant",
				"machine:bo-pc:key_new_machine",
				"machine:bo-pc:sent_anyway",
				"mcp_server:jira:gateway_grant",
				"person:bo:detection",
				"person:bo:key_new_machine",
				"person:bo:sent_anyway",
			].sort()
		);
		// Another environment's alert is not read.
		expect(seen.some((s) => s.includes("tamper"))).toBe(false);
	});

	it("fails only when no source can be read", async () => {
		await expect(gatherStoryRows("cfg_a", WINDOW, { guard: async () => Promise.reject(new Error("x")), alerts: async () => Promise.reject(new Error("y")) })).rejects.toThrow();
	});

	it("calls a spike only well above the subject's own baseline, and above the minimum", () => {
		const day = 24 * 3_600_000;
		const base = { subjectType: "person" as const, subject: "ana", first: T0, last: T0, dests: 0 };
		// 70 reads over the 7-day baseline is 10 a day: 120 is a spike, 25 is not.
		expect(spikes([{ ...base, now: 120, before: 70 }], day, 40, "file_reads_spike")).toHaveLength(1);
		expect(spikes([{ ...base, now: 25, before: 0 }], day, 40, "file_reads_spike")).toHaveLength(0);
		expect(spikes([{ ...base, now: 100, before: 700 }], day, 40, "file_reads_spike")).toHaveLength(0);
		// Counts are added across machines first.
		expect(spikes([{ ...base, now: 30, before: 0 }, { ...base, now: 30, before: 0 }], day, 40, "file_reads_spike")).toMatchObject([{ count: 60 }]);
	});
});

describe("stories from a pass", () => {
	it("raises one story for the subject, with its bounded timeline, score and links, and no narrative while there is no model", async () => {
		exfiltrationTraces();
		const result = await pass();
		expect(result).toMatchObject({ ok: true, summary: { checks: 1, raised: 1, failedChecks: [], explained: 0 } });
		// The person, machine and agent shared the same events: one story, about the person.
		expect(findings()).toHaveLength(1);
		const [row] = findings();
		expect(row).toMatchObject({ kind: "story", sourceType: "check", sourceId: "story_pass", severity: "warning", confidence: "high", status: "new" });
		expect(row.runId ?? null).toBeNull();
		expect(row.title).toBe("Possible data exfiltration through a new MCP tool: person-1");
		expect(row.title).not.toContain("ana");
		expect(row.summary).not.toContain("The analyst's account");
		const view = toFindingViewFor(row, false);
		expect(view.evidence.story).toMatchObject({
			subjectType: "person",
			subjectName: null,
			score: 15,
			rawScore: 15,
			weight: 1,
			floor: 8,
			pattern: "mcp_exfiltration",
			spanMinutes: 40,
			truncated: 0,
			sourcesUnavailable: [],
		});
		expect(view.evidence.story!.timeline.map((e) => [e.family, e.count, e.destinations, e.href])).toEqual([
			["new_mcp_tool", 3, 1, "/agents"],
			["file_reads_spike", 120, 0, "/agents"],
			["outbound_new_domain", 4, 2, "/agents"],
		]);
		expect(view.evidence.links).toEqual([{ label: "Agents", href: "/agents" }]);
		expect(view.subjects).toEqual([{ alias: "person-1", type: "person" }]);
		expect(toFindingViewFor(row, true).title).toBe("Possible data exfiltration through a new MCP tool: ana.lima@acme.test");
	});

	it("refreshes the same story on a second pass, and the next day's pass over the same events", async () => {
		exfiltrationTraces();
		await pass();
		await pass(new Date(NOW.getTime() + 3_600_000));
		await pass(new Date(NOW.getTime() + 20 * 3_600_000));
		expect(findings()).toHaveLength(1);
	});

	it("tells a story with different families as a new one, and leaves the earlier one open", async () => {
		exfiltrationTraces();
		await pass();
		// Next pass: no outbound to a new domain, but the person's guard sent data anyway twice and used an unapproved model.
		exfiltrationTraces({ withDomains: false });
		mocked(intelligenceDataCollector).mockImplementation(async ({ query }: { query: string }) =>
			query.includes("shield360_guard_events")
				? {
						data: [
							{ person: WHO.person, machine: "", agent: "", family: "sent_anyway", n: 2, first_ms: T0 + 60 * MIN, last_ms: T0 + 61 * MIN, dests: 1 },
							{ person: WHO.person, machine: "", agent: "", family: "unapproved_model", n: 1, first_ms: T0 + 62 * MIN, last_ms: T0 + 62 * MIN, dests: 1 },
						],
					}
				: { data: [] }
		);
		const result = await pass(new Date(NOW.getTime() + 3_600_000));
		expect(result).toMatchObject({ ok: true, summary: { raised: 1, resolved: 0 } });
		expect(findings()).toHaveLength(2);
		expect(findings().every((f) => f.status === "new")).toBe(true);
	});

	it("raises nothing below the floor, and nothing when the story pass is turned off", async () => {
		exfiltrationTraces();
		settings({ storyScoreFloor: 20 });
		expect(await pass()).toMatchObject({ ok: true, summary: { raised: 0 } });
		mockHolder.db.analystSettings.rows[0].storyScoreFloor = 8;
		mockHolder.db.analystSettings.rows[0].storyTopN = 0;
		expect(await pass(new Date(NOW.getTime() + 3_600_000))).toMatchObject({ ok: true, summary: { raised: 0 } });
		expect(mocked(connectorDataCollector).mock.calls.length).toBeGreaterThan(0);
	});

	it("reads only the configured hours", async () => {
		settings({ storyWindowHours: 6 });
		await pass();
		const [[{ query }]] = mocked(intelligenceDataCollector).mock.calls.filter(([arg]) => (arg as { query: string }).query.includes("shield360_guard_events"));
		expect(query).toContain("occurred_at >= parseDateTimeBestEffort('2026-10-01 06:00:00')");
	});
});

describe("the narrative", () => {
	it("is not asked for with the analyst off; the story stands on its timeline", async () => {
		exfiltrationTraces();
		settings({ enabled: false });
		mocked(getChatConfigWithApiKey).mockResolvedValue({ data: { provider: "anthropic", model: "claude-sonnet-4-5", apiKey: "k" } });
		await pass();
		expect(generateText).not.toHaveBeenCalled();
		expect(findings()).toHaveLength(1);
		expect(findings()[0].evidence.story.score).toBe(15);
	});

	it("sends the model exactly the pseudonymized aggregates, and stores its account", async () => {
		exfiltrationTraces();
		settings();
		mocked(getChatConfigWithApiKey).mockResolvedValue({ data: { provider: "anthropic", model: "claude-sonnet-4-5", apiKey: "k" } });
		// The roster knows the person by name: a name anywhere in the brief would be aliased.
		visibilityOptions.mockResolvedValue({ people: [WHO.person], machines: [WHO.machine], pairs: [] });
		mocked(generateText).mockImplementationOnce(async () => ({
			text: "**What happened** person-1 added a new MCP tool, then read many files, then called a new domain.",
			finishReason: "stop",
			steps: [{ finishReason: "stop", toolResults: [] }],
			totalUsage: { inputTokens: 400, outputTokens: 120 },
		}));
		const result = await pass();
		expect(result).toMatchObject({ ok: true, summary: { explained: 1 } });
		const [[call]] = mocked(generateText).mock.calls;
		expect(call.system).toBe(STORY_SYSTEM_PROMPT);
		expect(call.messages).toEqual([
			{
				role: "user",
				content: [
					"Subject: person-1 (person)",
					"Score: 15; a story needs 8. Before feedback weighting: 15 (weight 1).",
					"Known pattern: New MCP tool, file reads and outbound calls",
					"All its signals fall within 40 minutes of each other.",
					"Timeline, oldest first:",
					"- 2026-10-01 08:00 UTC to 2026-10-01 08:05 UTC: New MCP tool, never seen before, 3 events, 1 distinct destination",
					"- 2026-10-01 08:10 UTC to 2026-10-01 08:40 UTC: Spike in file reads, 120 events",
					"- 2026-10-01 08:45 UTC to 2026-10-01 08:50 UTC: Outbound calls to a new domain, 4 events, 2 distinct destinations",
				].join("\n"),
			},
		]);
		const [row] = findings();
		expect(row.summary).toContain("### The analyst's account\n**What happened** person-1 added a new MCP tool");
		expect(row.model).toBe("claude-sonnet-4-5");
		expect(mockHolder.db.analystRun.rows[0]).toMatchObject({ feature: "analyst.story", outcome: "ok" });
		// A second pass over the same events keeps the account rather than asking again.
		await pass(new Date(NOW.getTime() + 3_600_000));
		expect(generateText).toHaveBeenCalledTimes(1);
		expect(findings()[0].summary).toContain("The analyst's account");
	});

	it("narrates at most the top N stories a pass", async () => {
		settings({ storyTopN: 1 });
		mocked(getChatConfigWithApiKey).mockResolvedValue({ data: { provider: "anthropic", model: "claude-sonnet-4-5", apiKey: "k" } });
		mocked(generateText).mockImplementation(async () => ({ text: "**What happened** x", finishReason: "stop", steps: [{ finishReason: "stop" }], totalUsage: { inputTokens: 1, outputTokens: 1 } }));
		mocked(intelligenceDataCollector).mockImplementation(async ({ query }: { query: string }) =>
			query.includes("shield360_guard_events")
				? {
						data: ["a", "b", "c"].flatMap((p) => [
							{ person: p, machine: "", agent: "", family: "sent_anyway", n: 2, first_ms: T0, last_ms: T0, dests: 1 },
							{ person: p, machine: "", agent: "", family: "unapproved_model", n: 1, first_ms: T0 + MIN, last_ms: T0 + MIN, dests: 1 },
						]),
					}
				: { data: [] }
		);
		const result = await pass();
		expect(result).toMatchObject({ ok: true, summary: { raised: 1, explained: 1 } });
	});
});

describe("feedback", () => {
	it("weights the story's pattern in this environment, bounded, and the next pass scores with it", async () => {
		exfiltrationTraces();
		await pass();
		const [row] = findings();
		const by = { userId: "user_a", email: "a@acme.test" };
		await changeFinding("cfg_a", row.id, { feedback: "noise" }, by);
		expect(mockHolder.db.analystPatternWeight.rows).toEqual([expect.objectContaining({ databaseConfigId: "cfg_a", organisationId: "org_a", pattern: "mcp_exfiltration", useful: 0, noise: 1, weight: 0.7 })]);
		// Changing the vote takes the old one back.
		await changeFinding("cfg_a", row.id, { feedback: "useful" }, by);
		expect(mockHolder.db.analystPatternWeight.rows[0]).toMatchObject({ useful: 1, noise: 0, weight: 1.2 });
		await changeFinding("cfg_a", row.id, { feedback: null }, by);
		expect(mockHolder.db.analystPatternWeight.rows[0]).toMatchObject({ useful: 0, noise: 0, weight: 1 });
		await changeFinding("cfg_a", row.id, { feedback: "noise" }, by);
		await pass(new Date(NOW.getTime() + 3_600_000));
		expect(findings()[0].evidence.story).toMatchObject({ rawScore: 15, weight: 0.7, score: 10.5 });
	});
});
