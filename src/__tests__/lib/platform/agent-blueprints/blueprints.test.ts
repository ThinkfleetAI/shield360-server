/**
 * @jest-environment node
 *
 * SHIELD: agent Blueprints — what a Blueprint covers, drift against what the
 * agent holds and did, drafting, taking drift in, and the drift alerts.
 */
const mockStore = { approvedSpecCached: jest.fn(), currentAccess: jest.fn(), observedTargets: jest.fn() };
jest.mock("@/lib/platform/agent-blueprints/store", () => ({
	get approvedSpecCached() {
		return mockStore.approvedSpecCached;
	},
	get currentAccess() {
		return mockStore.currentAccess;
	},
	get observedTargets() {
		return mockStore.observedTargets;
	},
}));
const mockScope = jest.fn();
jest.mock("@/lib/platform/agent-authorization/alerts", () => ({
	get scopeOf() {
		return mockScope;
	},
}));
const mockDb = { agentBlueprint: { findMany: jest.fn(), updateMany: jest.fn() } };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
jest.mock("@/lib/modules/jobs", () => ({ moduleJobGate: () => ({ allows: async () => true }) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { checkDecisionDrift, runBlueprintDriftAlerts } from "@/lib/platform/agent-blueprints/alerts";
import { covers, draftSpec, driftOf, driftSignature, emptySpec, parseSpec, withDrift, type BlueprintSpec, type CurrentAccess } from "@/lib/platform/agent-blueprints/spec";

const spec = (patch: Partial<BlueprintSpec> = {}): BlueprintSpec => ({ ...emptySpec(), ...patch });
const current = (patch: Partial<CurrentAccess> = {}): CurrentAccess => ({ models: [], tools: [], data: [], destinations: [], monthlySpendUsd: null, monthUsd: 0, ...patch });
const now = new Date("2026-11-09T12:00:00Z");

beforeEach(() => jest.clearAllMocks());

describe("what a Blueprint covers", () => {
	const s = spec({ models: ["gpt-4o-mini", "claude-*", "openai/o4-*"], tools: ["github.create_issue", "jira.*"], data: ["orders", "crm_*"], destinations: ["api.example.com", "*.stripe.com"] });
	it.each([
		["model", "gpt-4o-mini", true],
		["model", "GPT-4O-MINI", true],
		["model", "claude-sonnet-4", true],
		["model", "openai/o4-mini", true],
		["model", "gpt-4o", false],
		["model", "*", false],
		["tool", "github.create_issue", true],
		["tool", "github.delete_repo", false],
		["tool", "jira.create_ticket", true],
		["tool", "jira.*", true],
		["tool", "github.*", false],
		["data", "orders", true],
		["data", "crm_contacts", true],
		["data", "payroll", false],
		["destination", "api.example.com", true],
		["destination", "api.stripe.com", true],
		["destination", "evil.example.net", false],
		["destination", "*.example.com", false],
	])("%s %s → %s", (dimension, target, want) => {
		expect(covers(s, dimension as "model", target)).toBe(want);
	});
});

describe("drift", () => {
	it("finds permissions it holds, things it used or tried, and spend", () => {
		const s = spec({ models: ["gpt-4o-mini"], tools: ["github.create_issue"], monthlySpendUsd: 50 });
		const items = driftOf(
			s,
			current({ models: ["gpt-4o-mini", "gpt-4o"], tools: ["github.create_issue", "github.*"], monthlySpendUsd: 100, monthUsd: 61.234 }),
			[
				{ dimension: "model", target: "gpt-4o-mini", outcome: "allow", count: 9, lastAt: "2026-11-09T10:00:00Z" },
				{ dimension: "model", target: "o3", outcome: "allow", count: 2, lastAt: "2026-11-09T09:00:00Z" },
				{ dimension: "model", target: "o3", outcome: "deny", count: 1, lastAt: "2026-11-09T11:00:00Z" },
				{ dimension: "destination", target: "pastebin.com", outcome: "deny", count: 3, lastAt: "2026-11-08T09:00:00Z" },
				{ dimension: "status", target: "", outcome: "deny", count: 1, lastAt: "2026-11-08T09:00:00Z" },
			]
		);
		expect(items).toEqual([
			{ kind: "permission", dimension: "model", target: "gpt-4o" },
			{ kind: "permission", dimension: "tool", target: "github.*" },
			{ kind: "permission", dimension: "spend", target: "100" },
			{ kind: "spend", dimension: "spend", target: "61.23" },
			{ kind: "used", dimension: "model", target: "o3", count: 2, lastAt: "2026-11-09T09:00:00Z" },
			{ kind: "attempted", dimension: "destination", target: "pastebin.com", count: 3, lastAt: "2026-11-08T09:00:00Z" },
		]);
		expect(driftOf(spec({ models: ["*"] }), current({ models: ["gpt-4o"] }), [])).toEqual([]);
	});

	it("takes chosen drift into a new spec", () => {
		const s = spec({ models: ["gpt-4o-mini"], monthlySpendUsd: 50 });
		const next = withDrift(
			s,
			[
				{ kind: "used", dimension: "model", target: "O3" },
				{ kind: "spend", dimension: "spend", target: "61.23" },
			],
			current({ monthUsd: 61.23 })
		);
		expect(next).toEqual(spec({ models: ["gpt-4o-mini", "o3"], monthlySpendUsd: 62 }));
	});

	it("drafts from what the agent holds and used", () => {
		const draft = draftSpec(current({ models: ["gpt-4o-mini"], tools: ["github.*"], data: ["orders"], monthUsd: 10 }), [
			{ dimension: "model", target: "o3", outcome: "allow", count: 1, lastAt: "" },
			{ dimension: "destination", target: "evil.example", outcome: "deny", count: 5, lastAt: "" },
		]);
		expect(draft).toEqual(spec({ models: ["gpt-4o-mini", "o3"], tools: ["github.*"], data: ["orders"], monthlySpendUsd: 15 }));
	});

	it("signs drift without refusals, so tries alone never re-raise the daily alert", () => {
		expect(driftSignature([{ kind: "attempted", dimension: "model", target: "x" }])).toBe("");
		expect(driftSignature([{ kind: "permission", dimension: "model", target: "B" }, { kind: "spend", dimension: "spend", target: "3" }])).toBe("permission:model:b|spend:spend:");
	});

	it.each([[null], [[]], [{ models: "gpt" }], [{ models: ["a b"] }], [{ monthlySpendUsd: -1 }], [{ tools: Array(201).fill("x.y").map((t, i) => `${t}${i}`) }]])("refuses %j", (body) => {
		expect(() => parseSpec(body)).toThrow();
	});
});

describe("drift alerts", () => {
	const agent = { id: "a1", name: "support-bot", tenantId: "t1" };
	const emit = jest.fn();

	it("raises one at once for a target outside the approved Blueprint", async () => {
		mockStore.approvedSpecCached.mockResolvedValue(spec({ models: ["gpt-4o-mini"] }));
		mockScope.mockResolvedValue({ organisationId: "o1", projectId: "p1" });
		expect(await checkDecisionDrift(agent, { dimension: "model", target: "gpt-4o-mini", outcome: "allow" }, now, { emit })).toBe(false);
		expect(await checkDecisionDrift(agent, { dimension: "model", target: "o3", outcome: "allow" }, now, { emit })).toBe(true);
		expect(emit).toHaveBeenCalledWith(
			expect.objectContaining({ kind: "agent_blueprint.drift", severity: "warning", databaseConfigId: "t1", dedupeKey: "agent-blueprint:drift:a1:model:o3:2026-11-09", attributes: { dimension: "model", target: "o3", outcome: "allow" } })
		);
		await checkDecisionDrift(agent, { dimension: "destination", target: "pastebin.com", outcome: "deny" }, now, { emit });
		expect(emit.mock.calls[1][0].severity).toBe("info");
		// No approved Blueprint, another dimension, or a failure: nothing raised, nothing thrown.
		mockStore.approvedSpecCached.mockResolvedValueOnce(null);
		expect(await checkDecisionDrift(agent, { dimension: "model", target: "o3", outcome: "allow" }, now, { emit })).toBe(false);
		expect(await checkDecisionDrift(agent, { dimension: "status", target: "x", outcome: "deny" }, now, { emit })).toBe(false);
		mockStore.approvedSpecCached.mockRejectedValueOnce(new Error("db down"));
		expect(await checkDecisionDrift(agent, { dimension: "model", target: "o3", outcome: "allow" }, now, { emit })).toBe(false);
		expect(emit).toHaveBeenCalledTimes(2);
	});

	it("raises the daily alert once per change in permission or spend drift", async () => {
		mockScope.mockResolvedValue({ organisationId: "o1", projectId: "p1" });
		mockStore.currentAccess.mockResolvedValue(current({ models: ["gpt-4o"] }));
		mockStore.observedTargets.mockResolvedValue([]);
		mockDb.agentBlueprint.updateMany.mockResolvedValue({ count: 1 });
		const row = { id: "b1", agentId: "a1", databaseConfigId: "t1", spec: spec({ models: ["gpt-4o-mini"] }), driftAlertedFor: "", agent: { name: "bot" } };
		mockDb.agentBlueprint.findMany.mockResolvedValue([row]);
		expect(await runBlueprintDriftAlerts(now, { emit })).toEqual({ checked: 1, drifting: 1, alerts: 1, failed: 0 });
		expect(mockDb.agentBlueprint.updateMany).toHaveBeenCalledWith({ where: { id: "b1", driftAlertedFor: "" }, data: { driftAlertedFor: "permission:model:gpt-4o" } });
		// The same drift again: no second alert.
		mockDb.agentBlueprint.findMany.mockResolvedValue([{ ...row, driftAlertedFor: "permission:model:gpt-4o" }]);
		expect(await runBlueprintDriftAlerts(now, { emit })).toEqual({ checked: 1, drifting: 1, alerts: 0, failed: 0 });
		expect(emit).toHaveBeenCalledTimes(1);
	});
});
