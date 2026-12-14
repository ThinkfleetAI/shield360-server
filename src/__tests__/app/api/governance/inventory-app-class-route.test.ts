/**
 * @jest-environment node
 *
 * SHIELD: a reviewer's classification of an app, overriding the AI catalogue
 * for their own environment only: who may set and reset it, that it is
 * audited with what the catalogue said, that another environment's reads and
 * catalogue are untouched, and that malformed input is refused with 400.
 */
const { createAnalystDb } = require("../../../fixtures/analyst-db");

const mockHolder: { db: any; tenant: string } = { db: null, tenant: "cfg_a" };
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
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/collector/session", () => ({
	requireCollectorSession: jest.fn(async () => [null, { userId: "user_a", databaseConfigId: mockHolder.tenant }]),
}));

import * as Route from "@/app/api/governance/inventory/app-class/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { writeAuditEvent } from "@/lib/audit/record";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { catalogOverrides } from "@/lib/platform/analyst/classify/overrides";
import { classifyInstalledApp } from "@/lib/platform/collector/app-class";
import { buildDeviceAiCatalog } from "@/lib/platform/collector/device-catalog";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const req = (method: string, body?: string) => new Request("http://localhost/api/governance/inventory/app-class", { method, headers: { "Content-Type": "application/json" }, ...(body !== undefined ? { body } : {}) });
const as = (permissions: string[]) =>
	mocked(currentPrincipal).mockResolvedValue({ kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) });
const grammarly = { kind: "installed_app", identifier: "com.grammarly.ProjectLlama", name: "Grammarly" };

beforeEach(() => {
	jest.clearAllMocks();
	mockHolder.db = createAnalystDb();
	mockHolder.tenant = "cfg_a";
	mockHolder.db.databaseConfig.rows.push(
		{ id: "cfg_a", projectId: "proj_a", environment: "production", name: "db_a", createdAt: new Date(), project: { id: "proj_a", name: "A", organisationId: "org_a", isDefault: true } },
		{ id: "cfg_b", projectId: "proj_b", environment: "production", name: "db_b", createdAt: new Date(), project: { id: "proj_b", name: "B", organisationId: "org_b", isDefault: true } }
	);
});

describe("overriding the catalog's class of an app", () => {
	it("makes a cataloged app with AI built in an AI tool, in this environment only, audited with what the catalog said", async () => {
		as(role("admin"));
		const response = await Route.POST(req("POST", JSON.stringify({ identifiers: ["com.grammarly.ProjectLlama", "Grammarly.Desktop.exe"], class: "ai_tool" })));
		expect(response.status).toBe(200);
		const { data } = await response.json();
		expect(data.overrides).toEqual([
			expect.objectContaining({ kind: "installed_app", name: "com.grammarly.projectllama", class: "ai_tool", catalogClass: "ai_built_in" }),
			expect.objectContaining({ kind: "installed_app", name: "grammarly.desktop.exe", class: "ai_tool", catalogClass: "ai_built_in" }),
		]);
		expect(mockHolder.db.analystCatalogEntry.rows.every((r: any) => r.databaseConfigId === "cfg_a" && r.organisationId === "org_a" && r.findingId === null)).toBe(true);
		expect(mocked(writeAuditEvent).mock.calls.map(([e]) => e)).toEqual([
			expect.objectContaining({ action: "inventory.app_class.set", metadata: expect.objectContaining({ tenantId: "cfg_a", class: "ai_tool", catalogClass: "ai_built_in" }) }),
			expect.objectContaining({ action: "inventory.app_class.set" }),
		]);
		// This environment classifies it as an AI tool; another still as the catalogue does.
		expect(classifyInstalledApp(grammarly, await catalogOverrides("cfg_a"))).toMatchObject({ class: "ai_tool", source: "admin" });
		expect(classifyInstalledApp(grammarly, await catalogOverrides("cfg_b"))).toMatchObject({ class: "ai_built_in", source: "catalog" });
		const b = buildDeviceAiCatalog({ additions: await catalogOverrides("cfg_b"), endpoints: [] });
		expect(b.builtInApps.some((a) => a.name === "Grammarly Desktop")).toBe(true);
		// And the other environment's own list is empty.
		mockHolder.tenant = "cfg_b";
		const other = await (await Route.GET(req("GET"))).json();
		expect(other.data.overrides).toEqual([]);
	});

	it("marks a cataloged AI tool not AI by name, and resets it to the catalog's class", async () => {
		as(role("admin"));
		expect((await Route.POST(req("POST", JSON.stringify({ name: "ChatGPT", class: "not_ai" })))).status).toBe(200);
		expect((await catalogOverrides("cfg_a")).notAiApps).toEqual({ ChatGPT: true });
		expect(classifyInstalledApp({ kind: "installed_app", identifier: "com.openai.chat", name: "ChatGPT" }, await catalogOverrides("cfg_a"))).toMatchObject({ class: "not_ai", source: "admin" });
		const reset = await Route.DELETE(req("DELETE", JSON.stringify({ name: "ChatGPT" })));
		expect(reset.status).toBe(200);
		expect(mocked(writeAuditEvent).mock.calls.at(-1)?.[0]).toMatchObject({ action: "inventory.app_class.clear", metadata: expect.objectContaining({ previousStatus: "rejected" }) });
		expect(classifyInstalledApp({ kind: "installed_app", identifier: "com.openai.chat", name: "ChatGPT" }, await catalogOverrides("cfg_a"))).toMatchObject({ class: "ai_tool", source: "catalog" });
		expect((await Route.DELETE(req("DELETE", JSON.stringify({ name: "ChatGPT" })))).status).toBe(404);
	});

	it("cannot reach another environment's classification", async () => {
		as(role("admin"));
		mockHolder.tenant = "cfg_b";
		await Route.POST(req("POST", JSON.stringify({ identifiers: ["notion.id"], class: "not_ai" })));
		mockHolder.tenant = "cfg_a";
		expect((await Route.DELETE(req("DELETE", JSON.stringify({ identifiers: ["notion.id"] })))).status).toBe(404);
		expect(mockHolder.db.analystCatalogEntry.rows).toEqual([expect.objectContaining({ databaseConfigId: "cfg_b", name: "notion.id", status: "rejected" })]);
		expect((await catalogOverrides("cfg_a")).installed).toEqual({});
	});

	it("needs inventory.manage to change, inventory.read to list", async () => {
		as(role("viewer"));
		expect((await Route.POST(req("POST", JSON.stringify({ name: "Slack", class: "ai_tool" })))).status).toBe(403);
		expect((await Route.DELETE(req("DELETE", JSON.stringify({ name: "Slack" })))).status).toBe(403);
		expect(mockHolder.db.analystCatalogEntry.rows).toHaveLength(0);
		as([]);
		expect((await Route.GET(req("GET"))).status).toBe(403);
	});

	it("refuses malformed JSON, unknown fields, both or neither target, and bad values", async () => {
		as(role("admin"));
		for (const body of [
			"{oops",
			JSON.stringify({ name: "Slack" }),
			JSON.stringify({ name: "Slack", class: "maybe" }),
			JSON.stringify({ name: "Slack", identifiers: ["x"], class: "ai_tool" }),
			JSON.stringify({ class: "ai_tool" }),
			JSON.stringify({ identifiers: [], class: "ai_tool" }),
			JSON.stringify({ identifiers: ["a/b"], class: "ai_tool" }),
			JSON.stringify({ name: "Slack", class: "ai_tool", databaseConfigId: "cfg_b" }),
			JSON.stringify({ name: "Slack", class: "ai_tool", vendor: "<script>" }),
		]) {
			expect((await Route.POST(req("POST", body))).status).toBe(400);
		}
		expect((await Route.DELETE(req("DELETE", "{oops"))).status).toBe(400);
		expect((await Route.DELETE(req("DELETE", JSON.stringify({ name: "Slack", class: "x" })))).status).toBe(400);
		expect(mockHolder.db.analystCatalogEntry.rows).toHaveLength(0);
	});
});
