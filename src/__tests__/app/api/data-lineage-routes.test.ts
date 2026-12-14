/**
 * @jest-environment node
 *
 * SHIELD: data lineage and the classification catalog's API. Reading lineage
 * and the catalog needs the data protection view permission; exporting
 * lineage needs the data protection export permission and is audited;
 * changing the catalog needs the permission to manage the data dictionary,
 * organisation-wide. The environment is the caller's own and the organisation
 * the one it belongs to — never a parameter or body field. Malformed JSON,
 * windows and keys are refused with 400. Exports carry identifiers,
 * classifications and counts only.
 */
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
jest.mock("@/lib/platform/data-lineage/sources", () => ({ getLineage: jest.fn() }));
jest.mock("@/lib/platform/data-lineage/catalog", () => ({
	readCatalog: jest.fn(async (_t: string, window: { start: Date; end: Date }, canManage: boolean) => ({
		window: { start: window.start.toISOString(), end: window.end.toISOString() },
		entries: [],
		summary: { entries: 0, owned: 0, seen: 0, seenUnowned: 0 },
		canManage,
		unavailable: [],
	})),
	saveClassification: jest.fn(async () => ({ changed: ["owner", "sensitivity"] })),
}));
jest.mock("@/lib/platform/collector/enforcement-store", () => ({ organisationIdOfConfig: jest.fn(async () => "org_a") }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), connectorDataCollector: jest.fn(), connectorReadDataCollector: jest.fn() }));

import * as Lineage from "@/app/api/data-gateway/lineage/route";
import * as Export from "@/app/api/data-gateway/lineage/export/route";
import * as Classifications from "@/app/api/data-gateway/classifications/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { writeAuditEvent } from "@/lib/audit/record";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { getLineage } from "@/lib/platform/data-lineage/sources";
import { readCatalog, saveClassification } from "@/lib/platform/data-lineage/catalog";
import { organisationIdOfConfig } from "@/lib/platform/collector/enforcement-store";
import { storeRequestTenant } from "@/lib/platform/vault/external/request";
import { buildReport, guardFlows } from "@/lib/platform/data-lineage/derive";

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
const any = (route: unknown) => route as any;
const url = (path: string) => `http://localhost${path}`;
const send = (method: string, path: string, body?: string) =>
	new Request(url(path), { method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body }) });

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

const report = () =>
	buildReport(
		guardFlows(
			[{ source: "extension", target: "prompt", client: "chatgpt", model: "", events: 4, allowed: 1, warned: 0, redacted: 2, blocked: 1, people: 2, first_seen: "2026-10-01 00:00:00", last_seen: "2026-10-02 00:00:00" }],
			[{ source: "extension", target: "prompt", client: "chatgpt", model: "", kind: "email", events: 4 }]
		),
		{ start: new Date("2026-09-14T00:00:00.000Z"), end: new Date("2026-10-14T00:00:00.000Z") },
		{},
		[]
	);

beforeEach(() => {
	jest.clearAllMocks();
	mocked(getLineage).mockImplementation(async () => report());
	mocked(storeRequestTenant).mockResolvedValue([null, "cfg_a"]);
	mocked(organisationIdOfConfig).mockResolvedValue("org_a");
});

describe("permissions", () => {
	it("refuse a role without the keys everything, and read nothing", async () => {
		as(["metrics.read", "data_gateway.read"]);
		expect((await any(Lineage).GET(send("GET", "/api/data-gateway/lineage"))).status).toBe(403);
		expect((await any(Export).GET(send("GET", "/api/data-gateway/lineage/export"))).status).toBe(403);
		expect((await any(Classifications).GET(send("GET", "/api/data-gateway/classifications"))).status).toBe(403);
		expect((await any(Classifications).PUT(send("PUT", "/api/data-gateway/classifications", '{"key":"pii"}'))).status).toBe(403);
		expect(getLineage).not.toHaveBeenCalled();
		expect(readCatalog).not.toHaveBeenCalled();
	});

	it("let the data protection view read lineage and the catalog, but not export or change it", async () => {
		as(["compliance.dataprotection.view"]);
		expect((await any(Lineage).GET(send("GET", "/api/data-gateway/lineage"))).status).toBe(200);
		const catalog = await any(Classifications).GET(send("GET", "/api/data-gateway/classifications"));
		expect(catalog.status).toBe(200);
		expect((await catalog.json()).data.canManage).toBe(false);
		expect((await any(Export).GET(send("GET", "/api/data-gateway/lineage/export"))).status).toBe(403);
		expect((await any(Classifications).PUT(send("PUT", "/api/data-gateway/classifications", '{"key":"pii"}'))).status).toBe(403);
		expect(saveClassification).not.toHaveBeenCalled();
	});

	it("refuse a catalog change granted only by a project role: the catalog is the organization's", async () => {
		as(["compliance.dataprotection.view", "data_gateway.manage"], ["compliance.dataprotection.view"]);
		expect((await any(Classifications).PUT(send("PUT", "/api/data-gateway/classifications", '{"key":"pii","owner":"DPO"}'))).status).toBe(403);
		expect(saveClassification).not.toHaveBeenCalled();
	});

	it("give administrators and compliance officers lineage, export and catalog changes, and auditors read-only lineage", () => {
		for (const key of ["admin", "compliance"]) {
			expect(role(key)).toEqual(expect.arrayContaining(["compliance.dataprotection.view", "compliance.dataprotection.export", "data_gateway.manage"]));
		}
		const auditor = SYSTEM_ROLES.find((r) => /auditor/i.test(r.key));
		if (auditor) expect(auditor.permissions).not.toContain("data_gateway.manage");
	});
});

describe("lineage", () => {
	beforeEach(() => as(["compliance.dataprotection.view", "compliance.dataprotection.export"]));

	it("reads the caller's own environment with the window and filters given; a tenant parameter changes nothing", async () => {
		const res = await any(Lineage).GET(send("GET", "/api/data-gateway/lineage?period=7d&classification=email&origin=guard&tenantId=cfg_b&databaseConfigId=cfg_b"));
		expect(res.status).toBe(200);
		expect(res.headers.get("Cache-Control")).toBe("no-store");
		const [tenant, window, filters] = mocked(getLineage).mock.calls[0];
		expect(tenant).toBe("cfg_a");
		expect(window.end.getTime() - window.start.getTime()).toBe(7 * 86_400_000);
		expect(filters).toEqual({ classification: "email", origin: "guard" });
	});

	it("reads another caller's environment only when their session resolves to it", async () => {
		mocked(storeRequestTenant).mockResolvedValueOnce([null, "cfg_b"]);
		await any(Lineage).GET(send("GET", "/api/data-gateway/lineage"));
		expect(mocked(getLineage).mock.calls[0][0]).toBe("cfg_b");
	});

	it("refuses a caller with no environment, and a malformed window", async () => {
		mocked(storeRequestTenant).mockResolvedValueOnce(["No database is selected.", undefined]);
		expect((await any(Lineage).GET(send("GET", "/api/data-gateway/lineage"))).status).toBe(401);
		expect((await any(Lineage).GET(send("GET", "/api/data-gateway/lineage?period=365d"))).status).toBe(400);
		expect((await any(Lineage).GET(send("GET", "/api/data-gateway/lineage?from=2026-10-02&to=2026-10-01"))).status).toBe(400);
		expect(getLineage).toHaveBeenCalledTimes(0);
	});
});

describe("export", () => {
	beforeEach(() => as(["compliance.dataprotection.view", "compliance.dataprotection.export"]));

	it("downloads CSV with the export cap, audited as an access with the filters", async () => {
		const res = await any(Export).GET(send("GET", "/api/data-gateway/lineage/export?format=csv&classification=email"));
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toContain("text/csv");
		expect(res.headers.get("Content-Disposition")).toMatch(/attachment; filename="shield360-data-lineage_\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.csv"/);
		const csv = await res.text();
		expect(csv).toContain("Recorded by,Source type,Source");
		expect(csv).toContain("guard,channel,extension/prompt,ai_tool,extension,ai_service,chatgpt,pii,email (4),4,0,2,1,0,2,1,0");
		expect(mocked(getLineage).mock.calls[0][3]).toBe(5000);
		const [event] = mocked(writeAuditEvent).mock.calls[0];
		expect(event).toMatchObject({ category: "access", action: "data_lineage.export", metadata: expect.objectContaining({ tenantId: "cfg_a", format: "csv", flows: 1, classification: "email" }) });
	});

	it("downloads JSON with the window, summary and flows, and nothing beyond identifiers and counts", async () => {
		const res = await any(Export).GET(send("GET", "/api/data-gateway/lineage/export?format=json"));
		expect(res.headers.get("Content-Type")).toContain("application/json");
		const body = JSON.parse(await res.text());
		expect(body).toMatchObject({ schemaVersion: 1, summary: { flows: 1 }, flows: [expect.objectContaining({ origin: "guard", kinds: { email: 4 } })] });
		expect(Object.keys(body.flows[0]).sort()).toEqual(["classes", "consumer", "destination", "events", "firstSeen", "id", "kinds", "lastSeen", "origin", "outcomes", "people", "rows", "source"]);
	});

	it("refuses an unknown format or window", async () => {
		expect((await any(Export).GET(send("GET", "/api/data-gateway/lineage/export?format=xml"))).status).toBe(400);
		expect((await any(Export).GET(send("GET", "/api/data-gateway/lineage/export?period=0d"))).status).toBe(400);
		expect(writeAuditEvent).not.toHaveBeenCalled();
	});
});

describe("catalog changes", () => {
	beforeEach(() => as(["compliance.dataprotection.view", "data_gateway.manage"]));

	it("refuse malformed JSON, a bad key and a bad sensitivity with 400, saving nothing", async () => {
		expect((await any(Classifications).PUT(send("PUT", "/api/data-gateway/classifications", "{not json"))).status).toBe(400);
		expect((await any(Classifications).PUT(send("PUT", "/api/data-gateway/classifications", '"pii"'))).status).toBe(400);
		expect((await any(Classifications).PUT(send("PUT", "/api/data-gateway/classifications", '{"key":"DROP TABLE"}'))).status).toBe(400);
		expect((await any(Classifications).PUT(send("PUT", "/api/data-gateway/classifications", '{"key":"pii","sensitivity":"secret"}'))).status).toBe(400);
		expect(saveClassification).not.toHaveBeenCalled();
	});

	it("save to the organization of the caller's environment, whatever the body names, and audit the fields changed without their values", async () => {
		const res = await any(Classifications).PUT(
			send("PUT", "/api/data-gateway/classifications", JSON.stringify({ key: "pii", owner: "Jane Privacy <jane@example.com>", sensitivity: "restricted", organisationId: "org_b", tenantId: "cfg_b" }))
		);
		expect(res.status).toBe(200);
		expect(organisationIdOfConfig).toHaveBeenCalledWith("cfg_a");
		expect(saveClassification).toHaveBeenCalledWith("org_a", "user_a", { key: "pii", owner: "Jane Privacy <jane@example.com>", sensitivity: "restricted" });
		const [event] = mocked(writeAuditEvent).mock.calls[0];
		expect(event).toMatchObject({ category: "change", action: "data_classification.update", targetId: "pii", metadata: expect.objectContaining({ changed: "owner,sensitivity" }) });
		expect(JSON.stringify(event)).not.toContain("jane@example.com");
	});

	it("refuse an environment in no organization", async () => {
		mocked(organisationIdOfConfig).mockResolvedValueOnce(null);
		expect((await any(Classifications).PUT(send("PUT", "/api/data-gateway/classifications", '{"key":"pii","owner":"x"}'))).status).toBe(409);
		expect(saveClassification).not.toHaveBeenCalled();
	});

	it("report canManage to someone who may change it", async () => {
		const res = await any(Classifications).GET(send("GET", "/api/data-gateway/classifications?period=7d"));
		expect((await res.json()).data.canManage).toBe(true);
		expect(mocked(readCatalog).mock.calls[0][0]).toBe("cfg_a");
	});
});
