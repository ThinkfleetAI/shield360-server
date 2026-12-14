import { routeContext } from "@/lib/next/route-params";
/**
 * @jest-environment node
 *
 * The AI analyst's API: who may read findings, triage them, ask for an
 * investigation and change the settings; that findings are the caller's own
 * environment's and investigations their own project's, whatever the request
 * says; that malformed JSON, invalid ids and unknown settings are refused;
 * that names behind aliases are shown only to a role that may see people;
 * that the organisation-wide settings are out of reach of a widened project
 * role; and that the job answers only the cron.
 */
const { createAnalystDb } = require("../../../fixtures/analyst-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
const licenceRefusal = jest.fn(async (): Promise<Response | null> => null);
jest.mock("@/lib/licensing/enforcement", () => ({
	refuseChangeForAccess: jest.fn(async () => null),
	refuseWhenLicenseReadOnly: (...args: unknown[]) => licenceRefusal(...(args as [])),
	withLicensedChange:
		(handler: (request: Request, context: unknown) => Promise<Response>) =>
		async (request: Request, context: unknown) =>
			(await licenceRefusal()) ?? handler(request, context),
}));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/platform/chat/config", () => ({ getChatConfig: jest.fn(async () => ({ data: { provider: "anthropic", model: "claude-sonnet-4-5" } })), getChatConfigWithApiKey: jest.fn() }));
jest.mock("@/lib/platform/chat/litellm", () => ({ platformChatConfig: jest.fn(() => null) }));
jest.mock("@/lib/billing/fair-use", () => ({ ...jest.requireActual("@/lib/billing/fair-use"), fairUseView: jest.fn(async () => null) }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(async () => ({ data: [] })), dataCollector: jest.fn() }));
jest.mock("@/lib/platform/analyst/investigation/worker", () => ({ processInvestigations: jest.fn(async () => ({ claimed: 1, done: 1, skipped: 0, deferred: 0, failed: 0, expired: 0 })) }));
jest.mock("@/lib/platform/analyst/case-investigation/worker", () => ({ processCaseInvestigations: jest.fn(async () => ({ claimed: 0, done: 0, skipped: 0, deferred: 0, failed: 0, expired: 0 })) }));
// SHIELD: AI attack story — queued stories run beside the investigations.
jest.mock("@/lib/platform/analyst/case-investigation/attack-story/worker", () => ({ processAttackStories: jest.fn(async () => ({ claimed: 0, done: 0, skipped: 0, deferred: 0, failed: 0, expired: 0 })) }));
// SHIELD: Investigate an issue — its turns run beside the investigations.
jest.mock("@/lib/platform/analyst/issue/runner", () => ({ processIssueTurns: jest.fn(async () => ({ expired: 0, ran: 0, done: 0 })) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Findings from "@/app/api/analyst/findings/route";
import * as Finding from "@/app/api/analyst/findings/[id]/route";
import * as Investigations from "@/app/api/analyst/investigations/route";
import * as Settings from "@/app/api/analyst/settings/route";
import * as Cron from "@/app/api/analyst/cron/route";
import { combineGrants, currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { writeAuditEvent } from "@/lib/audit/record";
import { processInvestigations } from "@/lib/platform/analyst/investigation/worker";
import { getChatConfig } from "@/lib/platform/chat/config";
import { platformChatConfig } from "@/lib/platform/chat/litellm";
import { fairUseView } from "@/lib/billing/fair-use";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";

class FullResponse {
	status: number;
	headers: Headers;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		this.body = body;
		this.status = init?.status ?? 200;
		this.headers = new Headers(init?.headers);
	}
	static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		return new FullResponse(body, init);
	}
	async json() {
		return typeof this.body === "string" ? JSON.parse(this.body) : this.body;
	}
}
(globalThis as any).Response = FullResponse;

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const NOW = new Date();

function as(permissions: string[] | null, organisationPermissions?: string[]) {
	mocked(currentPrincipal).mockResolvedValue(
		permissions
			? {
					kind: "user",
					userId: "user_a",
					organisationId: "org_a",
					roleKey: "custom",
					permissions: new Set(permissions),
					...(organisationPermissions ? { organisationPermissions: new Set(organisationPermissions) } : {}),
				}
			: null
	);
}

const url = (path: string) => `http://localhost${path}`;
const get = (path: string) => new Request(url(path), { method: "GET" });
const send = (method: string, path: string, body: string) => new Request(url(path), { method, headers: { "Content-Type": "application/json" }, body });
const ctx = (id: string) => ({ params: { id } });
const audits = () => mocked(writeAuditEvent).mock.calls.map(([event]) => event);

function finding(id: string, configId: string, patch: Record<string, unknown> = {}) {
	const row = {
		id,
		organisationId: configId === "cfg_a" ? "org_a" : "org_b",
		databaseConfigId: configId,
		kind: "investigation",
		title: "Investigation: person-1 pasted card numbers",
		summary: "## What happened\nperson-1 hit the guard on machine-1.",
		severity: "warning",
		confidence: "high",
		evidence: { links: [{ label: "The alert", href: "/alerts" }, { label: "bad", href: "https://evil.test" }], counts: [{ label: "Occurrences", value: 3 }], timeRange: null, subjects: ["person-1", "machine-1"] },
		subjects: [
			{ alias: "person-1", type: "person", key: "ana.lima@acme.test" },
			{ alias: "machine-1", type: "machine", key: "ana-macbook" },
		],
		sourceType: "alert",
		sourceId: "alert_1",
		alertEventId: "alert_1",
		ruleId: null,
		dedupeKey: `investigation:${id}`,
		status: "new",
		statusChangedAt: null,
		statusByUserId: null,
		feedback: null,
		feedbackByUserId: null,
		feedbackByEmail: null,
		feedbackAt: null,
		feedbackNote: "",
		model: "claude-sonnet-4-5",
		createdAt: NOW,
		updatedAt: NOW,
		...patch,
	};
	mockHolder.db.analystFinding.rows.push(row);
	return row;
}

beforeEach(() => {
	jest.clearAllMocks();
	mockHolder.db = createAnalystDb();
	mockHolder.db.databaseConfig.rows.push(
		{ id: "cfg_a", projectId: "proj_a", environment: "production", createdAt: NOW, project: { organisationId: "org_a", isDefault: true } },
		{ id: "cfg_a2", projectId: "proj_a", environment: "staging", createdAt: NOW, project: { organisationId: "org_a", isDefault: true } },
		{ id: "cfg_b", projectId: "proj_b", environment: "production", createdAt: NOW, project: { organisationId: "org_b", isDefault: true } }
	);
	mockHolder.db.user.rows.push({ id: "user_a", email: "admin@acme.test" });
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	finding("find_a_0001", "cfg_a");
	finding("find_a2_001", "cfg_a2");
	finding("find_b_0001", "cfg_b");
});

describe("findings", () => {
	it("lists only the caller's own environment's findings, whatever the request says", async () => {
		as(role("viewer"));
		const response = await Findings.GET(get("/api/analyst/findings?status=all&databaseConfigId=cfg_b"));
		expect(response.status).toBe(200);
		const { data } = await response.json();
		expect(data.items.map((f: any) => f.id)).toEqual(["find_a_0001"]);
		expect(data.canManage).toBe(false);
		// Only links into Shield360 survive.
		expect(data.items[0].evidence.links).toEqual([{ label: "The alert", href: "/alerts" }]);
	});

	it("shows names behind aliases only to a role that may see people", async () => {
		as(["analyst.read"]);
		let { data } = await (await Finding.GET(get("/api/analyst/findings/find_a_0001"), routeContext(ctx("find_a_0001")))).json();
		expect(JSON.stringify(data)).not.toMatch(/ana\.lima|ana-macbook|acme/i);
		expect(data.finding.summary).toContain("person-1");

		as(["analyst.read", "collector.read"]);
		({ data } = await (await Finding.GET(get("/api/analyst/findings/find_a_0001"), routeContext(ctx("find_a_0001")))).json());
		expect(data.finding.summary).toContain("ana.lima@acme.test hit the guard on ana-macbook");
		expect(data.finding.revealed).toBe(true);
	});

	it("masks names stored without pseudonymization from a role that may not see people", async () => {
		finding("find_plain1", "cfg_a", {
			title: "Investigation: ana.lima@acme.test",
			summary: "ana.lima@acme.test hit the guard. Ask Ana Lima.",
			subjects: [{ alias: "ana.lima@acme.test", type: "person", key: "ana.lima@acme.test" }],
			evidence: { links: [], counts: [], timeRange: null, subjects: ["ana.lima@acme.test"] },
		});
		as(["analyst.read"]);
		const { data } = await (await Finding.GET(get("/api/analyst/findings/find_plain1"), routeContext(ctx("find_plain1")))).json();
		expect(JSON.stringify(data)).not.toMatch(/ana\.lima|ana lima|acme/i);
		expect(data.finding.title).toBe("Investigation: person-1");
		expect(data.finding.summary).toBe("person-1 hit the guard. Ask person-1.");
	});

	it("does not find another environment's or organization's finding", async () => {
		as(role("admin"));
		expect((await Finding.GET(get("/api/analyst/findings/find_b_0001"), routeContext(ctx("find_b_0001")))).status).toBe(404);
		expect((await Finding.GET(get("/api/analyst/findings/find_a2_001"), routeContext(ctx("find_a2_001")))).status).toBe(404);
		const patched = await Finding.PATCH(send("PATCH", "/api/analyst/findings/find_b_0001", JSON.stringify({ status: "dismissed" })), routeContext(ctx("find_b_0001")));
		expect(patched.status).toBe(404);
		expect(mockHolder.db.analystFinding.rows.find((r: any) => r.id === "find_b_0001").status).toBe("new");
	});

	it("refuses a caller whose role does not include the findings, or nobody", async () => {
		as(["alerts.read", "metrics.read"]);
		expect((await Findings.GET(get("/api/analyst/findings"))).status).toBe(403);
		as(null);
		expect((await Findings.GET(get("/api/analyst/findings"))).status).toBe(401);
	});

	it("lets a role that may triage change status and feedback, audited without the note", async () => {
		as(role("analyst"));
		const response = await Finding.PATCH(
			send("PATCH", "/api/analyst/findings/find_a_0001", JSON.stringify({ status: "acknowledged", feedback: "useful", feedbackNote: "Ana confirmed" })),
			routeContext(ctx("find_a_0001"))
		);
		expect(response.status).toBe(200);
		const row = mockHolder.db.analystFinding.rows.find((r: any) => r.id === "find_a_0001");
		expect(row).toMatchObject({ status: "acknowledged", statusByUserId: "user_a", feedback: "useful", feedbackByUserId: "user_a", feedbackByEmail: "admin@acme.test" });
		const [event] = audits();
		expect(event).toMatchObject({ action: "analyst.finding.update", targetId: "find_a_0001" });
		expect(JSON.stringify(event)).not.toContain("Ana confirmed");
	});

	it("refuses triage to a read-only role, even alongside feedback, and changes nothing", async () => {
		as(role("viewer"));
		const response = await Finding.PATCH(send("PATCH", "/api/analyst/findings/find_a_0001", JSON.stringify({ status: "dismissed" })), routeContext(ctx("find_a_0001")));
		expect(response.status).toBe(403);
		const mixed = await Finding.PATCH(send("PATCH", "/x", JSON.stringify({ status: "resolved", feedback: "noise" })), routeContext(ctx("find_a_0001")));
		expect(mixed.status).toBe(403);
		expect(mockHolder.db.analystFinding.rows.find((r: any) => r.id === "find_a_0001")).toMatchObject({ status: "new", feedback: null });
	});

	it("lets anyone who may read findings mark one useful or noise, with a note", async () => {
		as(role("viewer"));
		const response = await Finding.PATCH(send("PATCH", "/x", JSON.stringify({ feedback: "noise", feedbackNote: "Expected: a planned export" })), routeContext(ctx("find_a_0001")));
		expect(response.status).toBe(200);
		expect(mockHolder.db.analystFinding.rows.find((r: any) => r.id === "find_a_0001")).toMatchObject({
			status: "new",
			feedback: "noise",
			feedbackByUserId: "user_a",
			feedbackNote: "Expected: a planned export",
		});
		// Clearing it works the same way; a role without the findings may not.
		expect((await Finding.PATCH(send("PATCH", "/x", JSON.stringify({ feedback: null })), routeContext(ctx("find_a_0001")))).status).toBe(200);
		as(["alerts.read"]);
		expect((await Finding.PATCH(send("PATCH", "/x", JSON.stringify({ feedback: "useful" })), routeContext(ctx("find_a_0001")))).status).toBe(403);
	});

	it("weights a story's pattern in the caller's environment when a reader gives feedback on it", async () => {
		finding("find_a_story", "cfg_a", { kind: "story", sourceType: "check", sourceId: "story_pass", evidence: { story: { subjectType: "person", pattern: "careless_data", timeline: [] } } });
		as(role("viewer"));
		expect((await Finding.PATCH(send("PATCH", "/x", JSON.stringify({ feedback: "noise" })), routeContext(ctx("find_a_story")))).status).toBe(200);
		expect(mockHolder.db.analystPatternWeight.rows).toEqual([expect.objectContaining({ databaseConfigId: "cfg_a", pattern: "careless_data", noise: 1, weight: 0.7 })]);
		// Feedback on anything else weights nothing.
		expect((await Finding.PATCH(send("PATCH", "/x", JSON.stringify({ feedback: "noise" })), routeContext(ctx("find_a_0001")))).status).toBe(200);
		expect(mockHolder.db.analystPatternWeight.rows).toHaveLength(1);
	});

	it("refuses feedback, like any change, under a read-only license", async () => {
		as(role("viewer"));
		licenceRefusal.mockResolvedValueOnce(Response.json({ err: "read-only" }, { status: 403 }));
		expect((await Finding.PATCH(send("PATCH", "/x", JSON.stringify({ feedback: "useful" })), routeContext(ctx("find_a_0001")))).status).toBe(403);
		expect(mockHolder.db.analystFinding.rows.find((r: any) => r.id === "find_a_0001").feedback).toBeNull();
	});

	it("refuses malformed JSON, invalid ids, unknown fields and bad values", async () => {
		as(role("admin"));
		expect((await Finding.PATCH(send("PATCH", "/api/analyst/findings/find_a_0001", "{nope"), routeContext(ctx("find_a_0001")))).status).toBe(400);
		expect((await Finding.PATCH(send("PATCH", "/api/analyst/findings/x", JSON.stringify({ status: "new" })), routeContext(ctx("../etc/passwd")))).status).toBe(400);
		expect((await Finding.GET(get("/api/analyst/findings/x"), routeContext(ctx("a b")))).status).toBe(400);
		expect((await Finding.PATCH(send("PATCH", "/x", JSON.stringify({ status: "deleted" })), routeContext(ctx("find_a_0001")))).status).toBe(400);
		expect((await Finding.PATCH(send("PATCH", "/x", JSON.stringify({ feedback: "great" })), routeContext(ctx("find_a_0001")))).status).toBe(400);
		expect((await Finding.PATCH(send("PATCH", "/x", JSON.stringify({ databaseConfigId: "cfg_b" })), routeContext(ctx("find_a_0001")))).status).toBe(400);
		expect((await Finding.PATCH(send("PATCH", "/x", JSON.stringify({ feedbackNote: "x".repeat(501) })), routeContext(ctx("find_a_0001")))).status).toBe(400);
		expect((await Findings.GET(get("/api/analyst/findings?status=everything"))).status).toBe(400);
		expect((await Findings.GET(get("/api/analyst/findings?kind=x"))).status).toBe(400);
	});
});

describe("investigations", () => {
	beforeEach(() => {
		mockHolder.db.alertEvent.rows.push(
			{ id: "alert_1", organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", dedupeKey: "k1", severity: "info" },
			{ id: "alert_2", organisationId: "org_a", projectId: "proj_other", databaseConfigId: null, dedupeKey: "k2", severity: "info" },
			{ id: "alert_3", organisationId: "org_b", projectId: "proj_b", databaseConfigId: "cfg_b", dedupeKey: "k3", severity: "critical" }
		);
		mockHolder.db.analystInvestigation.rows.push(
			{ id: "i1", organisationId: "org_a", alertEventId: "alert_1", status: "done", reason: null, trigger: "auto", findingId: "find_a_0001", queuedAt: NOW, finishedAt: NOW },
			{ id: "i3", organisationId: "org_b", alertEventId: "alert_3", status: "done", reason: null, trigger: "auto", findingId: "find_b_0001", queuedAt: NOW, finishedAt: NOW }
		);
	});

	it("answers for the caller's own project's alerts only", async () => {
		as(role("member"));
		const response = await Investigations.GET(get("/api/analyst/investigations?alertIds=alert_1,alert_2,alert_3"));
		const { data } = await response.json();
		expect(data.items.map((i: any) => i.alertId)).toEqual(["alert_1"]);
		expect(data.items[0]).toMatchObject({ status: "done", finding: expect.objectContaining({ id: "find_a_0001" }) });
	});

	it("refuses malformed alert ids", async () => {
		as(role("member"));
		expect((await Investigations.GET(get("/api/analyst/investigations?alertIds=a,b;drop"))).status).toBe(400);
		const many = Array.from({ length: 101 }, (_, i) => `a${i}`).join(",");
		expect((await Investigations.GET(get(`/api/analyst/investigations?alertIds=${many}`))).status).toBe(400);
	});

	it("lets a role that may triage investigate an alert now, and no one else", async () => {
		mockHolder.db.analystInvestigation.rows.length = 0;
		as(role("member"));
		expect((await Investigations.POST(send("POST", "/api/analyst/investigations", JSON.stringify({ alertId: "alert_1" })))).status).toBe(403);
		as(role("analyst"));
		const response = await Investigations.POST(send("POST", "/api/analyst/investigations", JSON.stringify({ alertId: "alert_1" })));
		expect(response.status).toBe(202);
		expect(mockHolder.db.analystInvestigation.rows[0]).toMatchObject({ alertEventId: "alert_1", status: "pending", trigger: "manual" });
		expect(audits()[0]).toMatchObject({ action: "analyst.investigation.request", targetId: "alert_1" });
	});

	it("refuses another organization's alert, malformed JSON and a bad id", async () => {
		as(role("admin"));
		expect((await Investigations.POST(send("POST", "/x", JSON.stringify({ alertId: "alert_3" })))).status).toBe(404);
		expect((await Investigations.POST(send("POST", "/x", "not json"))).status).toBe(400);
		expect((await Investigations.POST(send("POST", "/x", JSON.stringify({ alertId: { $ne: null } })))).status).toBe(400);
		expect(mockHolder.db.analystInvestigation.rows.find((r: any) => r.alertEventId === "alert_3").trigger).toBe("auto");
	});

	it("says why when the analyst cannot run: off, or out of budget", async () => {
		mockHolder.db.analystInvestigation.rows.length = 0;
		as(role("admin"));
		mockHolder.db.analystSettings.rows.push({ organisationId: "org_a", enabled: false, severityFloor: "warning", dailyTokenBudget: 0, dailyCostBudgetUsd: 10, hourlyRunCap: 20, pseudonymise: true });
		expect((await Investigations.POST(send("POST", "/x", JSON.stringify({ alertId: "alert_1" })))).status).toBe(409);
		mockHolder.db.analystSettings.rows[0].enabled = true;
		expect((await Investigations.POST(send("POST", "/x", JSON.stringify({ alertId: "alert_1" })))).status).toBe(429);
		expect(mockHolder.db.analystInvestigation.rows).toHaveLength(0);
	});
});

describe("settings", () => {
	it("are read by a role with the findings and changed only by one with the analyst settings", async () => {
		as(role("viewer"));
		const read = await Settings.GET(get("/api/analyst/settings"));
		expect(read.status).toBe(200);
		const { data } = await read.json();
		expect(data).toMatchObject({ enabled: true, severityFloor: "warning", pseudonymise: true, canEdit: false, model: { configured: true, model: "claude-sonnet-4-5" } });
		expect((await Settings.PUT(send("PUT", "/api/analyst/settings", JSON.stringify({ enabled: false })))).status).toBe(403);

		as(role("admin"));
		const saved = await Settings.PUT(send("PUT", "/api/analyst/settings", JSON.stringify({ enabled: false, hourlyRunCap: 5, pseudonymise: false })));
		expect(saved.status).toBe(200);
		expect(mockHolder.db.analystSettings.rows[0]).toMatchObject({ organisationId: "org_a", enabled: false, hourlyRunCap: 5, pseudonymise: false, updatedByUserId: "user_a" });
		expect(audits()[0]).toMatchObject({ action: "analyst.settings.update", targetId: "org_a", metadata: expect.objectContaining({ changed: expect.arrayContaining(["enabled", "hourlyRunCap", "pseudonymise"]) }) });
	});

	it("are the caller's own organization's, whatever the body says", async () => {
		as(role("admin"));
		const response = await Settings.PUT(send("PUT", "/x", JSON.stringify({ organisationId: "org_b", enabled: false })));
		expect(response.status).toBe(400);
		expect(mockHolder.db.analystSettings.rows).toHaveLength(0);
	});

	it("are out of reach of a project role that grants more than the organization role", async () => {
		const organisation = role("viewer");
		const widened = combineGrants({ roleKey: "viewer", permissions: organisation }, { permissions: role("admin") });
		expect(widened).not.toContain("analyst.settings");
		// Even a project role that names it outright cannot widen it.
		as([...widened, "analyst.settings"], organisation);
		expect((await Settings.PUT(send("PUT", "/x", JSON.stringify({ enabled: false })))).status).toBe(403);
		// Reading needs the organisation role's own grant too.
		as([...widened, "analyst.read"], ["metrics.read"]);
		expect((await Settings.GET(get("/x"))).status).toBe(403);
		expect(mockHolder.db.analystSettings.rows).toHaveLength(0);
	});

	it("refuses malformed JSON, unknown fields and out-of-range values", async () => {
		as(role("admin"));
		expect((await Settings.PUT(send("PUT", "/x", "{"))).status).toBe(400);
		expect((await Settings.PUT(send("PUT", "/x", JSON.stringify({ model: "gpt-4" })))).status).toBe(400);
		expect((await Settings.PUT(send("PUT", "/x", JSON.stringify({ severityFloor: "urgent" })))).status).toBe(400);
		expect((await Settings.PUT(send("PUT", "/x", JSON.stringify({ hourlyRunCap: -1 })))).status).toBe(400);
		expect((await Settings.PUT(send("PUT", "/x", JSON.stringify({ dailyTokenBudget: 1.5 })))).status).toBe(400);
		expect((await Settings.PUT(send("PUT", "/x", JSON.stringify({ dailyCostBudgetUsd: 1e9 })))).status).toBe(400);
		expect((await Settings.PUT(send("PUT", "/x", JSON.stringify({})))).status).toBe(400);
		expect((await Settings.PUT(send("PUT", "/x", JSON.stringify({ storyWindowHours: 0 })))).status).toBe(400);
		expect((await Settings.PUT(send("PUT", "/x", JSON.stringify({ storyWindowHours: 200 })))).status).toBe(400);
		expect((await Settings.PUT(send("PUT", "/x", JSON.stringify({ storyTopN: 2.5 })))).status).toBe(400);
		expect((await Settings.PUT(send("PUT", "/x", JSON.stringify({ storyScoreFloor: "high" })))).status).toBe(400);
		expect(mockHolder.db.analystSettings.rows).toHaveLength(0);
	});

	it("have no caps by default, and say the organization's own provider key limits it", async () => {
		as(role("admin"));
		const { data } = await (await Settings.GET(get("/api/analyst/settings"))).json();
		expect(data).toMatchObject({ enabled: true, severityFloor: "warning", dailyTokenBudget: null, dailyCostBudgetUsd: null, hourlyRunCap: null, limitSource: { kind: "provider_key" } });
	});

	it("set a cap within its range, and remove it with null", async () => {
		as(role("admin"));
		const set = await Settings.PUT(send("PUT", "/x", JSON.stringify({ dailyTokenBudget: 0, dailyCostBudgetUsd: 2.555, hourlyRunCap: 500 })));
		expect(set.status).toBe(200);
		expect(mockHolder.db.analystSettings.rows[0]).toMatchObject({ dailyTokenBudget: 0, dailyCostBudgetUsd: 2.56, hourlyRunCap: 500 });
		const cleared = await Settings.PUT(send("PUT", "/x", JSON.stringify({ dailyTokenBudget: null, dailyCostBudgetUsd: null, hourlyRunCap: null })));
		expect(cleared.status).toBe(200);
		expect(mockHolder.db.analystSettings.rows[0]).toMatchObject({ dailyTokenBudget: null, dailyCostBudgetUsd: null, hourlyRunCap: null });
		expect((await cleared.json()).data).toMatchObject({ dailyTokenBudget: null, dailyCostBudgetUsd: null, hourlyRunCap: null });
		expect((await Settings.PUT(send("PUT", "/x", JSON.stringify({ hourlyRunCap: 501 })))).status).toBe(400);
		expect((await Settings.PUT(send("PUT", "/x", JSON.stringify({ dailyTokenBudget: "none" })))).status).toBe(400);
	});

	it("on Shield360's own model, say the plan limits it, with this month's use and what is left", async () => {
		as(role("admin"));
		(getChatConfig as jest.Mock).mockResolvedValueOnce({ data: null });
		(platformChatConfig as jest.Mock).mockReturnValueOnce({ provider: "anthropic", model: "claude-haiku-4-5" });
		(fairUseView as jest.Mock).mockResolvedValueOnce({ period: "2026-11", resetsAt: "2026-12-01T00:00:00.000Z", platformAiTokens: { used: 250_000, allowed: 1_000_000 } });
		const { data } = await (await Settings.GET(get("/api/analyst/settings"))).json();
		expect(data.model).toMatchObject({ configured: true, managed: true });
		expect(data.limitSource).toEqual({ kind: "plan", meter: { used: 250_000, allowed: 1_000_000, remaining: 750_000, resetsAt: "2026-12-01T00:00:00.000Z" } });

		// The meter cannot be read: still the plan, without numbers.
		(getChatConfig as jest.Mock).mockResolvedValueOnce({ data: null });
		(platformChatConfig as jest.Mock).mockReturnValueOnce({ provider: "anthropic", model: "claude-haiku-4-5" });
		(fairUseView as jest.Mock).mockRejectedValueOnce(new Error("down"));
		const again = await (await Settings.GET(get("/api/analyst/settings"))).json();
		expect(again.data.limitSource).toEqual({ kind: "plan", meter: null });
	});

	it("save the story pass's settings", async () => {
		as(role("admin"));
		const saved = await Settings.PUT(send("PUT", "/x", JSON.stringify({ storyWindowHours: 48, storyTopN: 3, storyScoreFloor: 10.25 })));
		expect(saved.status).toBe(200);
		expect(mockHolder.db.analystSettings.rows[0]).toMatchObject({ storyWindowHours: 48, storyTopN: 3, storyScoreFloor: 10.3 });
		const { data } = await saved.json();
		expect(data).toMatchObject({ storyWindowHours: 48, storyTopN: 3, storyScoreFloor: 10.3 });
	});
});

describe("the job", () => {
	it("answers only the cron", async () => {
		const prior = process.env.CRON_JOB_SECRET;
		process.env.CRON_JOB_SECRET = "s3cret-value";
		try {
			const refused = await Cron.POST(new Request(url("/api/analyst/cron"), { method: "POST", headers: { "X-CRON-JOB": "true" } }));
			expect(refused.status).toBe(401);
			expect(processInvestigations).not.toHaveBeenCalled();
			const ran = await Cron.POST(new Request(url("/api/analyst/cron"), { method: "POST", headers: { "X-CRON-JOB": "s3cret-value" } }));
			expect(ran.status).toBe(200);
			expect(processInvestigations).toHaveBeenCalledTimes(1);
		} finally {
			process.env.CRON_JOB_SECRET = prior;
		}
	});
});
