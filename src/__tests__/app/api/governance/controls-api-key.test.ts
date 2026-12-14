/**
 * @jest-environment node
 *
 * The control status API with a project API key, as an auditor's script calls
 * it: the middleware lets the key reach both routes, the routes check
 * compliance.read for the key's creator, and the tenant is the database
 * config the key is bound to, whatever the query names.
 */
// The history the export carries: nothing recorded yet.
const mockHistory = { findMany: jest.fn(async (_args: unknown) => []), findFirst: jest.fn(async (_args: unknown) => null) };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return { controlStatusSnapshot: mockHistory };
	},
}));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
// The real tenant resolution, with the key lookup and the session stubbed.
jest.mock("@/lib/platform/api-keys", () => ({ getAPIKeyInfo: jest.fn(async () => [null, { createdByUserId: "user_key_owner", databaseConfigId: "cfg_b" }]) }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => null) }));
jest.mock("@/lib/db-config", () => ({ getDBConfigByUser: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "api_key", actorId: "key_1", organisationId: "org_b" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/platform/governance/controls/sources", () => ({ readControlEvidence: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as List from "@/app/api/governance/controls/route";
import * as Export from "@/app/api/governance/controls/export/route";
import * as History from "@/app/api/governance/controls/history/route";
import { historyRangeForPeriod } from "@/lib/platform/governance/controls/history-model";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { readControlEvidence } from "@/lib/platform/governance/controls/sources";
import { writeAuditEvent } from "@/lib/audit/record";
import { ALLOWED_SHIELD360_ROUTES_WITH_TOKEN, ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN } from "@/constants/route";
import { MIDDLEWARE_DATABASE_CONFIG_HEADER } from "@/constants/shield360-context";
import { goodEvidence } from "../../../../../test-support/controls-evidence";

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
const asKey = (permissions: string[]) =>
	mocked(currentPrincipal).mockResolvedValue({ kind: "api_key", userId: "user_key_owner", organisationId: "org_b", permissions: new Set(permissions) });

/** A request as the middleware passes it on: the verified key, and the config it is bound to. */
const keyed = (path: string, boundTo = "cfg_b") =>
	new Request(`http://localhost${path}`, {
		method: "GET",
		headers: { Authorization: "Bearer s360_test_key", [MIDDLEWARE_DATABASE_CONFIG_HEADER]: boundTo },
	});

beforeEach(() => {
	jest.clearAllMocks();
	asKey(["compliance.read"]);
	mocked(readControlEvidence).mockImplementation(async () => ({ evidence: goodEvidence(), unavailable: [] }));
});

it("lets an API key reach both routes through the middleware", () => {
	const reachable = (path: string) => ALLOWED_SHIELD360_ROUTES_WITH_TOKEN.includes(path) || ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN.some((p) => path.startsWith(p));
	expect(reachable("/api/governance/controls")).toBe(true);
	expect(reachable("/api/governance/controls/export")).toBe(true);
	expect(reachable("/api/governance/controls/history")).toBe(true);
	// The daily job is cron-only, never a key's.
	expect(reachable("/api/governance/controls/history/cron")).toBe(false);
});

it("reads the key's own environment", async () => {
	const response = await List.GET(keyed("/api/governance/controls?framework=iso_42001"));
	expect(response.status).toBe(200);
	expect(mocked(readControlEvidence).mock.calls[0][0]).toBe("cfg_b");
	expect((await response.json()).data.framework.id).toBe("iso_42001");
});

it("uses the key's environment even when the query names another", async () => {
	await List.GET(keyed("/api/governance/controls?databaseConfigId=cfg_a&tenantId=cfg_a"));
	const response = await Export.GET(keyed("/api/governance/controls/export?format=json&databaseConfigId=cfg_a"));
	expect(response.status).toBe(200);
	expect(mocked(readControlEvidence).mock.calls.map(([tenant]) => tenant)).toEqual(["cfg_b", "cfg_b"]);
	expect(JSON.parse(await response.text()).environment).toEqual({ databaseConfigId: "cfg_b" });
	expect(mocked(writeAuditEvent).mock.calls.map(([e]) => e)).toEqual([expect.objectContaining({ action: "governance.controls.export", status: 200 })]);
});

it("reads the history of the key's own environment, whatever the query names", async () => {
	const { from, to } = historyRangeForPeriod("30d");
	const response = await History.GET(keyed(`/api/governance/controls/history?framework=iso_42001&from=${from}&to=${to}&databaseConfigId=cfg_a`));
	expect(response.status).toBe(200);
	expect(mockHistory.findMany.mock.calls.map(([args]) => (args as { where: { databaseConfigId: string } }).where.databaseConfigId)).toEqual(["cfg_b"]);
	asKey(["inventory.read"]);
	expect((await History.GET(keyed(`/api/governance/controls/history?framework=iso_42001&from=${from}&to=${to}`))).status).toBe(403);
});

it("refuses a key whose creator may not read the compliance overview", async () => {
	asKey(["inventory.read", "metrics.read"]);
	expect((await List.GET(keyed("/api/governance/controls"))).status).toBe(403);
	expect((await Export.GET(keyed("/api/governance/controls/export?format=json"))).status).toBe(403);
	expect(readControlEvidence).not.toHaveBeenCalled();
});

it("refuses a key bound to a malformed config id", async () => {
	expect((await List.GET(keyed("/api/governance/controls", "cfg b; DROP"))).status).toBe(401);
	expect(readControlEvidence).not.toHaveBeenCalled();
});
