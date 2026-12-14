/**
 * @jest-environment node
 *
 * The AI inventory API: who may read, change and export it; that every read
 * and write is the caller's own database config, whatever the request says;
 * that malformed input is refused; that a change reaches the audit log
 * without the free text; and that the scan answers only the cron.
 */
const { createInventoryDb } = require("../../../fixtures/inventory-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
// The data-source check has its own tests; here the tenant comes from the resolver below.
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
jest.mock("@/lib/platform/governance/inventory/scan", () => ({
	...jest.requireActual("@/lib/platform/governance/inventory/scan"),
	runInventoryScan: jest.fn(async () => ({ scanned: 2, newAssets: 1, alerts: 1, failed: 0, results: [] })),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as List from "@/app/api/governance/inventory/route";
import * as Asset from "@/app/api/governance/inventory/asset/route";
import * as Export from "@/app/api/governance/inventory/export/route";
import * as Cron from "@/app/api/governance/inventory/cron/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { writeAuditEvent } from "@/lib/audit/record";
import { getInventory } from "@/lib/platform/governance/inventory";
import { runInventoryScan } from "@/lib/platform/governance/inventory/scan";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";
import type { InventoryAsset, InventoryReport } from "@/lib/platform/governance/inventory/types";

// The shared polyfill carries only a status and a JSON body; the export needs headers and text too.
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

const asset = (key: string, patch: Partial<InventoryAsset> = {}): InventoryAsset => ({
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
	evidence: [{ source: "collector_usage", name: key, count: 5, unit: "responses", first: null, last: null }],
	approval: "not_approved",
	approvalReason: "outside",
	outside: [{ vendor: "openai", model: "", reason: "provider" }],
	status: "not_approved",
	decisionExpired: false,
	record: null,
	findings: {},
	related: [],
	...patch,
});

/** Each tenant's register: org A's and org B's never meet. */
const REGISTERS: Record<string, InventoryAsset[]> = {
	cfg_a: [asset("tool:codex"), asset("tool:=HYPERLINK(1)", { name: "=HYPERLINK(\"x\")" }), asset("model:gpt-5", { type: "model", people: ["ana", "ben"] })],
	cfg_b: [asset("tool:secret-b-tool", { people: ["zoe"] })],
};

function report(tenantId: string): InventoryReport {
	const assets = REGISTERS[tenantId] ?? [];
	return {
		generatedAt: "2026-09-28T12:00:00.000Z",
		lookbackDays: 90,
		policyEnabled: true,
		summary: { total: assets.length, active: assets.length, byType: {} as never, notApproved: assets.length, unreviewed: assets.length, highRisk: 0, unowned: assets.length, rejectedInUse: 0, decisionsExpired: 0 },
		assets,
		unavailable: [],
		vendors: ["openai"],
		owners: [],
	};
}

const url = (path: string) => `http://localhost${path}`;
const get = (path: string) => new Request(url(path), { method: "GET" });
const put = (body: string) => new Request(url("/api/governance/inventory/asset"), { method: "PUT", headers: { "Content-Type": "application/json" }, body });

const auditActions = () => mocked(writeAuditEvent).mock.calls.map(([event]) => event);

beforeEach(() => {
	jest.clearAllMocks();
	mockHolder.db = createInventoryDb();
	asPermissions(["*"]);
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_a", databaseConfigId: "cfg_a" }]);
	mocked(getInventory).mockImplementation(async (tenantId: string) => report(tenantId));
});

describe("GET /api/governance/inventory", () => {
	it("answers 401 to a caller who is not signed in and 403 to a role without inventory.read", async () => {
		asPermissions(null);
		expect((await List.GET(get("/api/governance/inventory"))).status).toBe(401);
		asPermissions(["metrics.read", "collector.read"]);
		expect((await List.GET(get("/api/governance/inventory"))).status).toBe(403);
		expect(getInventory).not.toHaveBeenCalled();
	});

	it("lists the caller's own register, with counts of people rather than their names", async () => {
		asPermissions(role("viewer"));
		const response = await List.GET(get("/api/governance/inventory"));
		expect(response.status).toBe(200);
		expect(getInventory).toHaveBeenCalledWith("cfg_a");
		const { data } = await response.json();
		expect(data.assets.map((a: { key: string }) => a.key)).toEqual(REGISTERS.cfg_a.map((a) => a.key));
		expect(data.assets[2]).toEqual(expect.objectContaining({ peopleCount: 2, machineCount: 1, sources: ["collector_usage"] }));
		expect(JSON.stringify(data.assets)).not.toContain("ana-mac");
		expect(data.assets[0].people).toBeUndefined();
	});

	it("keeps each organization to its own register, whatever the query asks for", async () => {
		const response = await List.GET(get("/api/governance/inventory?databaseConfigId=cfg_b&q=secret"));
		const { data } = await response.json();
		expect(getInventory).toHaveBeenCalledWith("cfg_a");
		expect(data.assets).toEqual([]);

		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_b"]);
		const other = await (await List.GET(get("/api/governance/inventory"))).json();
		expect(other.data.assets.map((a: { key: string }) => a.key)).toEqual(["tool:secret-b-tool"]);
	});

	it("filters, and refuses a filter value it does not know", async () => {
		const { data } = await (await List.GET(get("/api/governance/inventory?type=model"))).json();
		expect(data.assets.map((a: { key: string }) => a.key)).toEqual(["model:gpt-5"]);
		for (const bad of ["type=widget", "status=approvedish", "risk=extreme", `q=${"x".repeat(201)}`]) {
			expect((await List.GET(get(`/api/governance/inventory?${bad}`))).status).toBe(400);
		}
	});

	it("refuses a caller who resolves to no database config", async () => {
		mocked(resolveCollectorTenant).mockResolvedValue(["No database configuration is selected.", null]);
		expect((await List.GET(get("/api/governance/inventory"))).status).toBe(403);
		expect(getInventory).not.toHaveBeenCalled();
	});
});

describe("GET /api/governance/inventory/asset", () => {
	it("returns the asset with its people and machines, and records the read", async () => {
		asPermissions(role("viewer"));
		const response = await Asset.GET(get(`/api/governance/inventory/asset?key=${encodeURIComponent("model:gpt-5")}`), {});
		expect(response.status).toBe(200);
		const { data } = await response.json();
		expect(data.asset.people).toEqual(["ana", "ben"]);
		expect(data.canManage).toBe(false);
		expect(auditActions()).toEqual([expect.objectContaining({ category: "access", action: "inventory.asset.read", targetId: "model:gpt-5", status: 200 })]);
	});

	it("offers the form to a role that may maintain the inventory", async () => {
		asPermissions(role("compliance"));
		const { data } = await (await Asset.GET(get("/api/governance/inventory/asset?key=tool%3Acodex"), {})).json();
		expect(data.canManage).toBe(true);
	});

	it("answers 404 for another organization's asset and 400 for a malformed key", async () => {
		expect((await Asset.GET(get("/api/governance/inventory/asset?key=tool%3Asecret-b-tool"), {})).status).toBe(404);
		expect((await Asset.GET(get("/api/governance/inventory/asset?key=nonsense"), {})).status).toBe(400);
	});
});

describe("PUT /api/governance/inventory/asset", () => {
	const body = { key: "tool:codex", owner: "Ana Lima", riskRating: "high", riskRationale: "Sends code to an unapproved provider", notes: "Ask Ana", reviewedAt: "2026-09-27", statusOverride: "under_review" };

	it("refuses a role that may read but not maintain the inventory", async () => {
		for (const key of ["viewer", "member", "analyst"]) {
			asPermissions(role(key));
			expect((await Asset.PUT(put(JSON.stringify(body)))).status).toBe(403);
		}
		asPermissions(null);
		expect((await Asset.PUT(put(JSON.stringify(body)))).status).toBe(401);
		expect(mockHolder.db.aiInventoryRecord.rows).toEqual([]);
	});

	it("answers 400 for malformed JSON, an invalid body and a rating without a reason", async () => {
		expect((await Asset.PUT(put("{not json"))).status).toBe(400);
		expect((await Asset.PUT(put(JSON.stringify({ ...body, key: "cursor" })))).status).toBe(400);
		expect((await Asset.PUT(put(JSON.stringify({ ...body, riskRating: "extreme" })))).status).toBe(400);
		expect((await Asset.PUT(put(JSON.stringify({ key: "tool:codex", riskRating: "high" })))).status).toBe(400);
		expect(mockHolder.db.aiInventoryRecord.rows).toEqual([]);
	});

	it("saves to the caller's own database config, whatever the body names, and audits what changed without the text", async () => {
		asPermissions(role("compliance"));
		const response = await Asset.PUT(put(JSON.stringify({ ...body, databaseConfigId: "cfg_b" })));
		expect(response.status).toBe(200);
		expect(mockHolder.db.aiInventoryRecord.rows).toEqual([
			expect.objectContaining({ databaseConfigId: "cfg_a", assetKey: "tool:codex", owner: "Ana Lima", riskRating: "high", statusOverride: "under_review", updatedByUserId: "user_a" }),
		]);
		const [event] = auditActions();
		expect(event).toEqual(
			expect.objectContaining({
				category: "change",
				action: "inventory.asset.update",
				targetType: "ai_inventory_asset",
				targetId: "tool:codex",
				metadata: expect.objectContaining({
					changed: expect.arrayContaining(["owner", "riskRating", "riskRationale", "notes", "reviewedAt", "statusOverride"]),
					riskRating: "high",
					statusOverride: "under_review",
					previousRiskRating: null,
				}),
			})
		);
		// The owner and notes may name a person; the audit log keeps only that they changed.
		expect(JSON.stringify(event)).not.toMatch(/Ana|Sends code/);
	});

	it("refuses a change while the organization is closing", async () => {
		mocked(refuseWhenReadOnly).mockResolvedValueOnce(Response.json({ err: "read-only" }, { status: 423 }));
		expect((await Asset.PUT(put(JSON.stringify(body)))).status).toBe(423);
		expect(mockHolder.db.aiInventoryRecord.rows).toEqual([]);
	});
});

describe("GET /api/governance/inventory/export", () => {
	it("downloads the caller's register as CSV, with formulas defused, and records the export", async () => {
		asPermissions(role("compliance"));
		const response = await Export.GET(get("/api/governance/inventory/export?format=csv"));
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toMatch(/text\/csv/);
		expect(response.headers.get("Content-Disposition")).toBe('attachment; filename="shield360-ai-inventory_2026-09-28.csv"');
		const csv = await response.text();
		const lines = csv.replace(/^﻿/, "").trim().split("\r\n");
		expect(lines[0]).toMatch(/^asset_key,type,name,vendor,status,approval,/);
		expect(lines).toHaveLength(1 + REGISTERS.cfg_a.length);
		expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
		expect(csv).not.toContain("secret-b-tool");
		expect(auditActions()).toEqual([expect.objectContaining({ category: "access", action: "inventory.export", status: 200 })]);
	});

	it("downloads JSON with every asset in full, filtered like the list", async () => {
		const response = await Export.GET(get("/api/governance/inventory/export?format=json&type=model"));
		expect(response.headers.get("Content-Type")).toMatch(/application\/json/);
		const data = JSON.parse(await response.text());
		expect(data.assets).toEqual([expect.objectContaining({ key: "model:gpt-5", people: ["ana", "ben"], evidence: expect.any(Array) })]);
	});

	it("refuses an unknown format, and a role without inventory.read", async () => {
		expect((await Export.GET(get("/api/governance/inventory/export?format=xlsx"))).status).toBe(400);
		asPermissions(["metrics.read"]);
		expect((await Export.GET(get("/api/governance/inventory/export?format=csv"))).status).toBe(403);
	});
});

describe("POST /api/governance/inventory/cron", () => {
	it("answers only the cron", async () => {
		const response = await Cron.POST(new Request(url("/api/governance/inventory/cron"), { method: "POST" }));
		expect(response.status).toBe(401);
		expect(runInventoryScan).not.toHaveBeenCalled();
		const ok = await Cron.POST(new Request(url("/api/governance/inventory/cron"), { method: "POST", headers: { "X-CRON-JOB": process.env.CRON_JOB_SECRET || "true" } }));
		expect(ok.status).toBe(200);
		await expect(ok.json()).resolves.toEqual({ scanned: 2, newAssets: 1, alerts: 1, failed: 0 });
	});
});
