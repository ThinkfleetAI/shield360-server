/**
 * @jest-environment node
 *
 * SHIELD: code security — Security → Code routes. Reading needs
 * ai_security.read; changing a status needs ai_security.manage, checked on
 * the server. The environment is the caller's current one and must belong to
 * their organization (another organization's project is refused); nothing in
 * the request can name another. Malformed JSON and bad fields are 400 and
 * write nothing; a fingerprint no stored scan of this environment reported
 * is 404; every change is audited with before and after.
 */
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null), withLicensedChange: (handler: unknown) => handler }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined), withAccessLog: (_a: unknown, handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: { findUnique: jest.fn() },
		codeScan: { findMany: jest.fn(), findFirst: jest.fn(), count: jest.fn(), groupBy: jest.fn(), deleteMany: jest.fn() },
		codeScanFinding: { findMany: jest.fn(), findFirst: jest.fn(), count: jest.fn() },
		codeScanComponent: { findMany: jest.fn(), count: jest.fn() },
		codeFindingStatus: { findMany: jest.fn(), findUnique: jest.fn(), upsert: jest.fn() },
		edgeInstance: { findMany: jest.fn() },
	},
}));

import { GET as LIST, PUT } from "@/app/api/code-security/findings/route";
import { GET as DETAIL } from "@/app/api/code-security/findings/[fingerprint]/route";
import { DELETE as REMOVE_TARGET, GET as HISTORY } from "@/app/api/code-security/history/route";
import { GET as COMPONENTS } from "@/app/api/code-security/components/route";
import { GET as EXPORT } from "@/app/api/code-security/components/export/route";
import { recordAuditEvent } from "@/lib/audit/route";
import prisma from "@/lib/prisma";
import { connectorDataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { clearExposureCache } from "@/lib/security/code/exposure";

const READ = ["ai_security.read"];
const MANAGE = ["ai_security.read", "ai_security.manage"];
const FP = "0123456789abcdef0123456789abcdef";
const as = (permissions: string[] | null, organisationId = "org_a") =>
	(currentPrincipal as jest.Mock).mockResolvedValue(permissions ? { kind: "user", userId: "u1", organisationId, roleKey: "custom", permissions: new Set(permissions) } : null);
const p = prisma as unknown as Record<string, Record<string, jest.Mock>>;

const SCANNED = new Date("2026-11-01T10:00:00Z");
const row = (over: Record<string, unknown> = {}) => ({
	fingerprint: FP,
	kind: "vulnerability",
	app: "orders",
	ruleId: "CVE-2026-0001",
	aliases: ["GHSA-aaaa-bbbb-cccc"],
	title: "Prototype pollution",
	severity: "CRITICAL",
	cvss: 9.8,
	cwe: ["CWE-1321"],
	packageName: "openai",
	packageVersion: "4.0.0",
	fixedVersion: "4.0.1",
	ecosystem: "npm",
	purl: "pkg:npm/openai@4.0.0",
	file: "package-lock.json",
	line: null,
	resolution: null,
	aiComponent: true,
	publishedAt: null,
	firstSeenAt: new Date("2026-10-01T00:00:00Z"),
	scanId: "scan_1",
	scan: { targetType: "filesystem", targetName: "orders", createdAt: SCANNED },
	...over,
});

const req = (path: string, init?: RequestInit) => new Request(`http://localhost${path}`, init);
const put = (body: unknown) => PUT(req("/api/code-security/findings", { method: "PUT", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "Content-Type": "application/json" } }));

beforeEach(() => {
	jest.clearAllMocks();
	clearExposureCache();
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_a"]);
	p.databaseConfig.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
		where.id === "cfg_a" ? { projectId: "proj_a", project: { organisationId: "org_a" } } : { projectId: "proj_b", project: { organisationId: "org_b" } }
	);
	p.codeScanFinding.findMany.mockResolvedValue([]);
	p.codeScanFinding.findFirst.mockResolvedValue(null);
	p.codeScanFinding.count.mockResolvedValue(0);
	p.codeScan.findMany.mockResolvedValue([]);
	p.codeScan.findFirst.mockResolvedValue(null);
	p.codeScan.count.mockResolvedValue(1);
	p.codeScan.groupBy.mockResolvedValue([]);
	p.codeScanComponent.findMany.mockResolvedValue([]);
	p.codeScanComponent.count.mockResolvedValue(0);
	p.codeFindingStatus.findMany.mockResolvedValue([]);
	p.codeFindingStatus.findUnique.mockResolvedValue(null);
	p.codeFindingStatus.upsert.mockImplementation(async ({ create }: { create: Record<string, unknown> }) => ({ ...create, updatedAt: new Date("2026-11-02T00:00:00Z") }));
	p.edgeInstance.findMany.mockResolvedValue([]);
	(connectorDataCollector as jest.Mock).mockResolvedValue({ data: [{ app: "orders" }], err: null });
	(intelligenceDataCollector as jest.Mock).mockResolvedValue({ data: [], err: null });
});

describe("GET /api/code-security/findings", () => {
	it("lists the caller's own environment's findings with priority, status and canManage", async () => {
		as(READ);
		p.codeScanFinding.findMany.mockImplementation(async ({ where }: { where: { severity: string } }) => (where.severity === "CRITICAL" ? [row()] : []));
		const res = await LIST(req("/api/code-security/findings?app=orders&ai=1&fix=1&databaseConfigId=cfg_b"));
		expect(res.status).toBe(200);
		expect(res.headers.get("Cache-Control")).toBe("private, no-store");
		const body = await res.json();
		expect(body.data.canManage).toBe(false);
		expect(body.data.findings[0]).toMatchObject({ fingerprint: FP, status: "open", firstSeen: "2026-10-01T00:00:00.000Z", targetType: "filesystem" });
		// Critical 70 + live 15 + AI 10 + fix 5, capped at 100.
		expect(body.data.findings[0].priority).toMatchObject({ priority: "P1", score: 100 });
		for (const call of p.codeScanFinding.findMany.mock.calls) {
			expect(call[0].where).toMatchObject({ databaseConfigId: "cfg_a", app: "orders", aiComponent: true, fixedVersion: { not: null } });
		}
		// Spans are read on the tenant's own connection; the shared tables carry its predicate.
		expect((connectorDataCollector as jest.Mock).mock.calls[0][2]).toBe("cfg_a");
		expect((connectorDataCollector as jest.Mock).mock.calls[0][0].query_params).toEqual({ apps: ["orders"] });
		for (const call of (intelligenceDataCollector as jest.Mock).mock.calls) expect(call[0].query).toContain(tenantPredicate("cfg_a"));
	});

	it("answers 400 to a filter that is not valid", async () => {
		as(READ);
		expect((await LIST(req("/api/code-security/findings?severity=bad"))).status).toBe(400);
		expect((await LIST(req("/api/code-security/findings?kind=source"))).status).toBe(400);
		expect(p.codeScanFinding.findMany).not.toHaveBeenCalled();
	});

	it("refuses a caller without ai_security.read", async () => {
		as(["dashboard.read"]);
		expect((await LIST(req("/api/code-security/findings"))).status).toBe(403);
		expect(p.codeScanFinding.findMany).not.toHaveBeenCalled();
	});

	it("refuses another organization's project", async () => {
		as(READ, "org_b");
		expect((await LIST(req("/api/code-security/findings"))).status).toBe(403);
		expect(p.codeScanFinding.findMany).not.toHaveBeenCalled();
	});

	it("refuses a caller without a session", async () => {
		as(null);
		expect((await LIST(req("/api/code-security/findings"))).status).toBe(401);
	});
});

describe("GET /api/code-security/findings/[fingerprint]", () => {
	const detail = (fp: string) => DETAIL(req(`/api/code-security/findings/${fp}`), { params: Promise.resolve({ fingerprint: fp }) });

	it("answers the finding from the caller's environment with where else it is", async () => {
		as(READ);
		p.codeScanFinding.findFirst.mockResolvedValue(row());
		p.codeScanFinding.findMany.mockResolvedValue([{ app: "billing", fingerprint: "f".repeat(32), packageVersion: "3.9.0", scan: { targetType: "image", targetName: "billing:1" } }]);
		const res = await detail(FP);
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.data.finding.fingerprint).toBe(FP);
		expect(body.data.alsoIn).toEqual([{ app: "billing", targetType: "image", targetName: "billing:1", fingerprint: "f".repeat(32), packageVersion: "3.9.0" }]);
		expect(p.codeScanFinding.findFirst.mock.calls[0][0].where).toEqual({ databaseConfigId: "cfg_a", fingerprint: FP });
		expect(p.codeScanFinding.findMany.mock.calls[0][0].where).toMatchObject({ databaseConfigId: "cfg_a", ruleId: "CVE-2026-0001", packageName: "openai" });
	});

	it("answers 404 when this environment has no such finding, and 400 to a bad fingerprint", async () => {
		as(READ);
		expect((await detail(FP)).status).toBe(404);
		expect((await detail("..%2Fx")).status).toBe(400);
	});

	it("does not match a secret across apps", async () => {
		as(READ);
		p.codeScanFinding.findFirst.mockResolvedValue(row({ kind: "secret", ruleId: "aws-access-key-id", packageName: null, file: ".env", line: 3 }));
		const body = await (await detail(FP)).json();
		expect(body.data.alsoIn).toEqual([]);
		expect(p.codeScanFinding.findMany).not.toHaveBeenCalled();
	});
});

describe("PUT /api/code-security/findings", () => {
	it("needs ai_security.manage", async () => {
		as(READ);
		expect((await put({ fingerprint: FP, status: "fixed" })).status).toBe(403);
		expect(p.codeFindingStatus.upsert).not.toHaveBeenCalled();
	});

	it("answers 400 to malformed JSON and writes nothing", async () => {
		as(MANAGE);
		expect((await put("{not json")).status).toBe(400);
		expect(p.codeFindingStatus.upsert).not.toHaveBeenCalled();
	});

	it.each([
		["a bad fingerprint", { fingerprint: "../x", status: "fixed" }],
		["an unknown status", { fingerprint: FP, status: "wontfix" }],
		["a long note", { fingerprint: FP, status: "fixed", note: "x".repeat(501) }],
		["a note with control characters", { fingerprint: FP, status: "fixed", note: "a\u0007b" }],
	])("answers 400 to %s", async (_label, body) => {
		as(MANAGE);
		expect((await put(body)).status).toBe(400);
		expect(p.codeFindingStatus.upsert).not.toHaveBeenCalled();
	});

	it("refuses another organization's project", async () => {
		as(MANAGE, "org_b");
		expect((await put({ fingerprint: FP, status: "fixed" })).status).toBe(403);
		expect(p.codeFindingStatus.upsert).not.toHaveBeenCalled();
	});

	it("answers 404 to a fingerprint no scan of this environment reported", async () => {
		as(MANAGE);
		expect((await put({ fingerprint: FP, status: "fixed" })).status).toBe(404);
		expect(p.codeScanFinding.findFirst.mock.calls[0][0].where).toEqual({ databaseConfigId: "cfg_a", fingerprint: FP });
		expect(p.codeFindingStatus.upsert).not.toHaveBeenCalled();
	});

	it("saves in the caller's own environment and audits before and after", async () => {
		as(MANAGE);
		p.codeScanFinding.findFirst.mockResolvedValue({ id: "f1" });
		p.codeFindingStatus.findUnique.mockResolvedValue({ status: "open", note: null, updatedAt: new Date("2026-10-01T00:00:00Z") });
		const res = await put({ fingerprint: FP.toUpperCase(), status: "accepted_risk", note: "Test fixture only", databaseConfigId: "cfg_b" });
		expect(res.status).toBe(200);
		const call = p.codeFindingStatus.upsert.mock.calls[0][0];
		expect(call.where).toEqual({ databaseConfigId_fingerprint: { databaseConfigId: "cfg_a", fingerprint: FP } });
		expect(call.create).toMatchObject({ databaseConfigId: "cfg_a", fingerprint: FP, status: "accepted_risk", note: "Test fixture only", updatedByUserId: "u1" });
		expect(recordAuditEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				action: "code_security.finding.status",
				targetId: FP,
				metadata: expect.objectContaining({ tenantId: "cfg_a", before: expect.objectContaining({ status: "open" }), after: expect.objectContaining({ status: "accepted_risk" }) }),
			})
		);
	});
});

describe("GET /api/code-security/history", () => {
	it("answers 404 to a scan of another environment", async () => {
		as(READ);
		const res = await HISTORY(req("/api/code-security/history?scan=scan_other"));
		expect(res.status).toBe(404);
		expect(p.codeScan.findFirst.mock.calls[0][0].where).toEqual({ id: "scan_other", databaseConfigId: "cfg_a" });
	});

	it("answers the deep-linked scan with its target's history", async () => {
		as(READ);
		const scan = { id: "scan_1", app: "orders", targetType: "image", targetName: "orders:1", commit: "abc1234", branch: "main", scanner: "trivy", scannerVersion: "0.76.1", truncated: false, critical: 1, high: 2, medium: 0, low: 0, unknown: 0, misconfigurations: 0, secrets: 0, components: 10, aiComponents: 1, createdAt: SCANNED };
		p.codeScan.groupBy.mockResolvedValue([{ app: "orders", targetType: "image", targetName: "orders:1", _count: { _all: 1 }, _max: { createdAt: SCANNED } }]);
		p.codeScan.findFirst.mockResolvedValue(scan);
		p.codeScan.findMany.mockImplementation(async ({ select }: { select: Record<string, unknown> }) => (select.critical ? [scan] : [{ id: "scan_1", app: "orders", targetType: "image", targetName: "orders:1" }]));
		const body = await (await HISTORY(req("/api/code-security/history?scan=scan_1"))).json();
		expect(body.data.scan).toMatchObject({ id: "scan_1", latest: true, counts: { critical: 1, high: 2 } });
		expect(body.data.targets[0]).toMatchObject({ latestScanId: "scan_1", scans: 1 });
		const historyCall = p.codeScan.findMany.mock.calls.find((c) => c[0].select.critical)[0];
		expect(historyCall.where).toEqual({ databaseConfigId: "cfg_a", app: "orders", targetType: "image", targetName: "orders:1" });
	});
});

// SHIELD: code security — removing a target no longer used.
describe("DELETE /api/code-security/history", () => {
	const target = "/api/code-security/history?app=servflo-automation&targetType=filesystem&targetName=servflo";

	it("needs ai_security.manage", async () => {
		as(READ);
		const res = await REMOVE_TARGET(req(target, { method: "DELETE" }));
		expect(res.status).toBe(403);
		expect(p.codeScan.deleteMany).not.toHaveBeenCalled();
	});

	it("answers 400 unless app, target type and target name are all named", async () => {
		as(MANAGE);
		for (const path of ["/api/code-security/history", "/api/code-security/history?app=servflo-automation", "/api/code-security/history?app=a&targetType=filesystem", `${target}&scan=scan_1`, "/api/code-security/history?app=%27bad&targetType=filesystem&targetName=x"]) {
			expect((await REMOVE_TARGET(req(path, { method: "DELETE" }))).status).toBe(400);
		}
		expect(p.codeScan.deleteMany).not.toHaveBeenCalled();
	});

	it("removes only this environment's scans of that one target, and audits it", async () => {
		as(MANAGE);
		p.codeScan.deleteMany.mockResolvedValue({ count: 3 });
		const res = await REMOVE_TARGET(req(target, { method: "DELETE" }));
		expect(res.status).toBe(200);
		expect((await res.json()).data).toEqual({ removedScans: 3 });
		expect(p.codeScan.deleteMany).toHaveBeenCalledWith({ where: { databaseConfigId: "cfg_a", app: "servflo-automation", targetType: "filesystem", targetName: "servflo" } });
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "code_security.target.remove", metadata: expect.objectContaining({ removedScans: 3, tenantId: "cfg_a" }) }));
	});

	it("answers 404 when the environment has no such target", async () => {
		as(MANAGE);
		p.codeScan.deleteMany.mockResolvedValue({ count: 0 });
		expect((await REMOVE_TARGET(req(target, { method: "DELETE" }))).status).toBe(404);
		expect(recordAuditEvent).not.toHaveBeenCalled();
	});

	it("tells the page whether the caller may remove targets", async () => {
		as(READ);
		expect((await (await HISTORY(req("/api/code-security/history"))).json()).data.canManage).toBe(false);
		as(MANAGE);
		expect((await (await HISTORY(req("/api/code-security/history"))).json()).data.canManage).toBe(true);
	});
});

describe("GET /api/code-security/components", () => {
	it("lists the caller's environment's components, AI first", async () => {
		as(READ);
		p.codeScanComponent.findMany.mockResolvedValue([{ app: "orders", name: "openai", version: "4.0.0", ecosystem: "npm", purl: null, direct: true, file: null, aiComponent: true, scanId: "scan_1", scan: { targetType: "filesystem", targetName: "orders" } }]);
		const body = await (await COMPONENTS(req("/api/code-security/components?ai=1&q=open"))).json();
		expect(body.data.components[0]).toMatchObject({ name: "openai", targetName: "orders" });
		expect(p.codeScanComponent.findMany.mock.calls[0][0].where).toEqual({ databaseConfigId: "cfg_a", aiComponent: true, name: { contains: "open", mode: "insensitive" } });
	});
});

describe("GET /api/code-security/components/export", () => {
	it("answers a CycloneDX download of the caller's environment's scan", async () => {
		as(READ);
		p.codeScan.findFirst.mockResolvedValue({ id: "scan_1", app: "orders", targetType: "filesystem", targetName: "orders", commit: null, branch: null, scanner: "trivy", scannerVersion: "0.76.1", createdAt: SCANNED, components: 1 });
		p.codeScanComponent.findMany.mockResolvedValue([{ name: "openai", version: "4.0.0", ecosystem: "npm", purl: "pkg:npm/openai@4.0.0", direct: true, file: null, aiComponent: true }]);
		const res = await EXPORT(req("/api/code-security/components/export?scan=scan_1"));
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toContain("application/vnd.cyclonedx+json");
		expect(res.headers.get("Content-Disposition")).toBe('attachment; filename="orders-orders.cdx.json"');
		const bom = JSON.parse(await res.text());
		expect(bom).toMatchObject({ bomFormat: "CycloneDX", specVersion: "1.5" });
		expect(bom.components[0].properties).toContainEqual({ name: "shield360:ai_component", value: "true" });
		expect(p.codeScan.findFirst.mock.calls[0][0].where).toEqual({ id: "scan_1", databaseConfigId: "cfg_a" });
	});

	it("answers 404 to another environment's scan and 400 without one", async () => {
		as(READ);
		expect((await EXPORT(req("/api/code-security/components/export?scan=scan_x"))).status).toBe(404);
		expect((await EXPORT(req("/api/code-security/components/export"))).status).toBe(400);
	});
});
