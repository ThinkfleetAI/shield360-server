/**
 * @jest-environment node
 *
 * SHIELD: agent data gateway — the access log's routes. Listing and a
 * record's detail need data_gateway.read; the export needs it and the
 * data-protection export permission. Everything is the caller's own
 * environment (never a query field): another environment's records are
 * neither listed, opened nor exported. Malformed filters are a 400. The
 * export is capped, audited with its filters and count, and carries names and
 * counts only.
 */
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
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/platform/vault/external/request", () => ({ storeRequestTenant: jest.fn(async () => [null, "cfg_a"]) }));

const { createDataGatewayDb, accessRecord } = require("../../fixtures/data-gateway-db");

import * as List from "@/app/api/data-gateway/access/route";
import * as Detail from "@/app/api/data-gateway/access/[id]/route";
import * as Export from "@/app/api/data-gateway/access/export/route";
import { recordAuditEvent } from "@/lib/audit/route";
import { LIMITS } from "@/lib/platform/data-gateway/types";
import { currentPrincipal } from "@/lib/rbac/permissions";

// The polyfilled Response lacks headers and text(); the routes need both.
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
const any = (route: unknown) => route as any;
const READ = "data_gateway.read";
const EXPORT = "compliance.dataprotection.export";

function as(permissions: string[]) {
	mocked(currentPrincipal).mockResolvedValue({ kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) });
}

const get = (path: string) => new Request(`http://localhost${path}`, { method: "GET" });
const list = (qs = "") => any(List).GET(get(`/api/data-gateway/access${qs}`), { params: {} });
const detail = (id: string) => any(Detail).GET(get(`/api/data-gateway/access/${id}`), { params: { id } });
const exported = (qs = "") => any(Export).GET(get(`/api/data-gateway/access/export${qs}`), { params: {} });

let ownIds: string[] = [];
let otherIds: string[] = [];

function seed(n: number, overrides: (i: number) => Record<string, unknown>) {
	const rows = Array.from({ length: n }, (_, i) => accessRecord(overrides(i)));
	mockHolder.db.dataAccessRecord.rows.push(...rows);
	return rows.map((r: { id: string }) => r.id);
}

beforeEach(() => {
	jest.clearAllMocks();
	mockHolder.db = createDataGatewayDb();
	// 30 records in the caller's environment, one a minute apart, alternating agents and outcomes.
	ownIds = seed(30, (i) => ({
		createdAt: new Date(Date.UTC(2026, 9, 1, 0, i)),
		principalId: i % 2 ? "agent_2" : "agent_1",
		principalName: i % 2 ? "Billing bot" : "Support bot",
		outcome: i % 3 === 0 ? "denied" : "ok",
		tableName: i % 5 === 0 ? "orders" : "customers",
	}));
	// Another environment's records, with the same agent ids and table names.
	otherIds = seed(5, () => ({ databaseConfigId: "cfg_b", principalName: "Support bot", purpose: "other tenant purpose", createdAt: new Date(Date.UTC(2026, 9, 2)) }));
	mockHolder.db.dataAuthorization.rows.push({ id: "auth_1", databaseConfigId: "cfg_a", name: "Support: customer service" });
	mockHolder.db.user.rows.push({ id: "user_try", email: "tester@acme.example", name: "Tester" });
});

describe("permissions", () => {
	it("refuses every access-log route without data_gateway.read", async () => {
		as(["metrics.read", EXPORT]);
		expect((await list()).status).toBe(403);
		expect((await detail(ownIds[0])).status).toBe(403);
		expect((await exported()).status).toBe(403);
		expect(mockHolder.db.dataAccessRecord.findMany).not.toHaveBeenCalled();
	});

	it("lets data_gateway.read list and open records but not export them", async () => {
		as([READ]);
		const res = await list();
		expect(res.status).toBe(200);
		expect((await res.json()).data.canExport).toBe(false);
		expect((await detail(ownIds[0])).status).toBe(200);
		expect((await exported()).status).toBe(403);
		expect(recordAuditEvent).not.toHaveBeenCalled();
	});

	it("exports with data_gateway.read and the data-protection export permission", async () => {
		as([READ, EXPORT]);
		expect((await (await list()).json()).data.canExport).toBe(true);
		expect((await exported()).status).toBe(200);
	});
});

describe("malformed input", () => {
	beforeEach(() => as([READ, EXPORT]));

	it.each([
		["?outcome=maybe"],
		["?table=customers;DROP%20TABLE%20x"],
		["?agent=agent%201%27"],
		["?from=yesterday"],
		["?from=2026-10-02T00:00:00Z&to=2026-10-01T00:00:00Z"],
		["?page=0"],
		["?page=-1"],
		["?pageSize=1000"],
		["?pageSize=ten"],
	])("answers 400 to %s", async (qs) => {
		expect((await list(qs)).status).toBe(400);
		expect((await exported(qs)).status).toBe(400);
	});

	it("refuses an export format it does not offer", async () => {
		expect((await exported("?format=xlsx")).status).toBe(400);
		expect(recordAuditEvent).not.toHaveBeenCalled();
	});

	it("refuses a record id that is not an id", async () => {
		expect((await detail("rec 1; drop")).status).toBe(400);
	});
});

describe("filters and pages", () => {
	beforeEach(() => as([READ]));

	it("pages newest first and counts the whole match", async () => {
		const body = (await (await list("?pageSize=10&page=3")).json()).data;
		expect(body.total).toBe(30);
		expect(body.records).toHaveLength(10);
		expect(body.page).toBe(3);
		// Newest first: page 3 holds the 10 oldest, minute 9 down to minute 0.
		expect(body.records[0].id).toBe(ownIds[9]);
		expect(body.records[9].id).toBe(ownIds[0]);
		expect(body.retentionDays).toBe(365);
	});

	it("filters by agent, table, outcome and period together", async () => {
		const qs = `?agent=agent_1&table=customers&outcome=denied&from=${encodeURIComponent("2026-10-01T00:05:00Z")}&to=${encodeURIComponent("2026-10-01T00:20:00Z")}`;
		const body = (await (await list(qs)).json()).data;
		const expected = Array.from({ length: 30 }, (_, i) => i).filter((i) => i % 2 === 0 && i % 5 !== 0 && i % 3 === 0 && i >= 5 && i <= 20);
		expect(body.records.map((r: { id: string }) => r.id).sort()).toEqual(expected.map((i) => ownIds[i]).sort());
		expect(body.total).toBe(expected.length);
	});

	it("offers this environment's agents and tables as filter choices", async () => {
		const body = (await (await list()).json()).data;
		expect(body.agents).toEqual([
			{ id: "agent_2", name: "Billing bot" },
			{ id: "agent_1", name: "Support bot" },
		]);
		expect(body.tables).toEqual(["customers", "orders"]);
	});
});

describe("isolation", () => {
	beforeEach(() => as([READ, EXPORT]));

	it("never lists another environment's records, even filtered to a shared agent id", async () => {
		const body = (await (await list("?agent=agent_1&pageSize=100")).json()).data;
		const ids = body.records.map((r: { id: string }) => r.id);
		expect(ids.some((id: string) => otherIds.includes(id))).toBe(false);
		expect(JSON.stringify(body)).not.toContain("other tenant purpose");
	});

	it("answers 404 for another environment's record", async () => {
		expect((await detail(otherIds[0])).status).toBe(404);
	});

	it("never exports another environment's records", async () => {
		const csv = await (await exported("?format=csv")).text();
		for (const id of otherIds) expect(csv).not.toContain(id);
		expect(csv.trim().split("\n")).toHaveLength(31);
	});
});

describe("detail", () => {
	beforeEach(() => as([READ]));

	it("shows the record with its authorization's name and the person who ran it", async () => {
		const [id] = seed(1, () => ({ channel: "try_it", userId: "user_try", createdAt: new Date(Date.UTC(2026, 9, 3)) }));
		const body = (await (await detail(id)).json()).data;
		expect(body).toMatchObject({ id, authorizationName: "Support: customer service", runBy: "tester@acme.example", fieldsMasked: ["email"], filterFields: ["region:eq"] });
	});

	it("says when the authorization has been removed since", async () => {
		const [id] = seed(1, () => ({ authorizationId: "auth_gone" }));
		const body = (await (await detail(id)).json()).data;
		expect(body).toMatchObject({ authorizationId: "auth_gone", authorizationName: null, runBy: null });
	});
});

describe("export", () => {
	beforeEach(() => as([READ, EXPORT]));

	it("is a CSV of names and counts only, safe to open in a spreadsheet", async () => {
		seed(1, () => ({ purpose: "=HYPERLINK(\"x\")", createdAt: new Date(Date.UTC(2026, 9, 5)) }));
		const res = await exported("?format=csv&outcome=ok");
		expect(res.headers.get("Content-Type")).toMatch(/text\/csv/);
		expect(res.headers.get("Content-Disposition")).toMatch(/attachment; filename="shield360-data-access_\d{4}-\d{2}-\d{2}\.csv"/);
		expect(res.headers.get("Cache-Control")).toBe("no-store");
		const [header, first] = (await res.text()).split("\n");
		expect(header).toBe(
			"id,created_at,agent_id,agent,channel,user_id,authorization_id,purpose,table,fields_clear,fields_masked,fields_denied,filter_fields,aggregate,row_count,outcome,reason,duration_ms"
		);
		expect(first).toContain(`"'=HYPERLINK(""x"")"`);
	});

	it("is audited with its filters and how many records it held", async () => {
		await exported("?format=json&agent=agent_1&outcome=denied");
		expect(recordAuditEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				action: "data_gateway.access.export",
				category: "access",
				targetType: "database_config",
				targetId: "cfg_a",
				metadata: expect.objectContaining({ tenantId: "cfg_a", format: "json", agentId: "agent_1", outcomeFilter: "denied", records: 5, truncated: false }),
			})
		);
	});

	it("as JSON states its filters and count", async () => {
		const body = JSON.parse(await (await exported("?format=json&table=orders")).text());
		expect(body).toMatchObject({ count: 6, truncated: false, filters: { table: "orders", agentId: null }, maxRecords: LIMITS.accessExportRecords });
		expect(Object.keys(body.records[0])).not.toEqual(expect.arrayContaining(["rows", "values", "result"]));
	});

	it("stops at the cap and says so", async () => {
		seed(LIMITS.accessExportRecords, (i) => ({ createdAt: new Date(Date.UTC(2026, 8, 1) + i * 1000) }));
		const res = await exported("?format=json");
		expect(res.headers.get("X-Shield360-Truncated")).toBe("true");
		const body = JSON.parse(await res.text());
		expect(body.count).toBe(LIMITS.accessExportRecords);
		expect(body.truncated).toBe(true);
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ records: LIMITS.accessExportRecords, truncated: true }) }));
	});
});
