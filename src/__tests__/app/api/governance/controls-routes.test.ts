/**
 * @jest-environment node
 *
 * The control status API: who may read and export it; that it always reads
 * the caller's own database config, whatever the query names; that unknown
 * values are refused; and that the export is recorded as data access.
 */
// The history the export carries: nothing recorded yet.
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { controlStatusSnapshot: { findMany: async () => [], findFirst: async () => null } } }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
// The data-source check has its own tests; here the tenant comes from the resolver below.
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/platform/governance/controls/sources", () => ({ readControlEvidence: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as List from "@/app/api/governance/controls/route";
import * as Export from "@/app/api/governance/controls/export/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { writeAuditEvent } from "@/lib/audit/record";
import { readControlEvidence } from "@/lib/platform/governance/controls/sources";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { goodEvidence } from "../../../../../test-support/controls-evidence";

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

/** Each tenant's evidence: org A's environment has no audit records, org B's has plenty. */
const EVIDENCE: Record<string, ReturnType<typeof goodEvidence>> = {
	cfg_a: { ...goodEvidence(), audit: { records: 0 } },
	cfg_b: { ...goodEvidence(), audit: { records: 999 } },
};

const get = (path: string) => new Request(`http://localhost${path}`, { method: "GET" });
const auditActions = () => mocked(writeAuditEvent).mock.calls.map(([event]) => event);

beforeEach(() => {
	jest.clearAllMocks();
	asPermissions(["*"]);
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	mocked(readControlEvidence).mockImplementation(async (tenantId: string) => ({ evidence: EVIDENCE[tenantId], unavailable: [] }));
});

const auditCheck = (controls: { controlId: string; checks: { id: string; counts: Record<string, number> }[] }[]) =>
	controls.find((c) => c.controlId === "Art.12")!.checks.find((c) => c.id === "audit.active")!;

describe("GET /api/governance/controls", () => {
	it("answers 401 to a caller who is not signed in and 403 to a role without compliance.read", async () => {
		asPermissions(null);
		expect((await List.GET(get("/api/governance/controls"))).status).toBe(401);
		asPermissions(role("member"));
		expect(role("member")).not.toContain("compliance.read");
		expect((await List.GET(get("/api/governance/controls"))).status).toBe(403);
		expect(readControlEvidence).not.toHaveBeenCalled();
	});

	it("lets the compliance, analyst and viewer roles read it", async () => {
		for (const key of ["compliance", "analyst", "viewer"]) {
			asPermissions(role(key));
			expect((await List.GET(get("/api/governance/controls"))).status).toBe(200);
		}
	});

	it("returns every framework's counts and the selected framework's controls", async () => {
		const response = await List.GET(get("/api/governance/controls?framework=eu_ai_act&period=7d"));
		expect(response.status).toBe(200);
		const { data } = await response.json();
		expect(readControlEvidence).toHaveBeenCalledWith("cfg_a", "7d", expect.any(Date));
		expect(data.framework.id).toBe("eu_ai_act");
		expect(data.period.id).toBe("7d");
		expect(data.frameworks.map((f: { id: string }) => f.id)).toEqual(expect.arrayContaining(["eu_ai_act", "nist_ai_rmf", "owasp_asi", "iso_42001"]));
		expect(auditCheck(data.framework.controls).counts).toEqual({ records: 0 });
		expect(data.disclaimer).toEqual(expect.any(String));
	});

	it("reads the caller's own environment, whatever the query names", async () => {
		const response = await List.GET(get("/api/governance/controls?framework=eu_ai_act&databaseConfigId=cfg_b&tenantId=cfg_b"));
		expect(response.status).toBe(200);
		expect(readControlEvidence).toHaveBeenCalledTimes(1);
		expect(mocked(readControlEvidence).mock.calls[0][0]).toBe("cfg_a");
		expect(auditCheck((await response.json()).data.framework.controls).counts).toEqual({ records: 0 });
		// Another organisation's session reads its own.
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_b"]);
		const other = await (await List.GET(get("/api/governance/controls?framework=eu_ai_act"))).json();
		expect(auditCheck(other.data.framework.controls).counts).toEqual({ records: 999 });
	});

	it("refuses an unknown framework or period", async () => {
		for (const bad of ["framework=sox", "period=1y", "period=", "framework=eu_ai_act&period=30"]) {
			const response = await List.GET(get(`/api/governance/controls?${bad}`));
			if (bad === "period=") {
				expect(response.status).toBe(200);
				continue;
			}
			expect(response.status).toBe(400);
		}
		expect(mocked(readControlEvidence).mock.calls.length).toBe(1);
	});

	it("refuses a caller who resolves to no database config", async () => {
		mocked(resolveCollectorTenant).mockResolvedValue(["No database configuration is selected.", null]);
		expect((await List.GET(get("/api/governance/controls"))).status).toBe(403);
		expect(readControlEvidence).not.toHaveBeenCalled();
	});

	it("answers 500 without detail when the evidence cannot be assembled", async () => {
		mocked(readControlEvidence).mockRejectedValue(new Error("secret internals"));
		const response = await List.GET(get("/api/governance/controls"));
		expect(response.status).toBe(500);
		expect(JSON.stringify(await response.json())).not.toContain("secret internals");
	});
});

describe("GET /api/governance/controls/export", () => {
	it("downloads every framework as JSON and records the access", async () => {
		const response = await Export.GET(get("/api/governance/controls/export?format=json&period=90d"));
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toContain("application/json");
		expect(response.headers.get("Content-Disposition")).toMatch(/attachment; filename="shield360-controls_90d_\d{4}-\d{2}-\d{2}\.json"/);
		const body = JSON.parse(await response.text());
		expect(body.environment).toEqual({ databaseConfigId: "cfg_a" });
		expect(body.frameworks.length).toBeGreaterThanOrEqual(4);
		expect(body.schemaVersion).toBe(1);
		expect(auditActions()).toEqual([expect.objectContaining({ category: "access", action: "governance.controls.export", status: 200 })]);
	});

	it("exports one framework when asked, for the caller's own environment only", async () => {
		const response = await Export.GET(get("/api/governance/controls/export?framework=iso_42001&databaseConfigId=cfg_b"));
		const body = JSON.parse(await response.text());
		expect(body.frameworks.map((f: { id: string }) => f.id)).toEqual(["iso_42001"]);
		expect(body.environment).toEqual({ databaseConfigId: "cfg_a" });
		expect(mocked(readControlEvidence).mock.calls[0][0]).toBe("cfg_a");
	});

	it("refuses an unknown format or value, and a role without compliance.read, and records the refusal", async () => {
		expect((await Export.GET(get("/api/governance/controls/export?format=pdf"))).status).toBe(400);
		expect((await Export.GET(get("/api/governance/controls/export?format=json&framework=sox"))).status).toBe(400);
		asPermissions(role("member"));
		expect((await Export.GET(get("/api/governance/controls/export?format=json"))).status).toBe(403);
		expect(readControlEvidence).not.toHaveBeenCalled();
		expect(auditActions().map((e) => e.status)).toEqual([400, 400, 403]);
	});
});
