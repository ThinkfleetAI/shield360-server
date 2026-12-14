/**
 * @jest-environment node
 *
 * SHIELD: adoption & ROI and the organisation's provenance setting — who may
 * read and change them; that the organisation and database config are the
 * caller's own whatever the request says (a config in another organisation is
 * refused); that malformed JSON and unknown fields are refused with 400; that
 * every change is audited with what changed; and that exports validate their
 * period and format and are recorded as data access.
 */
const mockDb = {
	databaseConfig: { findUnique: jest.fn() },
	provenanceSetting: { findUnique: jest.fn(), upsert: jest.fn() },
	adoptionRoiSettings: { findUnique: jest.fn(), upsert: jest.fn() },
};
jest.mock("@/lib/prisma", () => ({ __esModule: true, get default() { return mockDb; } }));
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/platform/retention/store", () => ({ resetContentPolicyCache: jest.fn(), contentPolicyFor: jest.fn() }));
jest.mock("@/lib/platform/adoption/read", () => ({ adoptionReport: jest.fn() }));
jest.mock("@/lib/platform/governance/evidence-package/report-pdf", () => ({
	ReportPdfTooLargeError: class extends Error {},
	renderReportPdf: jest.fn(async () => new Uint8Array([37, 80, 68, 70])),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(async () => ({ data: [] })), connectorDataCollector: jest.fn(async () => ({ data: [] })), dataCollector: jest.fn() }));

import * as Provenance from "@/app/api/organisation/provenance/route";
import * as Assumptions from "@/app/api/adoption/assumptions/route";
import * as Summary from "@/app/api/adoption/summary/route";
import * as Export from "@/app/api/adoption/export/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { writeAuditEvent } from "@/lib/audit/record";
import { resetContentPolicyCache } from "@/lib/platform/retention/store";
import { adoptionReport } from "@/lib/platform/adoption/read";
import { composeAdoption } from "@/lib/platform/adoption/compose";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";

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
const url = (path: string) => `http://localhost${path}`;
const get = (path: string) => new Request(url(path), { method: "GET" });
const send = (method: string, path: string, body: string) => new Request(url(path), { method, headers: { "Content-Type": "application/json" }, body });
const audits = () => mocked(writeAuditEvent).mock.calls.map(([event]) => event);

function as(permissions: string[] | null) {
	mocked(currentPrincipal).mockResolvedValue(
		permissions ? { kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null
	);
}

const CONFIGS: Record<string, { projectId: string; project: { organisationId: string } }> = {
	cfg_a: { projectId: "proj_a", project: { organisationId: "org_a" } },
	cfg_b: { projectId: "proj_b", project: { organisationId: "org_b" } },
};

const EMPTY_REPORT = composeAdoption({
	window: { start: new Date("2026-10-01T00:00:00Z"), end: new Date("2026-10-07T23:59:59Z") },
	usage: [],
	appStats: [],
	overall: { wau: 0, mau: 0, previous: 0 },
	daily: [],
	dailyOverall: [],
	actions: [],
	subscriptions: [],
	directory: new Map(),
	notInDirectory: "Not in the directory",
	ledger: { total: 0, estimated: 0, currency: "USD", byDepartment: [], parts: [] },
	assumptions: { minutesPerAction: {}, updatedAt: null },
	hourlyRate: 0,
	recording: true,
});

beforeEach(() => {
	jest.clearAllMocks();
	delete process.env.PROVENANCE_ENABLED;
	mockDb.databaseConfig.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => (CONFIGS[where.id] ? { ...CONFIGS[where.id], environment: "production", project: { ...CONFIGS[where.id].project, name: "Main" } } : null));
	mockDb.provenanceSetting.findUnique.mockResolvedValue({ enabled: null, updatedAt: null });
	mockDb.provenanceSetting.upsert.mockImplementation(async ({ create }: { create: { enabled: boolean } }) => ({ enabled: create.enabled, updatedAt: new Date() }));
	mockDb.adoptionRoiSettings.findUnique.mockResolvedValue(null);
	mockDb.adoptionRoiSettings.upsert.mockImplementation(async ({ create }: { create: { minutesPerAction: unknown } }) => ({ minutesPerAction: create.minutesPerAction, updatedAt: new Date(), updatedByUserId: "user_a" }));
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	mocked(adoptionReport).mockResolvedValue(EMPTY_REPORT);
});

describe("organization provenance setting", () => {
	it("is read by anyone in the organization; an organization that predates it is prompted to turn it on", async () => {
		as(role("viewer"));
		const response = await Provenance.GET(get("/api/organisation/provenance"));
		expect(response.status).toBe(200);
		const { data } = await response.json();
		expect(data).toMatchObject({ enabled: false, source: "legacy", suggestEnable: true, canEdit: false, deploymentOff: false });
		expect(mockDb.provenanceSetting.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { organisationId: "org_a" } }));
	});

	it("records by default for an organization with no row", async () => {
		as(role("viewer"));
		mockDb.provenanceSetting.findUnique.mockResolvedValue(null);
		const { data } = await (await Provenance.GET(get("/api/organisation/provenance"))).json();
		expect(data).toMatchObject({ enabled: true, source: "default", suggestEnable: false });
	});

	it("is changed only with data_retention.manage, for the caller's own organization, and audited", async () => {
		as(role("viewer"));
		expect((await Provenance.PUT(send("PUT", "/api/organisation/provenance", JSON.stringify({ enabled: true })))).status).toBe(403);
		expect(mockDb.provenanceSetting.upsert).not.toHaveBeenCalled();

		as(role("admin"));
		const response = await Provenance.PUT(send("PUT", "/api/organisation/provenance", JSON.stringify({ enabled: true, organisationId: "org_b" })));
		expect(response.status).toBe(200);
		expect((await response.json()).data).toMatchObject({ enabled: true, source: "organisation", canEdit: true });
		expect(mockDb.provenanceSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { organisationId: "org_a" } }));
		expect(resetContentPolicyCache).toHaveBeenCalled();
		expect(audits()).toEqual([
			expect.objectContaining({
				action: "provenance.setting.update",
				targetId: "org_a",
				metadata: expect.objectContaining({ before: { enabled: false, source: "legacy" }, after: { enabled: true, source: "organisation" } }),
			}),
		]);
	});

	it("refuses malformed JSON and anything but a boolean with 400", async () => {
		as(role("admin"));
		expect((await Provenance.PUT(send("PUT", "/api/organisation/provenance", "{not json"))).status).toBe(400);
		expect((await Provenance.PUT(send("PUT", "/api/organisation/provenance", JSON.stringify({ enabled: "yes" })))).status).toBe(400);
		expect((await Provenance.PUT(send("PUT", "/api/organisation/provenance", JSON.stringify([true])))).status).toBe(400);
		expect(mockDb.provenanceSetting.upsert).not.toHaveBeenCalled();
	});

	it("says when the deployment has switched it off for everyone, whatever was chosen", async () => {
		as(role("admin"));
		process.env.PROVENANCE_ENABLED = "false";
		mockDb.provenanceSetting.findUnique.mockResolvedValue({ enabled: true, updatedAt: new Date() });
		const { data } = await (await Provenance.GET(get("/api/organisation/provenance"))).json();
		expect(data).toMatchObject({ enabled: false, source: "deployment_off", deploymentOff: true, chosen: true });
	});
});

describe("ROI assumptions", () => {
	it("are read with costs.read and changed only with costs.manage", async () => {
		as(role("viewer"));
		const read = await Assumptions.GET(get("/api/adoption/assumptions"));
		expect(read.status).toBe(200);
		expect((await read.json()).data).toMatchObject({ minutesPerAction: {}, canEdit: false });
		expect((await Assumptions.PUT(send("PUT", "/api/adoption/assumptions", JSON.stringify({ minutesPerAction: { file_edit: 3 } })))).status).toBe(403);
		expect(mockDb.adoptionRoiSettings.upsert).not.toHaveBeenCalled();
	});

	it("save for the caller's own organization and audit which kinds changed, from what to what", async () => {
		as(role("admin"));
		const response = await Assumptions.PUT(send("PUT", "/api/adoption/assumptions", JSON.stringify({ minutesPerAction: { file_edit: 3, ai_response: 1.5, shell: 0 }, organisationId: "org_b" })));
		expect(response.status).toBe(200);
		expect((await response.json()).data.minutesPerAction).toEqual({ file_edit: 3, ai_response: 1.5 });
		expect(mockDb.adoptionRoiSettings.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { organisationId: "org_a" } }));
		expect(audits()).toEqual([
			expect.objectContaining({
				action: "adoption.assumptions.update",
				targetId: "org_a",
				metadata: { changed: ["ai_response", "file_edit"], before: { ai_response: 0, file_edit: 0 }, after: { ai_response: 1.5, file_edit: 3 } },
			}),
		]);
	});

	it("refuse malformed JSON, unknown kinds and out-of-range minutes with 400", async () => {
		as(role("admin"));
		for (const body of ["{oops", JSON.stringify({}), JSON.stringify({ minutesPerAction: { prompt_text: 2 } }), JSON.stringify({ minutesPerAction: { shell: 9999 } }), JSON.stringify({ minutesPerAction: { shell: "2" } })]) {
			expect((await Assumptions.PUT(send("PUT", "/api/adoption/assumptions", body))).status).toBe(400);
		}
		expect(mockDb.adoptionRoiSettings.upsert).not.toHaveBeenCalled();
	});
});

describe("adoption summary", () => {
	const body = JSON.stringify({ timeLimit: { start: "2026-10-01T00:00:00Z", end: "2026-10-07T23:59:59Z" } });

	it("needs costs.read", async () => {
		as(["metrics.read"]);
		expect((await Summary.POST(send("POST", "/api/adoption/summary", body))).status).toBe(403);
		expect(adoptionReport).not.toHaveBeenCalled();
	});

	it("reads the caller's own config with its organization and project, never ids from the request", async () => {
		as(role("viewer"));
		const response = await Summary.POST(send("POST", "/api/adoption/summary", JSON.stringify({ ...JSON.parse(body), tenantId: "cfg_b", organisationId: "org_b" })));
		expect(response.status).toBe(200);
		expect(adoptionReport).toHaveBeenCalledWith(expect.objectContaining({ tenantId: "cfg_a", organisationId: "org_a", projectId: "proj_a" }));
	});

	it("refuses a config that belongs to another organization", async () => {
		as(role("viewer"));
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_b"]);
		expect((await Summary.POST(send("POST", "/api/adoption/summary", body))).status).toBe(403);
		expect(adoptionReport).not.toHaveBeenCalled();
	});

	it("refuses malformed JSON and a backwards window with 400", async () => {
		as(role("viewer"));
		expect((await Summary.POST(send("POST", "/api/adoption/summary", "{nope"))).status).toBe(400);
		expect((await Summary.POST(send("POST", "/api/adoption/summary", JSON.stringify({ timeLimit: { start: "2026-10-07", end: "2026-10-01" } })))).status).toBe(400);
		expect(adoptionReport).not.toHaveBeenCalled();
	});
});

describe("adoption export", () => {
	const q = "start=2026-10-01T00:00:00Z&end=2026-10-07T23:59:59Z";

	it("names its period and format, or is refused", async () => {
		as(role("viewer"));
		expect((await Export.GET(get(`/api/adoption/export?format=xlsx&${q}`))).status).toBe(400);
		expect((await Export.GET(get("/api/adoption/export?format=csv&start=2026-10-01T00:00:00Z"))).status).toBe(400);
		expect(adoptionReport).not.toHaveBeenCalled();
	});

	it("writes the CSV with its calculation trail, for the caller's own config, and records the access", async () => {
		as(role("viewer"));
		const response = await Export.GET(get(`/api/adoption/export?format=csv&${q}`));
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toMatch(/text\/csv/);
		const csv = await response.text();
		expect(csv).toContain("How these figures are calculated");
		expect(adoptionReport).toHaveBeenCalledWith(expect.objectContaining({ tenantId: "cfg_a", organisationId: "org_a" }));
		expect(audits()).toEqual([expect.objectContaining({ action: "adoption.export", category: "access", metadata: expect.objectContaining({ format: "csv", tenantId: "cfg_a" }) })]);
	});

	it("renders the PDF", async () => {
		as(role("viewer"));
		const response = await Export.GET(get(`/api/adoption/export?format=pdf&${q}`));
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toBe("application/pdf");
	});
});
