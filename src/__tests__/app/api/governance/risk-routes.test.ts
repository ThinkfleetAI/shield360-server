import { routeContext } from "@/lib/next/route-params";
/**
 * @jest-environment node
 *
 * The AI risk register API: who may read, change and export it; that every
 * read and write is the caller's own database config, whatever the request
 * says; that malformed JSON and invalid ids are refused; that a change
 * reaches the audit log without the free text; that the inventory carries
 * each asset's score and shows linked risks only to a role that may read
 * them; and that the scan answers only the cron.
 */
const { createRiskDb } = require("../../../fixtures/risk-db");
const { createInventoryDb } = require("../../../fixtures/inventory-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(async () => ({ data: [] })), dataCollector: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/platform/governance/inventory", () => ({
	...jest.requireActual("@/lib/platform/governance/inventory"),
	getInventory: jest.fn(),
}));
jest.mock("@/lib/platform/governance/risk/scan", () => ({
	...jest.requireActual("@/lib/platform/governance/risk/scan"),
	runRiskScan: jest.fn(async () => ({ scanned: 2, created: 3, reopened: 1, alerts: 1, failed: 0, results: [] })),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as List from "@/app/api/governance/risks/route";
import * as One from "@/app/api/governance/risks/[id]/route";
import * as Export from "@/app/api/governance/risks/export/route";
import * as Settings from "@/app/api/governance/risks/settings/route";
import * as Cron from "@/app/api/governance/risks/cron/route";
import * as Inventory from "@/app/api/governance/inventory/route";
import * as Asset from "@/app/api/governance/inventory/asset/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { writeAuditEvent } from "@/lib/audit/record";
import { getInventory } from "@/lib/platform/governance/inventory";
import { runRiskScan } from "@/lib/platform/governance/risk/scan";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";
import type { InventoryAsset, InventoryReport } from "@/lib/platform/governance/inventory/types";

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
	async text() {
		return typeof this.body === "string" ? this.body : JSON.stringify(this.body);
	}
}
(globalThis as any).Response = FullResponse;

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const asPermissions = (permissions: string[] | null) =>
	mocked(currentPrincipal).mockResolvedValue(
		permissions ? { kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null
	);

const url = (path: string) => `http://localhost${path}`;
const get = (path: string) => new Request(url(path), { method: "GET" });
const send = (method: string, path: string, body: string) => new Request(url(path), { method, headers: { "Content-Type": "application/json" }, body });
const ctx = (id: string) => ({ params: { id } });
const auditEvents = () => mocked(writeAuditEvent).mock.calls.map(([event]) => event);
const rows = () => mockHolder.db.aiRisk.rows as Record<string, any>[];

const newRisk = { title: "Ana's team pastes contracts into ChatGPT", category: "data_leakage", likelihood: 4, impact: 4, owner: "Ana Lima", treatmentPlan: "Train Ana's team", assetKeys: ["tool:chatgpt"] };

function seed(tenant: string, patch: Record<string, unknown> = {}) {
	const row = {
		id: `risk_${tenant}_${rows().length}`.padEnd(12, "x"),
		databaseConfigId: tenant,
		title: `Risk in ${tenant}`,
		description: "",
		category: "shadow_ai",
		likelihood: 3,
		impact: 3,
		status: "open",
		treatment: null,
		treatmentPlan: "",
		owner: "",
		reviewDate: null,
		assetKeys: ["tool:codex"],
		source: "shadow_ai",
		autoKey: `shadow_ai:${tenant}`,
		evidence: { count: 4, unit: "events", first: null, last: null, link: "/compliance/ai-inventory", facts: {} },
		evidenceLastAt: null,
		acceptedByUserId: null,
		acceptedAt: null,
		acceptanceExpiresAt: null,
		acceptanceRationale: "",
		createdByUserId: null,
		updatedByUserId: null,
		createdAt: new Date("2026-09-01"),
		updatedAt: new Date("2026-09-01"),
		closedAt: null,
		...patch,
	};
	rows().push(row);
	return row;
}

const asset = (key: string): InventoryAsset => ({
	key,
	type: "tool",
	name: key.split(":")[1],
	vendor: "openai",
	active: true,
	firstSeen: "2026-09-01T00:00:00.000Z",
	lastSeen: "2026-09-20T00:00:00.000Z",
	usage: { responses: 5, tokens: 500, seconds: 0, samples: 0, requests: 0, calls: 0 },
	people: ["ana"],
	machines: ["ana-mac"],
	reportedUsers: 0,
	evidence: [],
	approval: "not_approved",
	approvalReason: "outside",
	outside: [],
	status: "not_approved",
	decisionExpired: false,
	record: null,
	findings: {},
	related: [],
});

beforeEach(() => {
	jest.clearAllMocks();
	mockHolder.db = { ...createInventoryDb(), ...createRiskDb() };
	asPermissions(["*"]);
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_a", databaseConfigId: "cfg_a" }]);
	mocked(getInventory).mockImplementation(
		async (tenantId: string) =>
			({ generatedAt: "2026-09-30T00:00:00.000Z", lookbackDays: 90, policyEnabled: true, summary: {}, assets: tenantId === "cfg_a" ? [asset("tool:codex"), asset("tool:cursor")] : [], unavailable: [], vendors: [], owners: [] }) as unknown as InventoryReport
	);
});

describe("GET /api/governance/risks", () => {
	it("answers 401 to a caller who is not signed in and 403 to a role without risk.read", async () => {
		asPermissions(null);
		expect((await List.GET(get("/api/governance/risks"))).status).toBe(401);
		asPermissions(["inventory.read", "metrics.read"]);
		expect((await List.GET(get("/api/governance/risks"))).status).toBe(403);
	});

	it("lists only the caller's own risks, whatever the query asks for, and says whether the caller may change them", async () => {
		seed("cfg_a");
		seed("cfg_b", { title: "Secret B risk" });
		asPermissions(role("viewer"));
		const { data } = await (await List.GET(get("/api/governance/risks?databaseConfigId=cfg_b"))).json();
		expect(data.risks.map((r: { title: string }) => r.title)).toEqual(["Risk in cfg_a"]);
		expect(data.summary.total).toBe(1);
		expect(data.canManage).toBe(false);
		expect(JSON.stringify(data)).not.toContain("Secret B");
		asPermissions(role("compliance"));
		expect((await (await List.GET(get("/api/governance/risks"))).json()).data.canManage).toBe(true);
	});

	it("refuses an unknown filter, and a caller who resolves to no database config", async () => {
		expect((await List.GET(get("/api/governance/risks?status=solved"))).status).toBe(400);
		mocked(resolveCollectorTenant).mockResolvedValue(["No database configuration is selected.", null]);
		expect((await List.GET(get("/api/governance/risks"))).status).toBe(403);
	});
});

describe("POST /api/governance/risks", () => {
	it("refuses a role that may read but not manage the register", async () => {
		for (const key of ["viewer", "member", "analyst"]) {
			asPermissions(role(key));
			expect((await List.POST(send("POST", "/api/governance/risks", JSON.stringify(newRisk)))).status).toBe(403);
		}
		asPermissions(null);
		expect((await List.POST(send("POST", "/api/governance/risks", JSON.stringify(newRisk)))).status).toBe(401);
		expect(rows()).toEqual([]);
	});

	it("answers 400 for malformed JSON and an invalid body", async () => {
		expect((await List.POST(send("POST", "/api/governance/risks", "{nope"))).status).toBe(400);
		expect((await List.POST(send("POST", "/api/governance/risks", JSON.stringify({ ...newRisk, likelihood: 9 })))).status).toBe(400);
		expect((await List.POST(send("POST", "/api/governance/risks", JSON.stringify({ ...newRisk, status: "accepted" })))).status).toBe(400);
		expect(rows()).toEqual([]);
	});

	it("creates the risk in the caller's own database config and audits it without the free text", async () => {
		asPermissions(role("compliance"));
		const response = await List.POST(send("POST", "/api/governance/risks", JSON.stringify({ ...newRisk, databaseConfigId: "cfg_b" })));
		expect(response.status).toBe(201);
		expect(rows()).toEqual([expect.objectContaining({ databaseConfigId: "cfg_a", source: "manual", createdByUserId: "user_a", owner: "Ana Lima" })]);
		const [event] = auditEvents();
		expect(event).toEqual(expect.objectContaining({ category: "change", action: "risk.create", targetType: "ai_risk", metadata: expect.objectContaining({ category: "data_leakage", score: 16 }) }));
		expect(JSON.stringify(event)).not.toMatch(/Ana|contracts|Train/);
	});

	it("refuses a change while the organization is closing", async () => {
		mocked(refuseWhenReadOnly).mockResolvedValueOnce(Response.json({ err: "read-only" }, { status: 403 }));
		expect((await List.POST(send("POST", "/api/governance/risks", JSON.stringify(newRisk)))).status).toBe(403);
		expect(rows()).toEqual([]);
	});
});

describe("GET and PATCH /api/governance/risks/<id>", () => {
	it("answers 400 for an invalid id and 404 for another database config's risk", async () => {
		const theirs = seed("cfg_b");
		expect((await One.GET(get("/api/governance/risks/..%2Fx"), routeContext(ctx("../x")))).status).toBe(400);
		expect((await One.GET(get(`/api/governance/risks/${theirs.id}`), routeContext(ctx(theirs.id)))).status).toBe(404);
		expect((await One.PATCH(send("PATCH", `/api/governance/risks/${theirs.id}`, JSON.stringify({ owner: "me" })), routeContext(ctx(theirs.id)))).status).toBe(404);
		expect(theirs.owner).toBe("");
		expect((await One.PATCH(send("PATCH", "/api/governance/risks/bad id", JSON.stringify({ owner: "me" })), routeContext(ctx("bad id")))).status).toBe(400);
	});

	it("returns the caller's own risk", async () => {
		const mine = seed("cfg_a");
		asPermissions(role("viewer"));
		const { data } = await (await One.GET(get(`/api/governance/risks/${mine.id}`), routeContext(ctx(mine.id)))).json();
		expect(data.risk).toEqual(expect.objectContaining({ id: mine.id, score: 9, level: "medium" }));
		expect(data.canManage).toBe(false);
	});

	it("refuses a change from a role without risk.manage, malformed JSON, and an acceptance without its rationale or expiry", async () => {
		const mine = seed("cfg_a");
		asPermissions(role("member"));
		expect((await One.PATCH(send("PATCH", `/api/governance/risks/${mine.id}`, JSON.stringify({ status: "closed" })), routeContext(ctx(mine.id)))).status).toBe(403);
		asPermissions(role("admin"));
		expect((await One.PATCH(send("PATCH", `/api/governance/risks/${mine.id}`, "{"), routeContext(ctx(mine.id)))).status).toBe(400);
		expect((await One.PATCH(send("PATCH", `/api/governance/risks/${mine.id}`, JSON.stringify({ status: "accepted" })), routeContext(ctx(mine.id)))).status).toBe(400);
		expect(mine.status).toBe("open");
	});

	it("uses the path's id whatever the body says, accepts with an expiry and rationale, and audits without them", async () => {
		const mine = seed("cfg_a");
		const theirs = seed("cfg_b");
		const body = { id: theirs.id, status: "accepted", acceptanceRationale: "Ana signed the DPA", acceptanceExpiresAt: "2027-01-31", owner: "Ana Lima" };
		const response = await One.PATCH(send("PATCH", `/api/governance/risks/${mine.id}`, JSON.stringify(body)), routeContext(ctx(mine.id)));
		expect(response.status).toBe(200);
		expect(mine).toEqual(expect.objectContaining({ status: "accepted", acceptanceRationale: "Ana signed the DPA", acceptedByUserId: "user_a" }));
		expect(theirs.status).toBe("open");
		const [event] = auditEvents();
		expect(event).toEqual(
			expect.objectContaining({
				action: "risk.update",
				targetId: mine.id,
				metadata: expect.objectContaining({ status: "accepted", previousStatus: "open", acceptanceExpiresAt: "2027-01-31T00:00:00.000Z", changed: expect.arrayContaining(["status", "owner", "acceptanceRationale"]) }),
			})
		);
		expect(JSON.stringify(event)).not.toMatch(/Ana|DPA/);
	});
});

describe("export", () => {
	it("downloads the caller's register as CSV and JSON, and records the export", async () => {
		seed("cfg_a", { title: "=HYPERLINK(1)" });
		seed("cfg_b", { title: "Secret B risk" });
		asPermissions(role("viewer"));
		const csv = await Export.GET(get("/api/governance/risks/export?format=csv"));
		expect(csv.headers.get("Content-Type")).toMatch(/text\/csv/);
		const text = await csv.text();
		expect(text).toContain("'=HYPERLINK(1)");
		expect(text).not.toContain("Secret B");
		const json = JSON.parse(await (await Export.GET(get("/api/governance/risks/export?format=json"))).text());
		expect(json.risks).toHaveLength(1);
		expect(auditEvents().map((e) => e.action)).toEqual(["risk.export", "risk.export"]);
	});

	it("refuses an unknown format, and a role without risk.read", async () => {
		expect((await Export.GET(get("/api/governance/risks/export?format=xlsx"))).status).toBe(400);
		asPermissions(["inventory.read"]);
		expect((await Export.GET(get("/api/governance/risks/export"))).status).toBe(403);
	});
});

describe("PUT /api/governance/risks/settings", () => {
	it("saves the threshold for the caller's own config, refusing bad input and roles without risk.manage", async () => {
		asPermissions(role("viewer"));
		expect((await Settings.PUT(send("PUT", "/api/governance/risks/settings", JSON.stringify({ scoreThreshold: 50 })))).status).toBe(403);
		asPermissions(role("compliance"));
		expect((await Settings.PUT(send("PUT", "/api/governance/risks/settings", "nope"))).status).toBe(400);
		expect((await Settings.PUT(send("PUT", "/api/governance/risks/settings", JSON.stringify({ scoreThreshold: 0 })))).status).toBe(400);
		const ok = await Settings.PUT(send("PUT", "/api/governance/risks/settings", JSON.stringify({ scoreThreshold: 50, databaseConfigId: "cfg_b" })));
		expect(ok.status).toBe(200);
		expect(mockHolder.db.aiRiskSettings.rows).toEqual([expect.objectContaining({ databaseConfigId: "cfg_a", scoreThreshold: 50 })]);
		expect(auditEvents()).toEqual([expect.objectContaining({ action: "risk.settings.update", metadata: expect.objectContaining({ scoreThreshold: 50, previousScoreThreshold: 70 }) })]);
	});
});

describe("the inventory's risk scores", () => {
	it("lists each asset with its score and filters by band", async () => {
		seed("cfg_a", { likelihood: 5, impact: 5 });
		const { data } = await (await Inventory.GET(get("/api/governance/inventory"))).json();
		const codex = data.assets.find((a: { key: string }) => a.key === "tool:codex");
		const cursor = data.assets.find((a: { key: string }) => a.key === "tool:cursor");
		// Outside the list 20, a linked 5×5 risk 20, not rated 4, no owner 5.
		expect(codex).toEqual(expect.objectContaining({ riskScore: 49, riskScoreLevel: "medium" }));
		expect(cursor.riskScore).toBe(29);
		expect(data.scoreThreshold).toBe(70);
		const filtered = await (await Inventory.GET(get("/api/governance/inventory?score=medium"))).json();
		expect(filtered.data.assets.map((a: { key: string }) => a.key)).toEqual(["tool:codex"]);
		expect((await Inventory.GET(get("/api/governance/inventory?score=extreme"))).status).toBe(400);
	});

	it("shows an asset's linked risks only to a role that may read the register", async () => {
		seed("cfg_a");
		seed("cfg_b");
		const read = async () => (await (await Asset.GET(get("/api/governance/inventory/asset?key=tool%3Acodex"), {})).json()).data;
		const all = await read();
		expect(all.riskScore.factors.map((f: { id: string }) => f.id)).toContain("linked_risks");
		expect(all.risks.map((r: { title: string }) => r.title)).toEqual(["Risk in cfg_a"]);
		asPermissions(["inventory.read"]);
		const limited = await read();
		expect(limited.risks).toBeNull();
		expect(limited.riskScore.score).toBeGreaterThan(0);
	});
});

describe("POST /api/governance/risks/cron", () => {
	it("answers only the cron", async () => {
		expect((await Cron.POST(new Request(url("/api/governance/risks/cron"), { method: "POST" }))).status).toBe(401);
		expect(runRiskScan).not.toHaveBeenCalled();
		const ok = await Cron.POST(new Request(url("/api/governance/risks/cron"), { method: "POST", headers: { "X-CRON-JOB": process.env.CRON_JOB_SECRET || "true" } }));
		expect(ok.status).toBe(200);
		await expect(ok.json()).resolves.toEqual({ scanned: 2, created: 3, reopened: 1, alerts: 1, failed: 0 });
	});
});
