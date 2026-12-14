/**
 * @jest-environment node
 *
 * The AI spend & risk report's reads keep aggregates only. Every source is
 * given content a report must never carry — a masked snippet, a detected
 * value's fingerprint, an account identifier, a key hint, a key's and an
 * agent's name — and none of it reaches the data, the HTML or the model; a
 * source that fails leaves its section null; the analyst's briefing is used
 * only when the analyst wrote it, pseudonymised for the reader.
 */
const SECRET_SNIPPET = "SNIPPET-ssn-123-45-6789";
const SECRET_IDENTIFIER = "IDENT-ana.private@gmail.example";
const SECRET_KEY_NAME = "KEYNAME-prod-billing";
const SECRET_AGENT = "AGENTNAME-ana-personal-bot";
const SECRET_FINGERPRINT = "FPRINT-0123456789abcdef";

const mockFindFirst = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		organisation: { findUnique: jest.fn(async () => ({ name: "Acme Ltd" })) },
		databaseConfig: { findUnique: jest.fn(async () => ({ environment: "production", project: { name: "Acme" } })) },
		budget: {
			findMany: jest.fn(async () => [
				{ name: "Engineering AI", scopeType: "team", period: "monthly", amountUsd: 1000, status: "at_risk", snapshot: { spent: 800, forecast: { point: 1200 } } },
			]),
		},
		analystFinding: { findFirst: (...args: unknown[]) => mockFindFirst(...args) },
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/app/auth", () => ({ authOptions: {} }));

const breakdown = (rows: { key: string; withSubscriptions: number; responses: number }[]) => ({ rows, distinct: rows.length });
jest.mock("@/lib/platform/collector/spend-report", () => ({
	getSpendReport: jest.fn(async () => ({
		totals: { unpricedResponses: 0, unassignedSeatCost: 50 },
		byTool: breakdown([{ key: "Claude Code", withSubscriptions: 900, responses: 100 }]),
		byModel: breakdown([{ key: "claude-sonnet-4", withSubscriptions: 900, responses: 100 }]),
		byDepartment: breakdown([{ key: "Engineering", withSubscriptions: 900, responses: 100 }]),
		byPerson: breakdown([
			{ key: "ana", withSubscriptions: 600, responses: 60 },
			{ key: "unknown", withSubscriptions: 1, responses: 1 },
		]),
		shadow: {
			items: [
				{ name: "Perplexity", vendor: "Perplexity", status: "shadow", people: ["ana", "bo"], value: 12.345, keys: [SECRET_FINGERPRINT] },
				{ name: "Claude", vendor: "Anthropic", status: "sanctioned", people: ["ana"], value: 1, keys: [] },
			],
		},
	})),
}));
jest.mock("@/lib/platform/finance/ledger", () => ({
	financeLedger: jest.fn(async () => ({
		currency: "USD",
		total: 1000,
		previousTotal: 800,
		estimated: 100,
		billedShare: 0.9,
		parts: [{ key: "seats", amount: 900, basis: "contract", lines: [{ label: SECRET_KEY_NAME, amount: 1, detail: "", source: "" }] }],
		byVendor: [{ key: "anthropic", label: "Anthropic", amount: 1000, estimated: 0 }],
	})),
}));
jest.mock("@/lib/platform/spend/reconcile", () => ({
	reconcileSpend: jest.fn(async () => ({
		connected: false,
		currency: "USD",
		api: { actual: 0, estimate: 100, variance: -100, variancePct: null },
		byVendor: [],
		byPerson: [{ userName: "ana", keys: 1, actual: 0, estimate: 1, variance: 0, variancePct: null }],
		reasons: { unseenKeySpend: 0, unseenKeys: 0, unkeyedSpend: 0, unpricedResponses: 0, untrackedValue: 0, unknownKeys: 0 },
	})),
}));
jest.mock("@/lib/platform/spend/read", () => ({
	vendorSpend: jest.fn(async () => ({
		seats: [{ product: "ChatGPT Team", assigned: 10, active30: 7, idle: 3, unknown: 0, monthlyCost: 300 }],
		idleSeats: [
			{ product: "ChatGPT Team", user: "ana", displayName: "Ana Lopez", lastActiveAt: null, monthlyCost: 30 },
			{ product: "ChatGPT Team", user: "bo", displayName: "Bo Chen", lastActiveAt: null, monthlyCost: 30 },
		],
	})),
}));
jest.mock("@/lib/platform/governance/inventory", () => ({
	getInventory: jest.fn(async () => ({
		policyEnabled: true,
		summary: { total: 5, active: 4, byType: { tool: 2, api_key: 1, agent: 1 }, notApproved: 3, unreviewed: 1, highRisk: 0, unowned: 0, rejectedInUse: 1, decisionsExpired: 0 },
		assets: [
			{ name: "DeepSeek Chat", type: "tool", vendor: "DeepSeek", status: "rejected", active: true, people: ["ana", "bo"], reportedUsers: 0 },
			{ name: SECRET_KEY_NAME, type: "api_key", vendor: "OpenAI", status: "not_approved", active: true, people: ["ana"], reportedUsers: 0 },
			{ name: SECRET_AGENT, type: "agent", vendor: "", status: "not_approved", active: true, people: ["ana"], reportedUsers: 0 },
			{ name: "Copilot", type: "tool", vendor: "GitHub", status: "approved", active: true, people: ["ana"], reportedUsers: 0 },
		],
	})),
}));
jest.mock("@/lib/platform/ai-accounts/read", () => ({
	...jest.requireActual("@/lib/platform/ai-accounts/read"),
	listAccountIdentities: jest.fn(async (_tenant: string, _options: unknown, deps: { decrypt: (v: string) => string }) => [
		{ kind: "personal", userName: "ana", hostName: "ana-mbp", tool: "ChatGPT", identifier: SECRET_IDENTIFIER, decrypted: deps.decrypt("cipher") },
		{ kind: "company", userName: "bo", hostName: "bo-mbp", tool: "ChatGPT", identifier: SECRET_IDENTIFIER },
	]),
}));
jest.mock("@/lib/platform/compliance/guard-events", () => ({
	getGuardEventsReport: jest.fn(async () => ({
		summary: { events: 4, blocked: 1, redacted: 2, warned: 1, warnedSent: 0, allowed: 0, people: 2, computers: 2, apps: 0 },
		byKind: [{ kind: "ssn", events: 4, blocked: 1 }],
		byPerson: [{ userName: "ana", events: 4, blocked: 1, lastAt: "" }],
		events: [{ eventId: "e1", userName: "ana", findings: [{ kind: "ssn", masked: SECRET_SNIPPET, fingerprint: SECRET_FINGERPRINT }] }],
	})),
}));
jest.mock("@/lib/platform/compliance/injection-events", () => ({
	getInjectionEventsReport: jest.fn(async () => {
		throw new Error("table missing");
	}),
}));
jest.mock("@/lib/platform/collector/enrollment", () => ({
	listCollectorDevices: jest.fn(async () => [
		{ id: "d1", kind: "machine", hostname: "ana-mbp", username: "ana", enrolledAt: new Date("2026-01-01"), lastSeenAt: new Date("2026-10-30"), revokedAt: null },
		{ id: "d2", kind: "machine", hostname: "old", username: "bo", enrolledAt: new Date("2026-01-01"), lastSeenAt: new Date("2026-09-01"), revokedAt: null },
		{ id: "d3", kind: "browser", hostname: "", username: "ana", enrolledAt: new Date("2026-01-01"), lastSeenAt: new Date("2026-10-31"), revokedAt: null },
		{ id: "d4", kind: "machine", hostname: "gone", username: "cy", enrolledAt: new Date("2026-01-01"), lastSeenAt: new Date("2026-05-01"), revokedAt: new Date("2026-06-01") },
	]),
}));
jest.mock("@/lib/platform/collector/policy", () => ({ getCollectorPolicy: jest.fn(async () => ({ agentGuard: "warn" })) }));
jest.mock("@/lib/platform/analyst/checks/data", () => ({
	collectorFeeds: jest.fn(async () => [
		{ collectorId: "d1", hostName: "ana-mbp", userName: "ana", heartbeatDays: 7, lastHeartbeat: "", dataRows: 10 },
		{ collectorId: "d2", hostName: "old", userName: "bo", heartbeatDays: 5, lastHeartbeat: "", dataRows: 0 },
	]),
}));
jest.mock("@/lib/platform/identity/read", () => ({ departmentsByUser: jest.fn(async () => new Map([["ana", "Engineering"]])) }));

import { gatherAiSpendRiskData, plainProse } from "@/lib/reports/ai-spend-risk/gather";
import { buildAiSpendRiskModel } from "@/lib/reports/ai-spend-risk/model";
import { renderAiSpendRiskHtml } from "@/lib/reports/ai-spend-risk/render";
import { monthPeriod } from "@/lib/reports/ai-spend-risk/period";
import { listAccountIdentities } from "@/lib/platform/ai-accounts/read";

const target = { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a" };
const period = monthPeriod("2026-10", "UTC")!;
const now = new Date("2026-11-02T07:00:00Z");

const narrativeRow = (provider: string | null) => ({
	id: "f1",
	organisationId: "org_a",
	databaseConfigId: "cfg_a",
	kind: "narrative",
	title: "Weekly briefing",
	summary: "## Week\n**ana** drove most spend through [Claude Code](https://x.example). Engineering grew.",
	severity: "info",
	confidence: "high",
	evidence: {},
	subjects: [{ alias: "ana", type: "person", key: "ana" }],
	sourceType: "narrative",
	sourceId: "weekly_briefing",
	alertEventId: null,
	ruleId: null,
	dedupeKey: "k",
	status: "new",
	statusChangedAt: null,
	statusByUserId: null,
	feedback: null,
	feedbackByUserId: null,
	feedbackByEmail: null,
	feedbackAt: null,
	feedbackNote: "",
	runId: null,
	provider,
	model: provider ? "m" : null,
	createdAt: new Date("2026-10-26T08:00:00Z"),
	updatedAt: new Date("2026-10-26T08:00:00Z"),
});

beforeEach(() => {
	mockFindFirst.mockReset();
	mockFindFirst.mockImplementation(async (args: { where: { provider?: unknown } }) => (args.where.provider ? narrativeRow("anthropic") : null));
});

describe("gathering the report", () => {
	it("keeps aggregates only: no snippet, identifier, fingerprint, key or agent name reaches the report", async () => {
		const data = await gatherAiSpendRiskData(target, period, { showPeople: false, now });
		const { model } = buildAiSpendRiskModel(data, { showPeople: false });
		const everything = `${JSON.stringify(data)}\n${renderAiSpendRiskHtml(model)}`;
		for (const secret of [SECRET_SNIPPET, SECRET_IDENTIFIER, SECRET_KEY_NAME, SECRET_AGENT, SECRET_FINGERPRINT, "cipher", "Ana Lopez", "Bo Chen"]) {
			expect(everything).not.toContain(secret);
		}
		// Accounts were counted without decrypting anything.
		const deps = (listAccountIdentities as jest.Mock).mock.calls[0][2];
		expect(deps.decrypt("cipher")).toBe("");
		expect(data.accounts).toMatchObject({ total: 2, personal: 1, company: 1, riskPeople: 1, riskMachines: 1, byTool: [{ tool: "ChatGPT", personal: 1, otherOrg: 0 }] });
		expect(data.dataProtection).toEqual({ events: 4, blocked: 1, redacted: 2, warned: 1, warnedSent: 0, people: 2, byKind: [{ kind: "ssn", events: 4, blocked: 1 }] });
	});

	it("names the organization and environment, and reads every section it can", async () => {
		const data = await gatherAiSpendRiskData(target, period, { showPeople: false, now });
		expect(data.organisationName).toBe("Acme Ltd");
		expect(data.environmentName).toBe("Acme / production");
		expect(data.spend).toMatchObject({ total: 1000, previousTotal: 800, people: 1, topSpenders: [{ key: "ana", department: "Engineering", amount: 600, responses: 60 }] });
		expect(data.reconciliation!.connected).toBe(false);
		expect(data.seats).toEqual({ products: [{ product: "ChatGPT Team", assigned: 10, active30: 7, idle: 3, unknown: 0, monthlyCost: 300 }], idleSeats: 3, idleMonthlyCost: 60, unassignedSeatCost: 50 });
		expect(data.tools!.unapproved).toEqual([{ name: "DeepSeek Chat", type: "tool", vendor: "DeepSeek", status: "rejected", people: 2 }]);
		expect(data.tools!.shadow).toEqual([{ name: "Perplexity", vendor: "Perplexity", people: 2, value: 12.35 }]);
		expect(data.budgets).toEqual([{ name: "Engineering AI", scopeType: "team", period: "monthly", amount: 1000, spent: 800, forecast: 1200, status: "at_risk" }]);
		expect(data.coverage).toEqual({ machines: { enrolled: 2, reporting: 1 }, browsers: { enrolled: 1, reporting: 1 }, proxies: { enrolled: 0, reporting: 0 }, silent: 1, stale: 1, guardOn: true });
	});

	it("leaves a section that could not be read empty, and the rest stands", async () => {
		const data = await gatherAiSpendRiskData(target, period, { showPeople: false, now });
		expect(data.injection).toBeNull();
		const { model } = buildAiSpendRiskModel(data, { showPeople: false });
		expect(model.sections.find((s) => s.id === "prompt-injection")!.summary).toMatch(/could not be read/);
	});

	it("uses the analyst's briefing only when the analyst wrote it, pseudonymized unless the reader may see people", async () => {
		const hidden = await gatherAiSpendRiskData(target, period, { showPeople: false, now });
		expect(mockFindFirst.mock.calls[0][0].where).toMatchObject({ databaseConfigId: "cfg_a", kind: "narrative", provider: { not: null } });
		expect(hidden.narrative!.text).not.toMatch(/\bana\b/);
		expect(hidden.narrative!.text).toContain("person-1");
		expect(hidden.narrative!.text).not.toContain("https://");
		expect(hidden.narrative!.text).not.toContain("**");

		const named = await gatherAiSpendRiskData(target, period, { showPeople: true, now });
		expect(named.narrative!.text).toContain("ana drove most spend through Claude Code");

		mockFindFirst.mockResolvedValue(null);
		expect((await gatherAiSpendRiskData(target, period, { showPeople: false, now })).narrative).toBeNull();
	});

	it("turns the analyst's markdown into plain prose", () => {
		expect(plainProse("# Title\n- one\n- **two**\n```\ncode\n```\n[link](http://x)")).toBe("Title\n• one\n• two\n \nlink");
	});
});
