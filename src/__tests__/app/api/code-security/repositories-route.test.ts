/**
 * @jest-environment node
 *
 * SHIELD: code security — /api/code-security/repositories. Reading needs
 * ai_security.read, changing needs ai_security.manage; only a connector of
 * the current project and environment can be named; malformed JSON and a bad
 * body are refused; every change is audited with before and after; the token
 * never appears in an answer.
 */
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null), withLicensedChange: (handler: unknown) => handler }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn(async () => [null, "cfg_a"]) }));
jest.mock("@/helpers/server/auth", () => ({ resolveRequestAuth: jest.fn(async () => [null, { via: "session", userId: "u1" }]) }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/managed/request", () => ({ declareRouteAccess: jest.fn(async () => undefined) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/connectors/pull/crud", () => ({ requireCurrentProject: jest.fn(async () => ({ organisationId: "org_a", projectId: "proj_1" })) }));
jest.mock("@/lib/platform/connectors/pull/secrets", () => ({ parseObject: (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v || {}) }));
jest.mock("@/lib/platform/ai-code/run", () => ({ repoConnectorsFor: jest.fn() }));
jest.mock("@/lib/security/code/repo-scan", () => ({
	dependencyScanEnabled: (s: string) => JSON.parse(s || "{}").dependencyScan === true,
	readRepoScanState: (m: string) => JSON.parse(m || "{}").codeDependencies || {},
	repoOf: () => ({ repoKey: "github.com/acme/shop", slug: "acme/shop", owner: "acme", repo: "shop" }),
	setDependencyScan: jest.fn(async (_row: unknown, enabled: boolean) => ({ before: !enabled, after: enabled, removedScans: enabled ? 0 : 2 })),
	scanRepositoryNow: jest.fn(async () => ({ ok: true, vulnerabilities: 1 })),
}));

import { GET, PATCH } from "@/app/api/code-security/repositories/route";
import { recordAuditEvent } from "@/lib/audit/route";
import { repoConnectorsFor } from "@/lib/platform/ai-code/run";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { scanRepositoryNow, setDependencyScan } from "@/lib/security/code/repo-scan";

const as = (permissions: string[]) =>
	(currentPrincipal as jest.Mock).mockResolvedValue({ kind: "user", userId: "u1", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions), databaseConfigId: "cfg_a" });

const connector = {
	id: "scanner:c048b6f8-1e70-405d-af59-a8d8eeb13f47",
	name: "shop",
	projectId: "proj_1",
	environment: "production",
	settings: JSON.stringify({ target: "https://github.com/acme/shop" }),
	secretRef: "vault-ref",
	metadata: "{}",
};

const patch = (data: unknown) =>
	PATCH(new Request("http://localhost/api/code-security/repositories", { method: "PATCH", body: typeof data === "string" ? data : JSON.stringify(data), headers: { "Content-Type": "application/json" } }));

beforeEach(() => {
	jest.clearAllMocks();
	(repoConnectorsFor as jest.Mock).mockResolvedValue([connector]);
});

describe("GET /api/code-security/repositories", () => {
	it("lists the project's repositories with the setting off by default and no secret", async () => {
		as(["ai_security.read"]);
		const res = await GET(new Request("http://localhost/api/code-security/repositories"));
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data).toEqual({ canManage: false, repositories: [{ connectorId: "scanner:c048b6f8-1e70-405d-af59-a8d8eeb13f47", name: "shop", repoKey: "github.com/acme/shop", app: "acme/shop", dependencyScan: false, lastScan: {} }] });
		expect(JSON.stringify(data)).not.toContain("vault-ref");
		expect(repoConnectorsFor).toHaveBeenCalledWith("proj_1", "production");
	});

	it("refuses without ai_security.read", async () => {
		as([]);
		expect((await GET(new Request("http://localhost/api/code-security/repositories"))).status).toBe(403);
	});
});

describe("PATCH /api/code-security/repositories", () => {
	it("needs ai_security.manage", async () => {
		as(["ai_security.read"]);
		expect((await patch({ connectorId: "scanner:c048b6f8-1e70-405d-af59-a8d8eeb13f47", dependencyScan: true })).status).toBe(403);
		expect(setDependencyScan).not.toHaveBeenCalled();
	});

	it("refuses malformed JSON, a bad body and a connector of another project", async () => {
		as(["ai_security.manage"]);
		expect((await patch("{nope")).status).toBe(400);
		expect((await patch({ connectorId: "scanner:c048b6f8-1e70-405d-af59-a8d8eeb13f47", dependencyScan: "yes" })).status).toBe(400);
		expect((await patch({ connectorId: "../x", dependencyScan: true })).status).toBe(400);
		expect((await patch({ connectorId: "scanner:../x", dependencyScan: true })).status).toBe(400);
		expect((await patch({ connectorId: "a:b:c", dependencyScan: true })).status).toBe(400);
		expect((await patch({ connectorId: "scanner:0d3e1f4a-0000-4000-8000-000000000009", dependencyScan: true })).status).toBe(404);
		expect(setDependencyScan).not.toHaveBeenCalled();
	});

	it("turns it on, audits before and after, and runs a first scan", async () => {
		as(["ai_security.manage"]);
		const res = await patch({ connectorId: "scanner:c048b6f8-1e70-405d-af59-a8d8eeb13f47", dependencyScan: true });
		expect(res.status).toBe(200);
		expect((await res.json()).data).toMatchObject({ connectorId: "scanner:c048b6f8-1e70-405d-af59-a8d8eeb13f47", dependencyScan: true, lastScan: { ok: true } });
		expect(recordAuditEvent).toHaveBeenCalledWith(
			expect.objectContaining({ action: "code_security.repository_scan.enable", targetType: "connector", targetId: "scanner:c048b6f8-1e70-405d-af59-a8d8eeb13f47", metadata: expect.objectContaining({ before: false, after: true, repoKey: "github.com/acme/shop", tenantId: "cfg_a" }) })
		);
		expect(scanRepositoryNow).toHaveBeenCalledTimes(1);
	});

	it("turns it off, audits it, and does not scan", async () => {
		as(["ai_security.manage"]);
		const res = await patch({ connectorId: "scanner:c048b6f8-1e70-405d-af59-a8d8eeb13f47", dependencyScan: false });
		expect((await res.json()).data).toMatchObject({ dependencyScan: false, removedScans: 2 });
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "code_security.repository_scan.disable", metadata: expect.objectContaining({ before: true, after: false, removedScans: 2 }) }));
		expect(scanRepositoryNow).not.toHaveBeenCalled();
	});
});
