/**
 * @jest-environment node
 *
 * The weekly briefing: its week is Monday 08:00 in the organisation's zone
 * (UTC without one); its numbers are assembled first, each source on its
 * own; the model is sent those numbers pseudonymised and nothing else; prose
 * with a number that is not one of the facts', or no prose at all, falls back
 * to the templated briefing; it is stored once per environment and week, the
 * last week's superseded, announced once with a link only; and the hourly
 * tick writes the ones that have come due, each on its own lease.
 */
const { createAnalystDb } = require("../../../fixtures/analyst-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("ai", () => ({ generateText: jest.fn(), stepCountIs: jest.fn((n: number) => ({ stepCount: n })) }));
jest.mock("@/lib/platform/chat/stream", () => ({ getModelInstance: jest.fn(() => ({ modelId: "mock-model" })) }));
jest.mock("@/lib/platform/chat/config", () => ({ getChatConfigWithApiKey: jest.fn(), getChatConfig: jest.fn() }));
jest.mock("@/lib/platform/chat/litellm", () => ({ platformChatConfig: jest.fn(() => null) }));
jest.mock("@/lib/platform/chat/metering", () => ({ meterChatUsage: jest.fn(async () => true) }));
jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(async () => ({ data: [] })),
	dataCollector: jest.fn(async () => ({ data: [] })),
	connectorDataCollector: jest.fn(async () => ({ data: [] })),
}));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn(async () => undefined) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
const visibilityOptions = jest.fn();
jest.mock("@/lib/platform/collector/queries", () => ({
	...jest.requireActual("@/lib/platform/collector/queries"),
	getVisibilityOptions: (...args: unknown[]) => visibilityOptions(...args),
}));
const spendReport = jest.fn();
jest.mock("@/lib/platform/collector/spend-report", () => ({ getSpendReport: (...args: unknown[]) => spendReport(...args) }));
// SHIELD: the narrative reads the headline total; here it is the fixture's billed figure.
jest.mock("@/lib/platform/spend/ai-cost", () => ({ readAiCost: async (_t: unknown, _w: unknown, totals: { billed: number }) => ({ total: totals.billed }) }));
const riskRegister = jest.fn();
jest.mock("@/lib/platform/governance/risk", () => ({ getRiskRegister: (...args: unknown[]) => riskRegister(...args) }));
const controlsReport = jest.fn();
jest.mock("@/lib/platform/governance/controls", () => ({ getControlsReport: (...args: unknown[]) => controlsReport(...args) }));
const violationFeed = jest.fn();
jest.mock("@/lib/platform/compliance/violations-feed", () => ({
	FEED_CATEGORIES: ["sensitive_data", "ai_tool", "unapproved_model", "sequence", "prompt_injection"],
	getViolationFeed: (...args: unknown[]) => violationFeed(...args),
}));

import { generateText } from "ai";
import { getChatConfigWithApiKey } from "@/lib/platform/chat/config";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { briefingWeek } from "@/lib/platform/analyst/narrative/week";
import { runDueNarratives, runNarrative } from "@/lib/platform/analyst/narrative/schedule";
import { extractNumbers, NARRATIVE_SYSTEM_PROMPT, narrativeBrief, unsupportedNumbers, writeBriefing } from "@/lib/platform/analyst/narrative/write";
import { toFindingViewFor } from "@/lib/platform/analyst/findings";
import type { NarrativeFacts } from "@/lib/platform/analyst/types";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const TARGET = { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a" };
const MODEL = { provider: "anthropic", model: "claude-sonnet-4-5", apiKey: "k" };
// Thursday 1 October 2026; the week due is Monday 28 September.
const NOW = new Date("2026-10-01T12:00:00Z");

function answer(text: string) {
	mocked(generateText).mockImplementationOnce(async () => ({ text, finishReason: "stop", steps: [{ finishReason: "stop", toolResults: [] }], totalUsage: { inputTokens: 900, outputTokens: 300 } }));
}

const register = {
	summary: { highOrCritical: 1 },
	risks: [
		{ title: "Ana Lima pastes contracts into ChatGPT", score: 20, level: "critical", status: "open" },
		{ title: "Old risk", score: 4, level: "low", status: "closed" },
	],
};

beforeEach(() => {
	jest.clearAllMocks();
	mockHolder.db = createAnalystDb();
	mockHolder.db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a", project: { organisationId: "org_a" } });
	mockHolder.db.organisation.rows.push({ id: "org_a", timezone: null });
	mockHolder.db.collectorDevice.rows.push({ databaseConfigId: "cfg_a", username: "Ana Lima", hostname: "ana-mbp" });
	mocked(generateText).mockReset();
	mocked(getChatConfigWithApiKey).mockResolvedValue({ data: null });
	visibilityOptions.mockResolvedValue({ people: [], machines: [], pairs: [] });
	spendReport.mockImplementation(async (window: { start: Date }) => ({ totals: { billed: window.start.getTime() >= Date.parse("2026-09-21T08:00:00Z") ? 1240 : 1000 } }));
	riskRegister.mockResolvedValue(register);
	controlsReport.mockResolvedValue({ frameworks: [{ id: "eu_ai_act", name: "EU AI Act", summary: { met: 12, gap: 3, no_evidence: 1, not_applicable: 0, total: 16 } }] });
	violationFeed.mockImplementation(async (_t: string, window: { start: Date }) => ({
		summary: window.start.getTime() >= Date.parse("2026-09-21T08:00:00Z") ? { violations: 42, blocked: 30, sentAnyway: 5 } : { violations: 50, blocked: 31, sentAnyway: 9 },
	}));
});

describe("the week", () => {
	it("is due at Monday 08:00 in the organization's zone, covering the seven days before", () => {
		const utc = briefingWeek(NOW, null);
		expect(utc).toMatchObject({ key: "2026-09-28", zone: "UTC" });
		expect(utc.dueAt.toISOString()).toBe("2026-09-28T08:00:00.000Z");
		expect(utc.thisWeek.start.toISOString()).toBe("2026-09-21T08:00:00.000Z");
		expect(utc.lastWeek.start.toISOString()).toBe("2026-09-14T08:00:00.000Z");
		expect(briefingWeek(new Date("2026-09-28T07:59:00Z"), "UTC").key).toBe("2026-09-21");
		expect(briefingWeek(new Date("2026-09-28T08:00:00Z"), "UTC").key).toBe("2026-09-28");
		// 08:00 in New York is 12:00 UTC in September.
		const ny = briefingWeek(new Date("2026-09-28T11:59:00Z"), "America/New_York");
		expect(ny.key).toBe("2026-09-21");
		expect(briefingWeek(new Date("2026-09-28T12:00:00Z"), "America/New_York").dueAt.toISOString()).toBe("2026-09-28T12:00:00.000Z");
		expect(briefingWeek(NOW, "Not/AZone").zone).toBe("UTC");
	});
});

describe("checking the numbers", () => {
	const facts: NarrativeFacts = {
		week: { start: "2026-09-21T08:00:00.000Z", end: "2026-09-28T08:00:00.000Z", label: "21 September to 28 September 2026" },
		currency: "USD",
		spend: { thisWeek: 1240.5, lastWeek: 1000, changePct: 24 },
		risks: null,
		controls: null,
		findings: null,
		violations: { thisWeek: 42, lastWeek: 50, blocked: 30, sentAnyway: 5 },
		inventory: null,
		decisions: null,
	};

	it("accepts prose that uses only the facts' numbers, rounded as a reader would, and ignores aliases", () => {
		expect(unsupportedNumbers("Spend rose 24% to $1,240.50 ($1,241), against $1,000. person-3 sent 5 anyway; 42 violations, down from 50.", facts)).toEqual([]);
		expect(unsupportedNumbers("The week of 21 to 28 September 2026.", facts)).toEqual([]);
	});

	it("flags any number the facts do not hold", () => {
		expect(unsupportedNumbers("Spend rose 25% to $1,300.", facts)).toEqual([25, 1300]);
		expect(extractNumbers("machine-12 and person-4 aside, 3.5 and 1,000")).toEqual([3.5, 1000]);
	});
});

describe("writing the briefing", () => {
	const week = briefingWeek(NOW, null);

	it("sends the model the facts, pseudonymized, and keeps its prose when every number checks out", async () => {
		mocked(getChatConfigWithApiKey).mockResolvedValue({ data: MODEL });
		answer("Spend was $1,240 against $1,000 last week, up 24%. The top risk (score 20) concerns person-1. Violations fell from 50 to 42.");
		const outcome = await writeBriefing(TARGET, week, NOW);
		expect(outcome).toMatchObject({ created: true, source: "analyst" });
		const [call] = mocked(generateText).mock.calls[0];
		expect(call.system).toBe(NARRATIVE_SYSTEM_PROMPT);
		const brief = call.messages[0].content as string;
		expect(brief.startsWith("Facts:\n")).toBe(true);
		expect(brief).not.toContain("Ana");
		const sent = JSON.parse(brief.slice("Facts:\n".length)) as NarrativeFacts;
		expect(sent.risks?.top).toEqual([{ title: "person-1 pastes contracts into ChatGPT", score: 20, level: "critical" }]);
		expect(sent.spend).toEqual({ thisWeek: 1240, lastWeek: 1000, changePct: 24 });
		expect(sent.controls?.frameworks).toEqual([{ id: "eu_ai_act", name: "EU AI Act", met: 12, gap: 3, total: 16, change: null }]);
		expect(brief).toBe(`Facts:\n${JSON.stringify(sent, null, 1)}`);
		expect(narrativeBrief(sent)).toBe(brief);

		const row = mockHolder.db.analystFinding.rows[0];
		expect(row).toMatchObject({ kind: "narrative", sourceType: "narrative", severity: "info", dedupeKey: "narrative:cfg_a:2026-09-28", model: "claude-sonnet-4-5" });
		expect(row.summary).toContain("person-1");
		// A reader allowed to see people gets the name back; one who may not, the alias.
		expect(toFindingViewFor(row, true).summary).toContain("Ana Lima");
		expect(toFindingViewFor(row, false).summary).not.toContain("Ana");
	});

	it("falls back to the template when the prose has a number the facts do not, or the model cannot run", async () => {
		mocked(getChatConfigWithApiKey).mockResolvedValue({ data: MODEL });
		answer("Spend was $1,240, up 31% on last week.");
		const invented = await writeBriefing(TARGET, week, NOW);
		expect(invented.source).toBe("template");
		const row = mockHolder.db.analystFinding.rows[0];
		expect(row.summary).toContain("**Spend.**");
		expect(row.summary).not.toContain("31%");
		expect(row.evidence.narrative.source).toBe("template");

		mocked(getChatConfigWithApiKey).mockResolvedValue({ data: null });
		mocked(generateText).mockClear();
		expect((await writeBriefing(TARGET, week, NOW)).source).toBe("template");
		expect(generateText).not.toHaveBeenCalled();
	});

	it("writes from the sources that answered and names the ones that did not", async () => {
		riskRegister.mockRejectedValue(new Error("down"));
		violationFeed.mockRejectedValue(new Error("down"));
		await writeBriefing(TARGET, week, NOW);
		const evidence = mockHolder.db.analystFinding.rows[0].evidence.narrative;
		expect(evidence.unavailable.sort()).toEqual(["risks", "violations"]);
		expect(evidence.facts.risks).toBeNull();
		expect(evidence.facts.spend).toEqual({ thisWeek: 1240, lastWeek: 1000, changePct: 24 });
		expect(mockHolder.db.analystFinding.rows[0].summary).toContain("Not available this week");
	});

	it("is one finding per week, announced once with only a link and the week, and supersedes last week's", async () => {
		const last = briefingWeek(new Date("2026-09-24T12:00:00Z"), null);
		await writeBriefing(TARGET, last, new Date("2026-09-24T12:00:00Z"));
		await writeBriefing(TARGET, week, NOW);
		await writeBriefing(TARGET, week, NOW);
		const rows = mockHolder.db.analystFinding.rows;
		expect(rows.map((r: any) => [r.dedupeKey, r.status])).toEqual([
			["narrative:cfg_a:2026-09-21", "resolved"],
			["narrative:cfg_a:2026-09-28", "new"],
		]);
		expect(emitAlertEvent).toHaveBeenCalledTimes(2);
		const alert = mocked(emitAlertEvent).mock.calls[1][0];
		expect(alert).toMatchObject({ kind: "analyst.weekly_briefing", severity: "info", dedupeKey: "analyst.weekly_briefing:cfg_a:2026-09-28", link: `/analyst/findings?finding=${rows[1].id}` });
		expect(alert.attributes).toEqual({ week: "2026-09-28", findingId: rows[1].id });
		expect(JSON.stringify(alert)).not.toContain("Ana");
		// The control change is measured against the last briefing.
		controlsReport.mockResolvedValue({ frameworks: [{ id: "eu_ai_act", name: "EU AI Act", summary: { met: 14, gap: 1, total: 16 } }] });
		await writeBriefing(TARGET, week, NOW);
		expect(rows[1].evidence.narrative.facts.controls.frameworks[0].change).toEqual({ met: 2, gap: -2 });
	});
});

describe("the schedule", () => {
	// SHIELD: AI analyst on demand — the briefing writes itself only with automatic runs on.
	beforeEach(() => {
		mockHolder.db.analystSettings.rows.push({ organisationId: "org_a", enabled: true, autoRun: true }, { organisationId: "org_b", enabled: true, autoRun: true });
	});

	it("writes the briefings that have come due, once a week, each on its own lease", async () => {
		mockHolder.db.databaseConfig.rows.push({ id: "cfg_b", projectId: "proj_b", project: { organisationId: "org_b" } }, { id: "cfg_c", projectId: "proj_c", project: { organisationId: "org_a" } });
		mockHolder.db.organisation.rows.push({ id: "org_b", timezone: "Pacific/Kiritimati" });
		mockHolder.db.analystCheckScan.rows.push({ id: "s_c", databaseConfigId: "cfg_c", organisationId: "org_a", narrativeWeek: null, narrativeLockedUntil: new Date(NOW.getTime() + 60_000), summary: {} });
		const first = await runDueNarratives({ now: NOW });
		expect(first).toEqual({ due: 2, written: 2, busy: 0, failed: 0 });
		expect(mockHolder.db.analystCheckScan.rows.find((r: any) => r.databaseConfigId === "cfg_a")).toMatchObject({ narrativeWeek: "2026-09-28", narrativeLockedUntil: null });
		// An hour on, only the environment whose lease has run out is still due.
		expect(await runDueNarratives({ now: new Date(NOW.getTime() + 3_600_000) })).toEqual({ due: 1, written: 1, busy: 0, failed: 0 });
		expect(await runDueNarratives({ now: new Date(NOW.getTime() + 7_200_000) })).toEqual({ due: 0, written: 0, busy: 0, failed: 0 });
		// The next Monday 08:00 (UTC for cfg_a; the lease on cfg_c long gone) brings the next week.
		const nextWeek = new Date("2026-10-05T08:30:00Z");
		const second = await runDueNarratives({ now: nextWeek });
		expect(second.written).toBe(3);
	});

	it("refuses a second write of the same environment while one holds the lease", async () => {
		mockHolder.db.analystCheckScan.rows.push({ id: "s_a", databaseConfigId: "cfg_a", organisationId: "org_a", narrativeLockedUntil: new Date(NOW.getTime() + 60_000), summary: {} });
		expect(await runNarrative(TARGET, { now: NOW })).toEqual({ ok: false, reason: "busy" });
		expect(mockHolder.db.analystFinding.rows).toHaveLength(0);
	});

	it("fails one environment without stopping the next", async () => {
		mockHolder.db.databaseConfig.rows.push({ id: "cfg_b", projectId: "proj_b", project: { organisationId: "org_b" } });
		const original = mockHolder.db.analystFinding.upsert;
		mockHolder.db.analystFinding.upsert = jest.fn(async (args: any) => {
			if (args.create.databaseConfigId === "cfg_a") throw new Error("boom");
			return original(args);
		});
		expect(await runDueNarratives({ now: NOW })).toEqual({ due: 2, written: 1, busy: 0, failed: 1 });
	});
});
