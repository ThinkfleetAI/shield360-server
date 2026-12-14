/**
 * @jest-environment node
 *
 * SHIELD: the Statement of Applicability API: who may read and change it;
 * that every read and write is the caller's own database config, whatever
 * the request says; that malformed JSON, unknown frameworks and control ids
 * the pack does not have are refused; that not applicable needs a
 * justification; that a change reaches the audit log without its free text;
 * and that the control status and its CSV export carry the entries.
 * SHIELD: the same for the NIST AI RMF, attested subcategory by subcategory.
 */
type Row = Record<string, any>;

const mockStore: { rows: Row[] } = { rows: [] };
const matches = (row: Row, where: Row) =>
	Object.entries(where).every(([k, v]) => {
		if (v && typeof v === "object" && "in" in v) return (v.in as unknown[]).includes(row[k]);
		return row[k] === v;
	});
const mockDb = {
	// The history the export carries: nothing recorded yet.
	controlStatusSnapshot: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null) },
	controlApplicability: {
		findMany: jest.fn(async ({ where }: { where: Row }) => mockStore.rows.filter((r) => matches(r, where))),
		findUnique: jest.fn(async ({ where }: { where: Row }) => mockStore.rows.find((r) => matches(r, where.databaseConfigId_framework_controlId)) ?? null),
		upsert: jest.fn(async ({ where, create, update }: { where: Row; create: Row; update: Row }) => {
			const existing = mockStore.rows.find((r) => matches(r, where.databaseConfigId_framework_controlId));
			if (existing) {
				Object.assign(existing, update, { updatedAt: new Date() });
				return existing;
			}
			const row = { id: `soa${mockStore.rows.length}`, createdAt: new Date(), updatedAt: new Date(), ...create };
			mockStore.rows.push(row);
			return row;
		}),
	},
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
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
jest.mock("@/lib/platform/governance/controls/sources", () => ({ readControlEvidence: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Soa from "@/app/api/governance/controls/soa/route";
import * as List from "@/app/api/governance/controls/route";
import * as Export from "@/app/api/governance/controls/export/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { writeAuditEvent } from "@/lib/audit/record";
import { readControlEvidence } from "@/lib/platform/governance/controls/sources";
import { readSoaEntries } from "@/lib/platform/governance/controls/soa";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";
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
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const asPermissions = (permissions: string[] | null) =>
	mocked(currentPrincipal).mockResolvedValue(
		permissions ? { kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null
	);

const get = (path: string) => new Request(`http://localhost${path}`, { method: "GET" });
const patch = (body: string) => new Request("http://localhost/api/governance/controls/soa", { method: "PATCH", body, headers: { "Content-Type": "application/json" } });
const auditEvents = () => mocked(writeAuditEvent).mock.calls.map(([event]) => event);

beforeEach(() => {
	jest.clearAllMocks();
	mockStore.rows = [
		{ id: "soaB", databaseConfigId: "cfg_b", framework: "iso_42001", controlId: "A.7.5", applicability: "applicable", justification: "", owner: "Org B owner", evidenceRef: "", reviewCadenceDays: 365, lastReviewedAt: null, reviewedBy: "", updatedAt: new Date() },
	];
	asPermissions(role("compliance"));
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_a", databaseConfigId: "cfg_a" }]);
	// The control status reads the real entries of the tenant it is asked for.
	mocked(readControlEvidence).mockImplementation(async (tenantId: string) => ({ evidence: { ...goodEvidence(), soa: await readSoaEntries(tenantId) }, unavailable: [] }));
});

describe("GET /api/governance/controls/soa", () => {
	it("lists every control of the framework for the caller's own config, undecided where nothing is recorded", async () => {
		const response = await Soa.GET(get("/api/governance/controls/soa?framework=iso_42001&databaseConfigId=cfg_b"));
		expect(response.status).toBe(200);
		const { data } = await response.json();
		expect(data.entries).toHaveLength(38);
		expect(data.entries.every((e: { applicability: string }) => e.applicability === "undecided")).toBe(true);
		expect(JSON.stringify(data)).not.toContain("Org B owner");
		expect(data.canManage).toBe(true);
		expect(mockDb.controlApplicability.findMany.mock.calls[0][0].where.databaseConfigId).toBe("cfg_a");
	});

	it("says a role may not change it, and refuses a role without compliance.read and an unknown framework", async () => {
		asPermissions(role("viewer"));
		expect((await (await Soa.GET(get("/api/governance/controls/soa"))).json()).data.canManage).toBe(false);
		asPermissions(role("member"));
		expect((await Soa.GET(get("/api/governance/controls/soa"))).status).toBe(403);
		asPermissions(role("compliance"));
		expect((await Soa.GET(get("/api/governance/controls/soa?framework=owasp_asi"))).status).toBe(400);
	});
});

describe("PATCH /api/governance/controls/soa", () => {
	it("refuses a role without compliance.soa.manage, and an anonymous caller", async () => {
		asPermissions(role("viewer"));
		expect((await Soa.PATCH(patch(JSON.stringify({ framework: "iso_42001", controlId: "A.7.5", owner: "x" })))).status).toBe(403);
		asPermissions(role("analyst"));
		expect((await Soa.PATCH(patch(JSON.stringify({ framework: "iso_42001", controlId: "A.7.5", owner: "x" })))).status).toBe(403);
		asPermissions(null);
		expect((await Soa.PATCH(patch(JSON.stringify({ framework: "iso_42001", controlId: "A.7.5", owner: "x" })))).status).toBe(401);
		expect(mockDb.controlApplicability.upsert).not.toHaveBeenCalled();
	});

	it("refuses malformed JSON, an unknown framework and a control id the pack does not have with 400", async () => {
		expect((await Soa.PATCH(patch("{"))).status).toBe(400);
		expect((await Soa.PATCH(patch(JSON.stringify(["A.7.5"])))).status).toBe(400);
		expect((await Soa.PATCH(patch(JSON.stringify({ framework: "owasp_asi", controlId: "ASI01", owner: "x" })))).status).toBe(400);
		// SHIELD: EU AI Act — attestable, by its own Article ids only.
		expect((await Soa.PATCH(patch(JSON.stringify({ framework: "eu_ai_act", controlId: "A.7.5", owner: "x" })))).status).toBe(400);
		const unknown = await Soa.PATCH(patch(JSON.stringify({ framework: "iso_42001", controlId: "A.11.1", owner: "x" })));
		expect(unknown.status).toBe(400);
		expect((await unknown.json()).err).toEqual(expect.any(String));
		expect(mockDb.controlApplicability.upsert).not.toHaveBeenCalled();
	});

	it("refuses not applicable without a justification", async () => {
		const response = await Soa.PATCH(patch(JSON.stringify({ framework: "iso_42001", controlId: "A.5.5", applicability: "not_applicable" })));
		expect(response.status).toBe(400);
		expect(mockDb.controlApplicability.upsert).not.toHaveBeenCalled();
	});

	it("refuses a change while the organization is read-only", async () => {
		mocked(refuseWhenReadOnly).mockResolvedValueOnce(Response.json({ err: "read only" }, { status: 403 }) as unknown as Response);
		expect((await Soa.PATCH(patch(JSON.stringify({ framework: "iso_42001", controlId: "A.7.5", owner: "x" })))).status).toBe(403);
	});

	it("saves to the caller's own config whatever the body says, and audits without the free text", async () => {
		const body = {
			framework: "iso_42001",
			controlId: "A.7.5",
			databaseConfigId: "cfg_b",
			applicability: "applicable",
			owner: "Ana Lima",
			evidenceRef: "https://wiki.example.com/lineage?token=abc",
			reviewedBy: "Ana Lima",
			markReviewed: true,
		};
		const response = await Soa.PATCH(patch(JSON.stringify(body)));
		expect(response.status).toBe(200);
		const { data } = await response.json();
		expect(data.entry).toEqual(expect.objectContaining({ applicability: "applicable", owner: "Ana Lima", reviewCadenceDays: 365 }));
		expect(data.changed).toEqual(expect.arrayContaining(["applicability", "owner", "evidenceRef", "lastReviewedAt", "reviewedBy"]));

		const mine = mockStore.rows.find((r) => r.databaseConfigId === "cfg_a")!;
		expect(mine).toEqual(expect.objectContaining({ controlId: "A.7.5", owner: "Ana Lima", updatedByUserId: "user_a", reviewRecordedByUserId: "user_a" }));
		expect(mockStore.rows.find((r) => r.databaseConfigId === "cfg_b")!.owner).toBe("Org B owner");

		const [event] = auditEvents();
		expect(event).toEqual(
			expect.objectContaining({
				action: "controls.soa.update",
				targetType: "control_applicability",
				targetId: "iso_42001/A.7.5",
				metadata: expect.objectContaining({ applicability: "applicable", previousApplicability: "undecided", hasOwner: true, hasEvidenceRef: true }),
			})
		);
		expect(JSON.stringify(event)).not.toMatch(/Ana|token|wiki/);
	});

	it("does not write or audit when nothing changed", async () => {
		await Soa.PATCH(patch(JSON.stringify({ framework: "iso_42001", controlId: "A.2.2", reviewCadenceDays: 365 })));
		expect(mockDb.controlApplicability.upsert).not.toHaveBeenCalled();
		expect(auditEvents()).toEqual([]);
	});
});

describe("control status and export", () => {
	it("shows the attestation on the control and whether the caller may edit", async () => {
		await Soa.PATCH(patch(JSON.stringify({ framework: "iso_42001", controlId: "A.5.5", applicability: "not_applicable", justification: "No public-facing AI" })));
		const { data } = await (await List.GET(get("/api/governance/controls?framework=iso_42001"))).json();
		const row = data.framework.controls.find((c: { controlId: string }) => c.controlId === "A.5.5");
		expect(row.status).toBe("not_applicable");
		expect(row.soa.justification).toBe("No public-facing AI");
		expect(data.framework.controls).toHaveLength(38);
		expect(data.canManageSoa).toBe(true);
		asPermissions(role("viewer"));
		expect((await (await List.GET(get("/api/governance/controls?framework=iso_42001"))).json()).data.canManageSoa).toBe(false);
	});

	it("exports the Statement of Applicability as CSV and JSON, and refuses an unknown format", async () => {
		await Soa.PATCH(patch(JSON.stringify({ framework: "iso_42001", controlId: "A.5.5", applicability: "not_applicable", justification: "No public-facing AI" })));
		const csv = await Export.GET(get("/api/governance/controls/export?format=csv&framework=iso_42001"));
		expect(csv.headers.get("Content-Type")).toMatch(/text\/csv/);
		expect(csv.headers.get("Content-Disposition")).toMatch(/\.csv"$/);
		const text = await csv.text();
		expect(text).toContain("iso_42001,A.5.5,");
		expect(text).toContain("No public-facing AI");
		const json = JSON.parse(await (await Export.GET(get("/api/governance/controls/export?format=json&framework=iso_42001"))).text());
		expect(json.frameworks[0].controls.find((c: { controlId: string }) => c.controlId === "A.5.5").soa.applicability).toBe("not_applicable");
		expect((await Export.GET(get("/api/governance/controls/export?format=xlsx"))).status).toBe(400);
	});
});

// SHIELD: NIST AI RMF 1.0 — all 72 subcategories, attested like ISO/IEC 42001.
describe("NIST AI RMF statement", () => {
	beforeEach(() => {
		mockStore.rows.push({ id: "soaNistB", databaseConfigId: "cfg_b", framework: "nist_ai_rmf", controlId: "GOVERN-2.2", applicability: "applicable", justification: "", owner: "Org B trainer", evidenceRef: "https://b.example.com/training", reviewCadenceDays: 365, lastReviewedAt: new Date(), reviewedBy: "", updatedAt: new Date() });
	});

	it("lists all 72 subcategories for the caller's own config only, and ISO/IEC 42001 stays the default", async () => {
		const { data } = await (await Soa.GET(get("/api/governance/controls/soa?framework=nist_ai_rmf&databaseConfigId=cfg_b"))).json();
		expect(data.framework).toBe("nist_ai_rmf");
		expect(data.entries).toHaveLength(72);
		expect(data.entries.every((e: { applicability: string }) => e.applicability === "undecided")).toBe(true);
		expect(JSON.stringify(data)).not.toContain("Org B trainer");
		expect((await (await Soa.GET(get("/api/governance/controls/soa"))).json()).data.framework).toBe("iso_42001");
	});

	it("refuses a subcategory the Core does not have, malformed JSON and a role without the permission", async () => {
		expect((await Soa.PATCH(patch(JSON.stringify({ framework: "nist_ai_rmf", controlId: "GOVERN-7.1", owner: "x" })))).status).toBe(400);
		expect((await Soa.PATCH(patch(JSON.stringify({ framework: "nist_ai_rmf", controlId: "GOVERN 2.2", owner: "x" })))).status).toBe(400);
		expect((await Soa.PATCH(patch('{"framework":"nist_ai_rmf",'))).status).toBe(400);
		asPermissions(role("viewer"));
		expect((await Soa.PATCH(patch(JSON.stringify({ framework: "nist_ai_rmf", controlId: "GOVERN-2.2", owner: "x" })))).status).toBe(403);
		expect(mockDb.controlApplicability.upsert).not.toHaveBeenCalled();
	});

	it("attests an organisational subcategory in the caller's own config, audited without its free text", async () => {
		const body = { framework: "nist_ai_rmf", controlId: "GOVERN-2.2", databaseConfigId: "cfg_b", applicability: "applicable", owner: "People team", evidenceRef: "https://lms.example.com/ai-risk?session=s3cr3t", reviewedBy: "Dana", markReviewed: true };
		const response = await Soa.PATCH(patch(JSON.stringify(body)));
		expect(response.status).toBe(200);
		expect(mockStore.rows.find((r) => r.databaseConfigId === "cfg_a" && r.controlId === "GOVERN-2.2")).toEqual(expect.objectContaining({ framework: "nist_ai_rmf", owner: "People team" }));
		expect(mockStore.rows.find((r) => r.id === "soaNistB")!.owner).toBe("Org B trainer");
		const [event] = auditEvents();
		expect(event).toEqual(expect.objectContaining({ action: "controls.soa.update", targetId: "nist_ai_rmf/GOVERN-2.2", metadata: expect.objectContaining({ framework: "nist_ai_rmf", applicability: "applicable" }) }));
		expect(JSON.stringify(event)).not.toMatch(/People team|s3cr3t|lms|Dana/);

		// Attested only: the attestation alone makes it met.
		const { data } = await (await List.GET(get("/api/governance/controls?framework=nist_ai_rmf"))).json();
		const row = data.framework.controls.find((c: { controlId: string }) => c.controlId === "GOVERN-2.2");
		expect(row).toEqual(expect.objectContaining({ status: "met", attestedOnly: true, group: "GOVERN-2" }));
		expect(row.text).toMatch(/^The organization's personnel and partners receive AI risk management training/);
		expect(data.framework.controls).toHaveLength(72);
		expect(data.framework.coverage).toEqual(expect.objectContaining({ controls: 72, withStatus: 72, decided: 1 }));
		expect(data.framework.coverage.observed + data.framework.coverage.attestedOnly).toBe(72);
	});

	it("records not applicable with a justification, which leaves the status", async () => {
		expect((await Soa.PATCH(patch(JSON.stringify({ framework: "nist_ai_rmf", controlId: "MEASURE-2.2", applicability: "not_applicable" })))).status).toBe(400);
		const ok = await Soa.PATCH(patch(JSON.stringify({ framework: "nist_ai_rmf", controlId: "MEASURE-2.2", applicability: "not_applicable", justification: "No evaluations involve human subjects." })));
		expect(ok.status).toBe(200);
		const { data } = await (await List.GET(get("/api/governance/controls?framework=nist_ai_rmf"))).json();
		expect(data.framework.controls.find((c: { controlId: string }) => c.controlId === "MEASURE-2.2").status).toBe("not_applicable");
		expect(data.framework.coverage.notApplicable).toBe(1);
	});

	it("exports the statement with its source, coverage and categories", async () => {
		await Soa.PATCH(patch(JSON.stringify({ framework: "nist_ai_rmf", controlId: "MAP-3.1", applicability: "applicable", owner: "Product" })));
		const json = JSON.parse(await (await Export.GET(get("/api/governance/controls/export?format=json&framework=nist_ai_rmf"))).text());
		const nist = json.frameworks[0];
		expect(nist.id).toBe("nist_ai_rmf");
		expect(nist.source).toEqual(expect.objectContaining({ document: "NIST AI 100-1", version: "1.0", url: "https://doi.org/10.6028/NIST.AI.100-1" }));
		expect(nist.coverage).toEqual(expect.objectContaining({ controls: 72, withStatus: 72 }));
		expect(nist.groups.filter((g: { parent?: string }) => !g.parent).map((g: { id: string }) => g.id)).toEqual(["GOVERN", "MAP", "MEASURE", "MANAGE"]);
		expect(nist.controls.find((c: { controlId: string }) => c.controlId === "MAP-3.1").soa.owner).toBe("Product");
		const csv = await (await Export.GET(get("/api/governance/controls/export?format=csv&framework=nist_ai_rmf"))).text();
		expect(csv).toContain("nist_ai_rmf,MAP-3.1,");
		expect(csv.split("\r\n").filter((l) => l.startsWith("nist_ai_rmf,"))).toHaveLength(72);
	});
});
