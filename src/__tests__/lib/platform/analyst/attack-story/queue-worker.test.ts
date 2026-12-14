/**
 * @jest-environment node
 *
 * SHIELD: AI attack story — on demand by default: a person's "Build attack
 * story" queues it after the analyst's checks, an automatic one only where
 * the organization turned automatic runs on, held to the hourly cap. The job
 * reads nothing when the analyst refuses, keeps the records' story when the
 * model fails or cites nothing real, and its only writes are the story row and
 * one timeline entry.
 */
const mockSettings = jest.fn();
const mockModel = jest.fn();
const mockAllowance = jest.fn();
const mockDb = {
	securityCase: { findFirst: jest.fn() },
	analystAttackStory: { updateMany: jest.fn(), findUnique: jest.fn(), create: jest.fn(), count: jest.fn(), update: jest.fn() },
	securityCaseEvent: { create: jest.fn() },
};

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
jest.mock("@/lib/audit/record", () => ({ organisationOfConfig: async () => "o1" }));
jest.mock("@/lib/billing/fair-use", () => ({ checkPlatformAiAllowance: async () => false, recordPlatformAiUsage: jest.fn() }));
jest.mock("@/lib/platform/analyst/budget", () => ({ analystAllowance: (...a: unknown[]) => mockAllowance(...a) }));
jest.mock("@/lib/platform/analyst/model", () => ({ describeAnalystModel: (...a: unknown[]) => mockModel(...a) }));
jest.mock("@/lib/platform/analyst/settings", () => ({ getAnalystSettings: (...a: unknown[]) => mockSettings(...a) }));
jest.mock("@/lib/platform/cases/records", () => ({ getCase: jest.fn() }));
jest.mock("@/lib/platform/analyst/service", () => ({ runAnalystTask: jest.fn() }));
jest.mock("@/utils/crypto", () => ({ encryptValue: (v: string) => `sealed:${v}`, decryptValue: (v: string) => v }));

import { parseWindowHours, queueAttackStory, requestAttackStory } from "@/lib/platform/analyst/case-investigation/attack-story/queue";
import { buildAttackStory, type StoryDeps } from "@/lib/platform/analyst/case-investigation/attack-story/worker";

const CASE = "case00000000000000000000001";
const NOW = new Date("2026-11-17T12:00:00Z");
const T = "a".repeat(32);

beforeEach(() => {
	jest.clearAllMocks();
	mockSettings.mockResolvedValue({ enabled: true, autoRun: false, hourlyRunCap: null, pseudonymise: true });
	mockModel.mockResolvedValue({ configured: true, managed: false });
	mockAllowance.mockResolvedValue({ ok: true });
	mockDb.securityCase.findFirst.mockResolvedValue({ id: CASE, closedAt: null });
	mockDb.analystAttackStory.updateMany.mockResolvedValue({ count: 0 });
	mockDb.analystAttackStory.findUnique.mockResolvedValue(null);
	mockDb.analystAttackStory.create.mockResolvedValue({});
	mockDb.analystAttackStory.count.mockResolvedValue(0);
	mockDb.analystAttackStory.update.mockResolvedValue({});
});

describe("requestAttackStory (on demand)", () => {
	it("queues a manual run in the caller's environment", async () => {
		expect(await requestAttackStory("cfg1", CASE, "u1", 2, NOW)).toBeNull();
		expect(mockDb.securityCase.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: CASE, databaseConfigId: "cfg1" } }));
		expect(mockDb.analystAttackStory.create).toHaveBeenCalledWith({ data: expect.objectContaining({ caseId: CASE, databaseConfigId: "cfg1", trigger: "manual", status: "pending", windowHours: 2 }) });
	});
	it("does not find a case of another environment", async () => {
		mockDb.securityCase.findFirst.mockResolvedValue(null);
		expect(await requestAttackStory("cfg2", CASE, "u1", 2, NOW)).toMatchObject({ status: 404 });
	});
	it("respects the analyst switch, the model and the limits", async () => {
		mockSettings.mockResolvedValueOnce({ enabled: false });
		expect(await requestAttackStory("cfg1", CASE, "u1", 2, NOW)).toMatchObject({ status: 409 });
		mockModel.mockResolvedValueOnce({ configured: false });
		expect(await requestAttackStory("cfg1", CASE, "u1", 2, NOW)).toMatchObject({ status: 409 });
		mockAllowance.mockResolvedValueOnce({ ok: false, reason: "budget" });
		expect(await requestAttackStory("cfg1", CASE, "u1", 2, NOW)).toMatchObject({ status: 429 });
		expect(mockDb.analystAttackStory.create).not.toHaveBeenCalled();
	});
	it("refuses a closed case and one already queued", async () => {
		mockDb.securityCase.findFirst.mockResolvedValueOnce({ id: CASE, closedAt: NOW });
		expect(await requestAttackStory("cfg1", CASE, "u1", 2, NOW)).toMatchObject({ status: 409 });
		mockDb.analystAttackStory.findUnique.mockResolvedValueOnce({ id: "x" });
		expect(await requestAttackStory("cfg1", CASE, "u1", 2, NOW)).toMatchObject({ status: 409 });
	});
	it("checks the window", () => {
		expect(parseWindowHours(undefined)).toBe(2);
		expect(parseWindowHours(6)).toBe(6);
		expect(parseWindowHours(0)).toBeNull();
		expect(parseWindowHours(13)).toBeNull();
		expect(parseWindowHours(1.5)).toBeNull();
		expect(parseWindowHours("2")).toBeNull();
	});
});

describe("queueAttackStory (automatic)", () => {
	const found = { id: CASE, databaseConfigId: "cfg1", organisationId: "o1" };
	it("does nothing while the organization runs the analyst on demand", async () => {
		expect(await queueAttackStory(found, NOW)).toBe("on_demand");
		expect(mockDb.analystAttackStory.create).not.toHaveBeenCalled();
	});
	it("queues when automatic runs are on, and skips over the hourly cap", async () => {
		mockSettings.mockResolvedValue({ enabled: true, autoRun: true, hourlyRunCap: 5 });
		expect(await queueAttackStory(found, NOW)).toBe("queued");
		expect(mockDb.analystAttackStory.create).toHaveBeenLastCalledWith({ data: expect.objectContaining({ trigger: "auto", status: "pending" }) });
		mockDb.analystAttackStory.count.mockResolvedValue(5);
		expect(await queueAttackStory(found, NOW)).toBe("storm_cap");
		expect(mockDb.analystAttackStory.create).toHaveBeenLastCalledWith({ data: expect.objectContaining({ status: "skipped", reason: "storm_cap" }) });
	});
});

describe("buildAttackStory", () => {
	const job = { id: "j1", organisationId: "o1", databaseConfigId: "cfg1", caseId: CASE, status: "running", reason: null, trigger: "manual", windowHours: 2, requestedByUserId: "u1", attempts: 1, lockedUntil: null, story: null, targetSealed: null, runId: null, queuedAt: NOW, startedAt: NOW, finishedAt: null };
	const detail = { id: CASE, title: "WAF burst", severity: "high", status: "investigating", source: "detection", createdAt: "2026-11-17T11:00:00.000Z", evidence: [], events: [] };
	const requestRow = { time: "2026-11-17 11:00:00.000000000", trace_id: T, span_id: "1".repeat(16), status: "403", answered: "true", edge_rules: ["waf.blocked"], edge_decisions: ["blocked"], edge_attacks: ["sqli"], method: "GET", route: "/login" };
	const reader = {
		traces: jest.fn(async (_c: string, build: (t: string) => { sql: string }) => {
			const sql = build("t").sql;
			if (sql.includes("GROUP BY client")) return [{ client: "203.0.113.9", network: "203.0.113.0/24", waf: 1, edge_events: 1 }];
			if (sql.includes("{client:String}")) return [requestRow];
			return [];
		}),
		collector: jest.fn(async () => []),
		actions: jest.fn(async () => []),
		appCosts: jest.fn(async () => null),
		isSubject: jest.fn(async () => false),
	};
	const deps = (run: StoryDeps["run"]): StoryDeps => ({ reader, run, getCase: async () => detail as never });
	const pseudonymiser = { text: (s: string) => s, alias: () => "x" };
	const runWith = (text: string): StoryDeps["run"] =>
		jest.fn(async (task) => {
			const prepared = await task.prepare({ pseudonymiser: pseudonymiser as never, settings: {} as never });
			expect(prepared.brief).toContain("203.0.113.0/24");
			expect(prepared.brief).not.toContain("203.0.113.9");
			expect(prepared.tools).toBeUndefined();
			return { status: "ok" as const, runId: "run1", text, subjects: [], provider: "p", model: "m", promptTokens: 1, completionTokens: 1, costUsd: 0, steps: 1, wrappedUp: false };
		});

	it("reads nothing when the analyst refuses", async () => {
		const run = jest.fn(async () => ({ status: "refused" as const, reason: "budget" as const }));
		expect(await buildAttackStory(job as never, NOW, deps(run))).toBe("skipped");
		expect(reader.traces).not.toHaveBeenCalled();
		expect(mockDb.analystAttackStory.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "skipped", reason: "budget" }) }));
	});

	it("stores the AI's story over real records, sealed client, and one timeline entry", async () => {
		const answer = JSON.stringify({ summary: "Blocked SQL injection.", steps: [{ stage: "exploit", title: "SQLi on login", narrative: "Edge blocked it.", evidence: ["E1"], technique: "T1190", confidence: "high" }, { stage: "data", title: "Fake", evidence: ["E77"] }] });
		expect(await buildAttackStory(job as never, NOW, deps(runWith(answer)))).toBe("done");
		const data = mockDb.analystAttackStory.update.mock.calls.at(-1)[0].data;
		expect(data.status).toBe("done");
		expect(data.targetSealed).toBe("sealed:203.0.113.9");
		expect(data.story.narratedBy).toBe("ai");
		expect(data.story.dropped).toBe(1);
		expect(data.story.steps).toHaveLength(1);
		expect(JSON.stringify(data.story)).not.toContain("203.0.113.9");
		expect(mockDb.securityCaseEvent.create).toHaveBeenCalledTimes(1);
		expect(mockDb.securityCaseEvent.create.mock.calls[0][0].data).toMatchObject({ caseId: CASE, action: "ai_attack_story", actorUserId: null });
	});

	it("keeps the records' story when the model cites nothing real", async () => {
		expect(await buildAttackStory(job as never, NOW, deps(runWith("no json here")))).toBe("done");
		const data = mockDb.analystAttackStory.update.mock.calls.at(-1)[0].data;
		expect(data.story.narratedBy).toBe("records");
		expect(data.reason).toBe("ai_unusable");
	});
});
