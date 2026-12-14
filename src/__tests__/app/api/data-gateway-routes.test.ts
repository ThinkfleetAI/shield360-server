/**
 * @jest-environment node
 *
 * SHIELD: agent data gateway's API. Reading and try-it need
 * data_gateway.read; importing, tagging and authorizing need
 * data_gateway.manage (administrators and compliance officers; never a
 * Viewer). The environment is always the caller's own (never from the body),
 * try-it refuses another environment's agent, malformed JSON is a 400, and
 * changes are audited without values.
 */
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		agentIdentity: { findFirst: jest.fn(), findMany: jest.fn(async () => []) },
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
	organisationOfConfig: jest.fn(async () => "org_a"),
}));
jest.mock("@/lib/platform/vault/external/request", () => ({ storeRequestTenant: jest.fn(async () => [null, "cfg_a"]) }));
jest.mock("@/lib/platform/data-gateway/store", () => ({
	...jest.requireActual("@/lib/platform/data-gateway/store"),
	listDictionary: jest.fn(async () => []),
	listAuthorizations: jest.fn(async () => []),
	listAccess: jest.fn(async () => []),
	saveAuthorization: jest.fn(async (_t: string, _u: string, input: Record<string, unknown>) => ({ id: "a1", name: input.name, agentId: "agent_1", tables: [], purposes: [], clearClasses: [], maskedClasses: [], deniedFields: [], rowFilter: { table: "customers", column: "region", value: "SECRET-VALUE" }, maxRows: 10, aggregateOnly: false, enabled: true })),
	saveDictionaryTable: jest.fn(async () => ({ table: { id: "t1", tableName: "customers" }, changedColumns: ["email"] })),
	importTables: jest.fn(async () => [{ tableName: "customers", columns: [] }]),
	deleteAuthorization: jest.fn(async () => null),
}));
jest.mock("@/lib/platform/common", () => ({ connectorReadDataCollector: jest.fn(), dataCollector: jest.fn() }));
jest.mock("@/lib/platform/data-gateway/source", () => ({
	SourceReadError: class SourceReadError extends Error {},
	listSourceTables: jest.fn(async () => []),
	describeSourceTables: jest.fn(async () => [{ tableName: "customers", columns: [] }]),
}));
jest.mock("@/lib/platform/data-gateway/run", () => ({ runGovernedQuery: jest.fn(async () => ({ rows: [], receipt: { outcome: "ok" } })) }));

import prisma from "@/lib/prisma";
import * as Overview from "@/app/api/data-gateway/route";
import * as Dictionary from "@/app/api/data-gateway/dictionary/route";
import * as Source from "@/app/api/data-gateway/dictionary/source/route";
import * as Authorizations from "@/app/api/data-gateway/authorizations/route";
import * as Try from "@/app/api/data-gateway/try/route";
import * as Contract from "@/app/api/data-gateway/contract/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { writeAuditEvent } from "@/lib/audit/record";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { runGovernedQuery } from "@/lib/platform/data-gateway/run";
import { describeSourceTables, listSourceTables } from "@/lib/platform/data-gateway/source";
import { listDictionary, saveAuthorization } from "@/lib/platform/data-gateway/store";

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
const any = (route: unknown) => route as any;

function as(permissions: string[] | null) {
	mocked(currentPrincipal).mockResolvedValue(permissions ? { kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null);
}

const url = (path: string) => `http://localhost${path}`;
const send = (method: string, path: string, body?: string) =>
	new Request(url(path), { method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body }) });

beforeEach(() => {
	jest.clearAllMocks();
});

describe("permissions", () => {
	it("lets a Viewer-like role without the keys do nothing", async () => {
		as(["metrics.read"]);
		expect((await any(Overview).GET(send("GET", "/api/data-gateway"))).status).toBe(403);
		expect((await any(Try).POST(send("POST", "/api/data-gateway/try", "{}"))).status).toBe(403);
		expect((await any(Source).GET(send("GET", "/api/data-gateway/dictionary/source"))).status).toBe(403);
		expect(listSourceTables).not.toHaveBeenCalled();
	});

	it("lets data_gateway.read read and try, but not change or read the source schema", async () => {
		as(["data_gateway.read"]);
		const overview = await any(Overview).GET(send("GET", "/api/data-gateway"));
		expect(overview.status).toBe(200);
		expect((await overview.json()).data.canManage).toBe(false);
		expect(listDictionary).toHaveBeenCalledWith("cfg_a");
		expect((await any(Source).GET(send("GET", "/api/data-gateway/dictionary/source"))).status).toBe(403);
		expect((await any(Authorizations).POST(send("POST", "/api/data-gateway/authorizations", "{}"))).status).toBe(403);
		expect((await any(Dictionary).PUT(send("PUT", "/api/data-gateway/dictionary", "{}"))).status).toBe(403);
	});

	it("serves the data.query contract to data_gateway.read only", async () => {
		as(["metrics.read"]);
		expect((await any(Contract).GET(send("GET", "/api/data-gateway/contract"))).status).toBe(403);
		as(null);
		expect((await any(Contract).GET(send("GET", "/api/data-gateway/contract"))).status).toBe(401);
		as(["data_gateway.read"]);
		const res = await any(Contract).GET(send("GET", "/api/data-gateway/contract"));
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data).toEqual(expect.objectContaining({ tool: "data.query", contractVersion: 1, supportedVersions: [1] }));
		expect(data.schemas.request.required).toEqual(["table", "purpose"]);
	});

	it("gives administrators and compliance officers both keys", () => {
		for (const key of ["compliance"]) {
			expect(role(key)).toEqual(expect.arrayContaining(["data_gateway.read", "data_gateway.manage"]));
		}
		expect(role("admin")).toEqual(expect.arrayContaining(["data_gateway.read", "data_gateway.manage"]));
	});
});

describe("malformed input", () => {
	beforeEach(() => as(["data_gateway.read", "data_gateway.manage"]));

	it.each([
		["PUT", "/api/data-gateway/dictionary", () => any(Dictionary).PUT],
		["POST", "/api/data-gateway/dictionary/source", () => any(Source).POST],
		["POST", "/api/data-gateway/authorizations", () => any(Authorizations).POST],
		["POST", "/api/data-gateway/try", () => any(Try).POST],
	])("%s %s answers 400 to invalid JSON", async (method, path, handler) => {
		const res = await handler()(send(method, path, "{not json"));
		expect(res.status).toBe(400);
	});

	it("refuses an import naming anything but plain table names", async () => {
		const res = await any(Source).POST(send("POST", "/api/data-gateway/dictionary/source", JSON.stringify({ tables: ["customers; DROP TABLE x"] })));
		expect(res.status).toBe(400);
		expect(describeSourceTables).not.toHaveBeenCalled();
	});
});

describe("changes", () => {
	beforeEach(() => as(["data_gateway.read", "data_gateway.manage"]));

	it("imports into the caller's environment only and audits the table names", async () => {
		const res = await any(Source).POST(send("POST", "/api/data-gateway/dictionary/source", JSON.stringify({ tables: ["customers"], databaseConfigId: "cfg_b" })));
		expect(res.status).toBe(200);
		expect(describeSourceTables).toHaveBeenCalledWith("cfg_a", ["customers"]);
		expect(mocked(writeAuditEvent).mock.calls[0][0]).toEqual(expect.objectContaining({ action: "data_gateway.dictionary.import" }));
	});

	it("audits an authorization without its row filter value", async () => {
		const res = await any(Authorizations).POST(send("POST", "/api/data-gateway/authorizations", JSON.stringify({ name: "Support" })));
		expect(res.status).toBe(200);
		expect(mocked(saveAuthorization).mock.calls[0][0]).toBe("cfg_a");
		const event = mocked(writeAuditEvent).mock.calls[0][0];
		expect(event.action).toBe("data_gateway.authorization.create");
		expect(JSON.stringify(event)).not.toContain("SECRET-VALUE");
	});

	it("answers 404 deleting an authorization that is not this environment's", async () => {
		const res = await any(Authorizations).DELETE(send("DELETE", "/api/data-gateway/authorizations?id=auth_of_b"));
		expect(res.status).toBe(404);
	});
});

describe("try it", () => {
	beforeEach(() => as(["data_gateway.read"]));

	it("refuses another environment's (or a revoked) agent", async () => {
		mocked(prisma.agentIdentity.findFirst).mockResolvedValue(null);
		const res = await any(Try).POST(send("POST", "/api/data-gateway/try", JSON.stringify({ agentId: "agent_of_b", query: { table: "customers", purpose: "x" } })));
		expect(res.status).toBe(404);
		expect(mocked(prisma.agentIdentity.findFirst).mock.calls[0][0].where).toEqual({ id: "agent_of_b", databaseConfigId: "cfg_a", revokedAt: null });
		expect(runGovernedQuery).not.toHaveBeenCalled();
	});

	it("runs as the agent, on the try-it channel, as the signed-in person", async () => {
		mocked(prisma.agentIdentity.findFirst).mockResolvedValue({ id: "agent_1", name: "support-assistant" });
		const query = { table: "customers", purpose: "customer support" };
		const res = await any(Try).POST(send("POST", "/api/data-gateway/try", JSON.stringify({ agentId: "agent_1", query })));
		expect(res.status).toBe(200);
		expect(runGovernedQuery).toHaveBeenCalledWith({ tenantId: "cfg_a", agentId: "agent_1", agentName: "support-assistant", channel: "try_it", userId: "user_a" }, query);
	});

	it("needs an agent and a query", async () => {
		expect((await any(Try).POST(send("POST", "/api/data-gateway/try", JSON.stringify({ agentId: "agent_1" })))).status).toBe(400);
	});
});
