/**
 * @jest-environment node
 *
 * The routes behind policy tuning, unknown-AI classification and the weekly
 * briefing: who may read a suggestion and who is shown the change filled in
 * (only a role that may save it, and reading it never saves anything; the
 * policy route itself still refuses anyone without its permission); who may
 * approve or reject a classification, and what each does; who may write the
 * briefing now and how often; the caller's own environment whatever the
 * request says; and malformed JSON, ids and fields refused with 400.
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
jest.mock("@/lib/licensing/enforcement", () => ({
	refuseChangeForAccess: jest.fn(async () => null),
	refuseWhenLicenseReadOnly: jest.fn(async () => null),
	withLicensedChange: (handler: unknown) => handler,
}));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/platform/chat/config", () => ({ getChatConfig: jest.fn(async () => ({ data: null })), getChatConfigWithApiKey: jest.fn(async () => ({ data: null })) }));
jest.mock("@/lib/platform/chat/litellm", () => ({ platformChatConfig: jest.fn(() => null) }));
jest.mock("@/lib/platform/chat/stream", () => ({ getModelInstance: jest.fn() }));
jest.mock("@/lib/platform/chat/metering", () => ({ meterChatUsage: jest.fn(async () => true) }));
jest.mock("ai", () => ({ generateText: jest.fn(), stepCountIs: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(async () => ({ data: [] })),
	dataCollector: jest.fn(async () => ({ data: [] })),
	connectorDataCollector: jest.fn(async () => ({ data: [] })),
}));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/platform/analyst/narrative/facts", () => ({
	DECISION_DAYS: 14,
	assembleFacts: jest.fn(async (_t: unknown, _w: unknown, label: string) => ({
		facts: {
			week: { start: "2026-09-21T08:00:00.000Z", end: "2026-09-28T08:00:00.000Z", label },
			currency: "USD",
			spend: { thisWeek: 1200, lastWeek: 1000, changePct: 20 },
			risks: null,
			controls: null,
			findings: null,
			violations: null,
			inventory: null,
			decisions: null,
		},
		unavailable: ["risks"],
	})),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn(async () => [null, { userId: "user_a", databaseConfigId: "cfg_a" }]) }));

import * as Suggestion from "@/app/api/analyst/findings/[id]/suggestion/route";
import * as Classification from "@/app/api/analyst/findings/[id]/classification/route";
import * as Narrative from "@/app/api/analyst/narrative/route";
import * as EnvironmentPolicy from "@/app/api/compliance/enforcement-policy/environment/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { writeAuditEvent } from "@/lib/audit/record";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { catalogOverrides } from "@/lib/platform/analyst/classify/overrides";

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
const url = (path: string) => `http://localhost${path}`;
const get = (path: string) => new Request(url(path), { method: "GET" });
const post = (path: string, body: string) => new Request(url(path), { method: "POST", headers: { "Content-Type": "application/json" }, body });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

function as(permissions: string[] | null) {
	mocked(currentPrincipal).mockResolvedValue(
		permissions ? { kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null
	);
}

function finding(row: Record<string, unknown>) {
	mockHolder.db.analystFinding.rows.push({
		organisationId: "org_a",
		databaseConfigId: "cfg_a",
		severity: "warning",
		confidence: "high",
		title: "t",
		summary: "s",
		subjects: [],
		sourceType: "check",
		sourceId: "x",
		alertEventId: null,
		status: "new",
		feedback: null,
		feedbackByEmail: null,
		feedbackAt: null,
		feedbackNote: "",
		statusChangedAt: null,
		model: null,
		createdAt: new Date(),
		updatedAt: new Date(),
		dedupeKey: `k_${row.id}`,
		...row,
	});
}

const maskOption = { id: "mask", change: { target: "enforcement", set: { "sensitive.browser.email": "mask" } } };
const classification = (name: string, subjectKind = "domain") => ({
	subjectKind,
	name,
	likelyAi: true,
	vendor: "acme",
	category: "chat",
	confidence: "medium",
	hints: ["ai_tld"],
	source: "rules",
	decision: null,
	activity: 40,
	people: 3,
	machines: 3,
	firstSeen: "2026-09-29",
});

beforeEach(() => {
	jest.clearAllMocks();
	mockHolder.db = createAnalystDb();
	mockHolder.db.databaseConfig.rows.push(
		{ id: "cfg_a", projectId: "proj_a", environment: "production", name: "db_a", createdAt: new Date(), project: { id: "proj_a", name: "A", organisationId: "org_a", isDefault: true } },
		{ id: "cfg_b", projectId: "proj_b", environment: "production", name: "db_b", createdAt: new Date(), project: { id: "proj_b", name: "B", organisationId: "org_b", isDefault: true } }
	);
	mockHolder.db.organisation.rows.push({ id: "org_a", timezone: "Europe/London" });
	mockHolder.db.user.rows.push({ id: "user_a", email: "admin@acme.test" });
	mockHolder.db.enforcementPolicyOverride.rows.push({ databaseConfigId: "cfg_a", overrides: JSON.stringify({ "sensitive.proxy.email": "warn" }), updatedAt: new Date() });
	mockHolder.db.enforcementPolicy.rows.push({ organisationId: "org_a", settings: JSON.stringify({ "sensitive.all.default": "off" }), updatedAt: new Date(), updatedByUserId: null });
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	finding({ id: "pol_a", kind: "policy", evidence: { suggestion: { options: [maskOption] } } });
	finding({ id: "pol_b", kind: "policy", databaseConfigId: "cfg_b", organisationId: "org_b", evidence: { suggestion: { options: [maskOption] } } });
	finding({ id: "cls_a", kind: "classification", severity: "info", evidence: { classification: classification("chatty.ai") } });
	finding({ id: "cls_shared", kind: "classification", severity: "info", evidence: { classification: classification("assets.cloudfront.net") } });
	finding({ id: "cls_b", kind: "classification", databaseConfigId: "cfg_b", organisationId: "org_b", evidence: { classification: classification("other.ai") } });
});

describe("a policy suggestion", () => {
	it("fills the change in only for a role that may save it, and never saves it", async () => {
		as(role("admin"));
		const response = await Suggestion.GET(get("/api/analyst/findings/pol_a/suggestion?option=mask"), ctx("pol_a"));
		expect(response.status).toBe(200);
		const { data } = await response.json();
		expect(data).toMatchObject({
			canApply: true,
			href: "/compliance/policies?tab=sensitive-data&suggestion=pol_a&option=mask",
			proposed: { overrides: { "sensitive.proxy.email": "warn", "sensitive.browser.email": "mask" } },
		});
		// Reading a suggestion writes nothing.
		expect(mockHolder.db.enforcementPolicyOverride.upsert).not.toHaveBeenCalled();
		expect(mockHolder.db.enforcementPolicyOverride.update).not.toHaveBeenCalled();
		expect(mockHolder.db.enforcementPolicy.update).not.toHaveBeenCalled();
		expect(JSON.parse(mockHolder.db.enforcementPolicyOverride.rows[0].overrides)).toEqual({ "sensitive.proxy.email": "warn" });
	});

	it("tells a reader who may not save it that, without the change", async () => {
		as(role("analyst"));
		const { data } = await (await Suggestion.GET(get("/api/analyst/findings/pol_a/suggestion?option=mask"), ctx("pol_a"))).json();
		expect(data.canApply).toBe(false);
		expect(data.proposed).toBeUndefined();
	});

	it("and the policy route itself refuses to save for anyone without the policy permission", async () => {
		as(role("analyst"));
		const put = new Request(url("/api/compliance/enforcement-policy/environment"), {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ overrides: { "sensitive.browser.email": "mask" } }),
		});
		expect((await EnvironmentPolicy.PUT(put)).status).toBe(403);
		expect(JSON.parse(mockHolder.db.enforcementPolicyOverride.rows[0].overrides)).toEqual({ "sensitive.proxy.email": "warn" });
	});

	it("refuses another environment's finding, an unknown option, a bad id, and a role without the findings", async () => {
		as(role("admin"));
		expect((await Suggestion.GET(get("/api/analyst/findings/pol_b/suggestion?option=mask"), ctx("pol_b"))).status).toBe(404);
		expect((await Suggestion.GET(get("/api/analyst/findings/cls_a/suggestion?option=mask"), ctx("cls_a"))).status).toBe(404);
		expect((await Suggestion.GET(get("/api/analyst/findings/pol_a/suggestion?option=block"), ctx("pol_a"))).status).toBe(400);
		expect((await Suggestion.GET(get("/api/analyst/findings/pol_a/suggestion?option=DROP%20TABLE"), ctx("pol_a"))).status).toBe(400);
		expect((await Suggestion.GET(get("/api/analyst/findings/x/suggestion?option=mask"), ctx("../etc"))).status).toBe(400);
		as(["alerts.read"]);
		expect((await Suggestion.GET(get("/api/analyst/findings/pol_a/suggestion?option=mask"), ctx("pol_a"))).status).toBe(403);
	});
});

describe("deciding a classification", () => {
	const decide = (id: string, body: unknown) => Classification.POST(post(`/api/analyst/findings/${id}/classification`, typeof body === "string" ? body : JSON.stringify(body)), ctx(id));

	it("approves into the environment's catalog, resolves the finding, audits it, and the read path honors it", async () => {
		as(role("admin"));
		const response = await decide("cls_a", { decision: "approve", vendor: "Chatty", category: "chat" });
		expect(response.status).toBe(200);
		const { data } = await response.json();
		expect(data.finding).toMatchObject({ status: "resolved", evidence: { classification: { decision: "approved", vendor: "chatty" } } });
		expect(mockHolder.db.analystCatalogEntry.rows).toEqual([expect.objectContaining({ databaseConfigId: "cfg_a", kind: "domain", name: "chatty.ai", status: "approved", vendor: "chatty", decidedByUserId: "user_a" })]);
		expect(mocked(writeAuditEvent).mock.calls[0][0]).toMatchObject({ action: "analyst.classification.approve" });
		expect(await catalogOverrides("cfg_a")).toEqual({ apps: {}, domains: { "chatty.ai": { vendor: "chatty", category: "chat" } }, mcpServers: [], builtInApps: {}, installed: {}, notAiApps: {} });
		expect(await catalogOverrides("cfg_b")).toEqual({ apps: {}, domains: {}, mcpServers: [], builtInApps: {}, installed: {}, notAiApps: {} });
	});

	it("rejects: remembered, the finding dismissed, nothing added to the catalog", async () => {
		as(role("admin"));
		const { data } = await (await decide("cls_a", { decision: "reject" })).json();
		expect(data.finding.status).toBe("dismissed");
		expect(mockHolder.db.analystCatalogEntry.rows[0]).toMatchObject({ status: "rejected", name: "chatty.ai" });
		expect((await catalogOverrides("cfg_a")).domains).toEqual({});
	});

	// SHIELD: AI inside installed apps — "AI built in" is a decision for applications only.
	it("records an installed app as AI built in: resolved, audited, read back by identifier and sent to collectors", async () => {
		finding({
			id: "cls_inst",
			kind: "classification",
			severity: "info",
			evidence: { classification: { ...classification("com.figma.Desktop", "installed_app"), displayName: "Figma", signatures: ["npm:openai"], hints: ["bundled_ai"] } },
		});
		as(role("admin"));
		const response = await decide("cls_inst", { decision: "built_in", vendor: "Figma" });
		expect(response.status).toBe(200);
		const { data } = await response.json();
		expect(data.finding).toMatchObject({ status: "resolved", evidence: { classification: { decision: "built_in", displayName: "Figma", signatures: ["npm:openai"] } } });
		expect(mockHolder.db.analystCatalogEntry.rows).toEqual([expect.objectContaining({ kind: "installed_app", name: "com.figma.desktop", status: "built_in", vendor: "figma" })]);
		expect(mocked(writeAuditEvent).mock.calls[0][0]).toMatchObject({ action: "analyst.classification.built_in" });
		expect((await catalogOverrides("cfg_a")).installed).toEqual({ "com.figma.desktop": { class: "ai_built_in", vendor: "figma", name: "" } });
		expect((await catalogOverrides("cfg_b")).installed).toEqual({});
	});

	it("refuses AI built in for a website, and for anyone without inventory.manage", async () => {
		as(role("admin"));
		expect((await decide("cls_a", { decision: "built_in" })).status).toBe(400);
		finding({ id: "cls_inst2", kind: "classification", severity: "info", evidence: { classification: classification("notes.exe", "installed_app") } });
		as(role("analyst"));
		expect((await decide("cls_inst2", { decision: "built_in" })).status).toBe(403);
		expect(mockHolder.db.analystCatalogEntry.rows).toHaveLength(0);
	});

	it("never approves shared front-end infrastructure", async () => {
		as(role("admin"));
		expect((await decide("cls_shared", { decision: "approve" })).status).toBe(400);
		expect(mockHolder.db.analystCatalogEntry.rows).toHaveLength(0);
	});

	it("needs inventory.manage as well as analyst.manage", async () => {
		as(role("analyst"));
		expect((await decide("cls_a", { decision: "approve" })).status).toBe(403);
		as(role("viewer"));
		expect((await decide("cls_a", { decision: "approve" })).status).toBe(403);
		expect(mockHolder.db.analystCatalogEntry.rows).toHaveLength(0);
	});

	it("refuses malformed JSON, unknown fields, bad values and ids, and another environment's finding", async () => {
		as(role("admin"));
		expect((await decide("cls_a", "{oops")).status).toBe(400);
		expect((await decide("cls_a", { decision: "maybe" })).status).toBe(400);
		expect((await decide("cls_a", { decision: "approve", databaseConfigId: "cfg_b" })).status).toBe(400);
		expect((await decide("cls_a", { decision: "approve", category: "weapons" })).status).toBe(400);
		expect((await decide("cls_a", { decision: "approve", vendor: "<script>" })).status).toBe(400);
		expect((await Classification.POST(post("/x", JSON.stringify({ decision: "approve" })), ctx("a/b"))).status).toBe(400);
		expect((await decide("cls_b", { decision: "approve" })).status).toBe(404);
		expect((await decide("pol_a", { decision: "approve" })).status).toBe(404);
		expect(mockHolder.db.analystCatalogEntry.rows).toHaveLength(0);
	});
});

describe("the weekly briefing", () => {
	it("is read by anyone who reads findings, and empty before the first one", async () => {
		as(role("viewer"));
		const { data } = await (await Narrative.GET(get("/api/analyst/narrative"))).json();
		expect(data).toMatchObject({ finding: null, canManage: false });
	});

	it("is written now by a role that may triage, audited, announced once, at most every ten minutes", async () => {
		as(role("analyst"));
		const response = await Narrative.POST(post("/api/analyst/narrative", "{}"));
		expect(response.status).toBe(200);
		const { data } = await response.json();
		expect(data.finding).toMatchObject({ kind: "narrative", severity: "info" });
		expect(data.finding.evidence.narrative).toMatchObject({ source: "template", unavailable: ["risks"] });
		expect(mocked(writeAuditEvent).mock.calls[0][0]).toMatchObject({ action: "analyst.narrative.run" });
		expect(emitAlertEvent).toHaveBeenCalledTimes(1);
		const alert = mocked(emitAlertEvent).mock.calls[0][0];
		expect(alert).toMatchObject({ kind: "analyst.weekly_briefing", severity: "info", link: `/analyst/findings?finding=${data.finding.id}` });
		expect(Object.keys(alert.attributes).sort()).toEqual(["findingId", "week"]);
		expect((await Narrative.POST(post("/api/analyst/narrative", "{}"))).status).toBe(429);
		// Ten minutes on, the same week is rewritten, not announced again.
		mockHolder.db.analystCheckScan.rows[0].narrativeStartedAt = new Date(Date.now() - 11 * 60_000);
		expect((await Narrative.POST(post("/api/analyst/narrative", "{}"))).status).toBe(200);
		expect(emitAlertEvent).toHaveBeenCalledTimes(1);
		expect(mockHolder.db.analystFinding.rows.filter((r: any) => r.kind === "narrative")).toHaveLength(1);
	});

	it("refuses a reader, malformed JSON and fields it does not take", async () => {
		as(role("viewer"));
		expect((await Narrative.POST(post("/api/analyst/narrative", "{}"))).status).toBe(403);
		as(role("admin"));
		expect((await Narrative.POST(post("/api/analyst/narrative", "{nope"))).status).toBe(400);
		expect((await Narrative.POST(post("/api/analyst/narrative", JSON.stringify({ databaseConfigId: "cfg_b" })))).status).toBe(400);
		expect(mockHolder.db.analystFinding.rows.filter((r: any) => r.kind === "narrative")).toHaveLength(0);
	});

	it("writes for the caller's own environment, whatever the request says", async () => {
		as(role("admin"));
		await Narrative.POST(post("/api/analyst/narrative?databaseConfigId=cfg_b", "{}"));
		expect(mockHolder.db.analystFinding.rows.filter((r: any) => r.kind === "narrative").map((r: any) => r.databaseConfigId)).toEqual(["cfg_a"]);
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_b"]);
		expect((await Narrative.GET(get("/api/analyst/narrative"))).status).toBe(403);
	});
});
