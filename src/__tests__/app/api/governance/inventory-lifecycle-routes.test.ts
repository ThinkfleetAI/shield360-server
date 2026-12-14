/**
 * @jest-environment node
 *
 * The inventory lifecycle API: who may read the lifecycle and history, who
 * may accept a change or retire an asset, and who may change the
 * organisation's settings; that every read and write is the caller's own
 * database config (or organisation), whatever the request says; that
 * malformed input is refused with 400; and that each change is audited
 * without attribute values.
 */
const { createLifecycleDb } = require("../../../fixtures/inventory-lifecycle-db");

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
jest.mock("@/lib/platform/governance/risk", () => ({ scoreInventory: jest.fn(async () => ({ scores: new Map(), threshold: 70, unavailable: false })) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Lifecycle from "@/app/api/governance/inventory/lifecycle/route";
import * as Settings from "@/app/api/governance/inventory/lifecycle/settings/route";
import * as History from "@/app/api/governance/inventory/history/route";
import * as List from "@/app/api/governance/inventory/route";
import * as Export from "@/app/api/governance/inventory/export/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { writeAuditEvent } from "@/lib/audit/record";
import { getInventory } from "@/lib/platform/governance/inventory";
import { fingerprint, materialAttributes } from "@/lib/platform/governance/inventory/lifecycle/model";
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
const asPermissions = (permissions: string[] | null, organisationPermissions?: string[]) =>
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

const url = (path: string) => `http://localhost${path}`;
const get = (path: string) => new Request(url(path), { method: "GET" });
const send = (method: string, path: string, body: string) => new Request(url(path), { method, headers: { "Content-Type": "application/json" }, body });
const post = (body: string) => send("POST", "/api/governance/inventory/lifecycle", body);
const putSettings = (body: string) => send("PUT", "/api/governance/inventory/lifecycle/settings", body);
const auditActions = () => mocked(writeAuditEvent).mock.calls.map(([event]) => event);

const BASE = materialAttributes("mcp_server", { kind: ["mcp_server"], enabled: ["yes"], tools: ["search"], endpoint: ["mcp.example.com"] });
const NOW_ATTRS = materialAttributes("mcp_server", { ...BASE, tools: ["search", "secret_admin_tool"] });
const FP_BASE = fingerprint("mcp_server", BASE);
const FP_NOW = fingerprint("mcp_server", NOW_ATTRS);

function observation(databaseConfigId: string, assetKey: string, patch: Record<string, unknown> = {}) {
	return {
		id: `${databaseConfigId}-${assetKey}`,
		databaseConfigId,
		assetKey,
		assetType: "mcp_server",
		state: "changed",
		baselineFingerprint: FP_BASE,
		baselineAttributes: BASE,
		currentFingerprint: FP_NOW,
		currentAttributes: NOW_ATTRS,
		sources: ["gateway"],
		devices: [],
		firstObservedAt: new Date("2026-09-01T00:00:00Z"),
		lastObservedAt: new Date("2026-10-15T00:00:00Z"),
		changedAt: new Date("2026-10-15T00:00:00Z"),
		vanishedAt: null,
		acceptedAt: new Date("2026-09-02T00:00:00Z"),
		acceptedByUserId: "user_a",
		retiredAt: null,
		retiredByUserId: null,
		...patch,
	};
}

const asset = (key: string): InventoryAsset =>
	({ key, type: "mcp_server", name: key.split(":")[1], vendor: "", active: true, firstSeen: null, lastSeen: null, usage: { responses: 0, tokens: 0, seconds: 0, samples: 0, requests: 0, calls: 0 }, people: [], machines: [], reportedUsers: 0, evidence: [], approval: "not_covered", approvalReason: "policy_off", outside: [], status: "not_covered", decisionExpired: false, record: null, findings: {}, related: [] }) as InventoryAsset;

const REGISTERS: Record<string, InventoryAsset[]> = { cfg_a: [asset("mcp:a1"), asset("mcp:a2"), asset("mcp:a3")], cfg_b: [asset("mcp:b1")] };
const report = (tenantId: string): InventoryReport =>
	({ generatedAt: "2026-10-16T12:00:00.000Z", lookbackDays: 90, policyEnabled: false, summary: { total: 0 } as never, assets: REGISTERS[tenantId] ?? [], unavailable: [], vendors: [], owners: [] }) as InventoryReport;

beforeEach(() => {
	jest.clearAllMocks();
	mockHolder.db = createLifecycleDb({
		configs: [
			{ id: "cfg_a", projectId: "proj_a", organisationId: "org_a" },
			{ id: "cfg_b", projectId: "proj_b", organisationId: "org_b" },
		],
	});
	const obs = mockHolder.db.aiInventoryObservation.rows;
	obs.push(observation("cfg_a", "mcp:a1"));
	obs.push(observation("cfg_a", "mcp:a2", { state: "vanished", vanishedAt: new Date("2026-10-15T00:00:00Z"), currentFingerprint: FP_BASE, currentAttributes: BASE }));
	obs.push(observation("cfg_a", "mcp:a3", { state: "unchanged", currentFingerprint: FP_BASE, currentAttributes: BASE }));
	obs.push(observation("cfg_b", "mcp:b1"));
	asPermissions(["*"]);
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_a", databaseConfigId: "cfg_a" }]);
	mocked(getInventory).mockImplementation(async (tenantId: string) => report(tenantId));
});

const row = (cfg: string, key: string) => mockHolder.db.aiInventoryObservation.rows.find((r: any) => r.databaseConfigId === cfg && r.assetKey === key);

describe("GET /api/governance/inventory/lifecycle", () => {
	it("answers 401 to a caller who is not signed in, 403 without inventory.read and 400 for a malformed key", async () => {
		asPermissions(null);
		expect((await Lifecycle.GET(get("/api/governance/inventory/lifecycle?key=mcp%3Aa1"))).status).toBe(401);
		asPermissions(["metrics.read"]);
		expect((await Lifecycle.GET(get("/api/governance/inventory/lifecycle?key=mcp%3Aa1"))).status).toBe(403);
		asPermissions(role("viewer"));
		expect((await Lifecycle.GET(get("/api/governance/inventory/lifecycle?key=nonsense"))).status).toBe(400);
	});

	it("shows the caller's own asset with the difference against its baseline, and offers actions only to a maintainer", async () => {
		asPermissions(role("viewer"));
		const { data } = await (await Lifecycle.GET(get("/api/governance/inventory/lifecycle?key=mcp%3Aa1"))).json();
		expect(data.lifecycle).toEqual(expect.objectContaining({ state: "changed", currentFingerprint: FP_NOW, diff: [{ field: "tools", added: ["secret_admin_tool"], removed: [] }] }));
		expect(data.canManage).toBe(false);
		asPermissions(role("compliance"));
		expect((await (await Lifecycle.GET(get("/api/governance/inventory/lifecycle?key=mcp%3Aa1"))).json()).data.canManage).toBe(true);
	});

	it("never reads another organization's lifecycle", async () => {
		const { data } = await (await Lifecycle.GET(get("/api/governance/inventory/lifecycle?key=mcp%3Ab1&databaseConfigId=cfg_b"))).json();
		expect(data.lifecycle).toBeNull();
		expect(data.timeline).toEqual([]);
	});
});

describe("POST /api/governance/inventory/lifecycle", () => {
	it("refuses a caller who is not signed in and a role that may read but not maintain the inventory", async () => {
		asPermissions(null);
		expect((await Lifecycle.POST(post(JSON.stringify({ key: "mcp:a1", action: "accept", fingerprint: FP_NOW })))).status).toBe(401);
		for (const key of ["viewer", "member", "analyst"]) {
			asPermissions(role(key));
			expect((await Lifecycle.POST(post(JSON.stringify({ key: "mcp:a1", action: "accept", fingerprint: FP_NOW })))).status).toBe(403);
		}
		expect(row("cfg_a", "mcp:a1").state).toBe("changed");
	});

	it("answers 400 for malformed JSON, an unknown action, a bad key and an accept without the fingerprint", async () => {
		for (const body of ["{not json", "[]", JSON.stringify({ key: "mcp:a1", action: "delete" }), JSON.stringify({ key: "nonsense", action: "retire" }), JSON.stringify({ key: "mcp:a1", action: "accept" }), JSON.stringify({ key: "mcp:a1", action: "accept", fingerprint: "zz" })]) {
			expect((await Lifecycle.POST(post(body))).status).toBe(400);
		}
		expect(row("cfg_a", "mcp:a1").state).toBe("changed");
		expect(auditActions()).toEqual([]);
	});

	it("accepts a change as the new baseline, in the caller's own config only, and audits it without attribute values", async () => {
		asPermissions(role("compliance"));
		const response = await Lifecycle.POST(post(JSON.stringify({ key: "mcp:a1", action: "accept", fingerprint: FP_NOW, databaseConfigId: "cfg_b" })));
		expect(response.status).toBe(200);
		expect((await response.json()).data.lifecycle).toEqual(expect.objectContaining({ state: "unchanged", baselineFingerprint: FP_NOW, diff: [] }));
		expect(row("cfg_a", "mcp:a1")).toEqual(expect.objectContaining({ state: "unchanged", baselineFingerprint: FP_NOW, acceptedByUserId: "user_a" }));
		expect(row("cfg_b", "mcp:b1").state).toBe("changed");
		const [event] = auditActions();
		expect(event).toEqual(
			expect.objectContaining({
				category: "change",
				action: "inventory.asset.lifecycle",
				targetType: "ai_inventory_asset",
				targetId: "mcp:a1",
				metadata: expect.objectContaining({ lifecycleAction: "accept", previousState: "changed", state: "unchanged", previousBaseline: FP_BASE, baseline: FP_NOW }),
			})
		);
		expect(JSON.stringify(event)).not.toMatch(/secret_admin_tool|mcp\.example\.com/);
	});

	it("answers 404 for an asset only another organization has, and leaves theirs alone", async () => {
		expect((await Lifecycle.POST(post(JSON.stringify({ key: "mcp:b1", action: "accept", fingerprint: FP_NOW })))).status).toBe(404);
		expect(row("cfg_b", "mcp:b1").state).toBe("changed");
	});

	it("answers 409 when the asset changed again since the reviewer looked, or the action does not fit its state", async () => {
		expect((await Lifecycle.POST(post(JSON.stringify({ key: "mcp:a1", action: "accept", fingerprint: FP_BASE })))).status).toBe(409);
		expect((await Lifecycle.POST(post(JSON.stringify({ key: "mcp:a3", action: "retire" })))).status).toBe(409);
		expect((await Lifecycle.POST(post(JSON.stringify({ key: "mcp:a2", action: "accept", fingerprint: FP_BASE })))).status).toBe(409);
		expect(row("cfg_a", "mcp:a1").state).toBe("changed");
	});

	it("retires a vanished asset and marks it retired in the register", async () => {
		const response = await Lifecycle.POST(post(JSON.stringify({ key: "mcp:a2", action: "retire" })));
		expect(response.status).toBe(200);
		expect(row("cfg_a", "mcp:a2")).toEqual(expect.objectContaining({ state: "retired", retiredByUserId: "user_a" }));
		expect(mockHolder.db.aiInventoryRecord.rows).toEqual([expect.objectContaining({ databaseConfigId: "cfg_a", assetKey: "mcp:a2", statusOverride: "retired", decidedByUserId: "user_a" })]);
		expect(auditActions()[0]).toEqual(expect.objectContaining({ action: "inventory.asset.lifecycle", metadata: expect.objectContaining({ lifecycleAction: "retire", previousState: "vanished", state: "retired" }) }));
	});

	it("refuses a change while the organization is closing", async () => {
		mocked(refuseWhenReadOnly).mockResolvedValueOnce(Response.json({ err: "read-only" }, { status: 423 }));
		expect((await Lifecycle.POST(post(JSON.stringify({ key: "mcp:a2", action: "retire" })))).status).toBe(423);
		expect(row("cfg_a", "mcp:a2").state).toBe("vanished");
	});
});

describe("/api/governance/inventory/lifecycle/settings", () => {
	it("reads the defaults for the caller's organization", async () => {
		asPermissions(role("viewer"));
		const { data } = await (await Settings.GET(get("/api/governance/inventory/lifecycle/settings"))).json();
		expect(data.settings).toEqual({ vanishGraceDays: 7, historyRetentionDays: 400 });
		expect(data.canManage).toBe(false);
	});

	it("answers 401, and 403 to a role without inventory.manage in the organization role, even when a project role grants it", async () => {
		asPermissions(null);
		expect((await Settings.PUT(putSettings(JSON.stringify({ vanishGraceDays: 14 })))).status).toBe(401);
		asPermissions(role("viewer"));
		expect((await Settings.PUT(putSettings(JSON.stringify({ vanishGraceDays: 14 })))).status).toBe(403);
		asPermissions(role("compliance"), role("viewer"));
		expect((await Settings.PUT(putSettings(JSON.stringify({ vanishGraceDays: 14 })))).status).toBe(403);
		expect(mockHolder.db.aiInventoryLifecycleSettings.rows).toEqual([]);
	});

	it("answers 400 for malformed JSON and values outside the bounds", async () => {
		for (const body of ["{nope", JSON.stringify({}), JSON.stringify({ vanishGraceDays: 0 }), JSON.stringify({ vanishGraceDays: 91 }), JSON.stringify({ historyRetentionDays: 20 }), JSON.stringify({ historyRetentionDays: "400" })]) {
			expect((await Settings.PUT(putSettings(body))).status).toBe(400);
		}
		expect(mockHolder.db.aiInventoryLifecycleSettings.rows).toEqual([]);
	});

	it("saves for the caller's own organization and audits the numbers", async () => {
		const response = await Settings.PUT(putSettings(JSON.stringify({ vanishGraceDays: 14, historyRetentionDays: 730, organisationId: "org_b" })));
		expect(response.status).toBe(200);
		expect(mockHolder.db.aiInventoryLifecycleSettings.rows).toEqual([expect.objectContaining({ organisationId: "org_a", vanishGraceDays: 14, historyRetentionDays: 730, updatedByUserId: "user_a" })]);
		expect(auditActions()[0]).toEqual(
			expect.objectContaining({ action: "inventory.lifecycle_settings.update", targetId: "org_a", metadata: { before: { vanishGraceDays: 7, historyRetentionDays: 400 }, after: { vanishGraceDays: 14, historyRetentionDays: 730 } } })
		);
	});
});

describe("GET /api/governance/inventory/history", () => {
	beforeEach(() => {
		const snaps = mockHolder.db.aiInventorySnapshot.rows;
		const entry = (k: string) => ({ k, t: "mcp_server", n: k, v: "", s: "unchanged", f: FP_BASE });
		snaps.push({ databaseConfigId: "cfg_a", day: new Date("2026-10-14T00:00:00Z"), assets: [entry("mcp:a1")], assetCount: 1, baseline: true, added: 0, changed: 0, removed: 0, stateChanges: 0 });
		snaps.push({ databaseConfigId: "cfg_a", day: new Date("2026-10-15T00:00:00Z"), assets: [entry("mcp:a1"), entry("mcp:a2")], assetCount: 2, baseline: false, added: 1, changed: 0, removed: 0, stateChanges: 0 });
		snaps.push({ databaseConfigId: "cfg_b", day: new Date("2026-10-15T00:00:00Z"), assets: [entry("mcp:b1")], assetCount: 1, baseline: true, added: 0, changed: 0, removed: 0, stateChanges: 0 });
		mockHolder.db.aiInventoryChange.rows.push({ databaseConfigId: "cfg_a", day: new Date("2026-10-15T00:00:00Z"), assetKey: "mcp:a2", assetType: "mcp_server", name: "a2", kind: "added", fromState: null, toState: "unchanged", fromFingerprint: null, toFingerprint: FP_BASE });
		mockHolder.db.aiInventoryChange.rows.push({ databaseConfigId: "cfg_b", day: new Date("2026-10-15T00:00:00Z"), assetKey: "mcp:b1", assetType: "mcp_server", name: "b1", kind: "added", fromState: null, toState: "unchanged", fromFingerprint: null, toFingerprint: FP_BASE });
	});

	it("lists the caller's own days, newest first, and one day's delta", async () => {
		asPermissions(role("viewer"));
		const list = await (await History.GET(get("/api/governance/inventory/history?databaseConfigId=cfg_b"))).json();
		expect(list.data.entries.map((e: { day: string }) => e.day)).toEqual(["2026-10-15", "2026-10-14"]);
		const day = await (await History.GET(get("/api/governance/inventory/history?day=2026-10-15"))).json();
		expect(day.data.changes).toEqual([expect.objectContaining({ assetKey: "mcp:a2", kind: "added", day: "2026-10-15" })]);
		expect(JSON.stringify(day)).not.toContain("mcp:b1");
		expect((await History.GET(get("/api/governance/inventory/history?day=2026-10-01"))).status).toBe(404);
	});

	it("answers 400 for a malformed day, cursor or limit, and 401/403 without access", async () => {
		for (const q of ["day=2026-13-01", "day=yesterday", "before=10/14/2026", "limit=0", "limit=401", "limit=abc"]) {
			expect((await History.GET(get(`/api/governance/inventory/history?${q}`))).status).toBe(400);
		}
		asPermissions(null);
		expect((await History.GET(get("/api/governance/inventory/history"))).status).toBe(401);
		asPermissions(["metrics.read"]);
		expect((await History.GET(get("/api/governance/inventory/history"))).status).toBe(403);
	});

	it("exports the inventory as of a day, and refuses a malformed day", async () => {
		const response = await Export.GET(get("/api/governance/inventory/export?format=csv&asOf=2026-10-16"));
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Disposition")).toBe('attachment; filename="shield360-ai-inventory_as-of_2026-10-15.csv"');
		const lines = (await response.text()).replace(/^﻿/, "").trim().split("\r\n");
		expect(lines).toEqual(["snapshot_day,asset_key,type,name,vendor,lifecycle_state,fingerprint", `2026-10-15,mcp:a1,mcp_server,mcp:a1,,unchanged,${FP_BASE}`, `2026-10-15,mcp:a2,mcp_server,mcp:a2,,unchanged,${FP_BASE}`]);
		expect((await Export.GET(get("/api/governance/inventory/export?format=csv&asOf=2026-02-30"))).status).toBe(400);
		expect((await Export.GET(get("/api/governance/inventory/export?format=csv&asOf=2026-01-01"))).status).toBe(404);
	});
});

describe("GET /api/governance/inventory with lifecycle", () => {
	it("carries each row's lifecycle state and the queue counts, filters by state, and refuses an unknown state", async () => {
		const { data } = await (await List.GET(get("/api/governance/inventory"))).json();
		expect(Object.fromEntries(data.assets.map((a: { key: string; lifecycle: string }) => [a.key, a.lifecycle]))).toEqual({ "mcp:a1": "changed", "mcp:a2": "vanished", "mcp:a3": "unchanged" });
		expect(data.lifecycleCounts).toEqual(expect.objectContaining({ changed: 1, vanished: 1, unchanged: 1, new: 0 }));
		const filtered = await (await List.GET(get("/api/governance/inventory?lifecycle=vanished"))).json();
		expect(filtered.data.assets.map((a: { key: string }) => a.key)).toEqual(["mcp:a2"]);
		expect((await List.GET(get("/api/governance/inventory?lifecycle=gone"))).status).toBe(400);
	});

	it("still lists the inventory when the lifecycle cannot be read", async () => {
		mockHolder.db.aiInventoryObservation.findMany = jest.fn(async () => {
			throw new Error("relation does not exist");
		});
		const { data } = await (await List.GET(get("/api/governance/inventory"))).json();
		expect(data.assets).toHaveLength(3);
		expect(data.lifecycleUnavailable).toBe(true);
	});
});
