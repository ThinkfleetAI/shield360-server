/**
 * @jest-environment node
 *
 * SHIELD: code security — POST /api/code-security/scans. The caller needs
 * ai_security.manage; the environment is the one the API key (or session)
 * resolves to, never the body's; malformed JSON, a bad payload and an
 * oversized body are refused and store nothing; a stored scan is audited with
 * its counts only.
 */
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null), withLicensedChange: (handler: unknown) => handler }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/helpers/server/auth", () => ({ resolveRequestAuth: jest.fn(async () => [null, { via: "apiKey", databaseConfigId: "cfg_a" }]) }));
jest.mock("@/lib/managed/request", () => ({ declareRouteAccess: jest.fn(async () => undefined) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/security/code/scans", () => ({ saveCodeScan: jest.fn() }));

import { POST } from "@/app/api/code-security/scans/route";
import { recordAuditEvent } from "@/lib/audit/route";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { saveCodeScan } from "@/lib/security/code/scans";

const as = (permissions: string[] | null) =>
	(currentPrincipal as jest.Mock).mockResolvedValue(
		permissions ? { kind: "api_key", userId: "u1", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null
	);

const body = {
	schema: 1,
	app: "orders",
	databaseConfigId: "cfg_other",
	target: { type: "image", name: "ghcr.io/acme/orders:1.4.2" },
	scanner: { name: "trivy", version: "0.76.1" },
	vulnerabilities: [{ id: "CVE-2026-2", package: "undici", version: "5.0.0", ecosystem: "npm", severity: "CRITICAL" }],
	secrets: [{ rule: "aws-access-key-id", severity: "CRITICAL", file: "config/settings.yaml", line: 1 }],
};
const post = (data: unknown, headers: Record<string, string> = {}) =>
	POST(
		new Request("http://localhost/api/code-security/scans", {
			method: "POST",
			body: typeof data === "string" ? data : JSON.stringify(data),
			headers: { "Content-Type": "application/json", ...headers },
		})
	);

beforeEach(() => {
	jest.clearAllMocks();
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_a"]);
	(saveCodeScan as jest.Mock).mockResolvedValue({
		id: "scan_1",
		counts: { critical: 1, high: 0, medium: 0, low: 0, unknown: 0, misconfigurations: 0, secrets: 1, components: 0, aiComponents: 0 },
	});
});

it("stores the scan in the key's environment and audits the counts only", async () => {
	as(["ai_security.manage"]);
	const res = await post(body);
	expect(res.status).toBe(201);
	expect((await res.json()).data).toMatchObject({ scanId: "scan_1", url: "/security/vulnerabilities?tab=code&scan=scan_1" });
	expect((saveCodeScan as jest.Mock).mock.calls[0][0]).toBe("cfg_a");
	expect((saveCodeScan as jest.Mock).mock.calls[0][2]).toBe("api-key");
	const audit = (recordAuditEvent as jest.Mock).mock.calls[0][0];
	expect(audit).toMatchObject({ action: "code_security.scan.create", targetId: "scan_1", metadata: { tenantId: "cfg_a", critical: 1, secrets: 1 } });
	expect(JSON.stringify(audit)).not.toContain("aws-access-key-id");
});

it("refuses a role without ai_security.manage", async () => {
	as(["ai_security.read"]);
	expect((await post(body)).status).toBe(403);
	expect(saveCodeScan).not.toHaveBeenCalled();
});

it("refuses a caller with no key or session", async () => {
	as(null);
	expect((await post(body)).status).toBe(401);
});

it("refuses when no environment resolves", async () => {
	as(["ai_security.manage"]);
	(resolveCollectorTenant as jest.Mock).mockResolvedValue(["Unauthorized", null]);
	expect((await post(body)).status).toBe(401);
	expect(saveCodeScan).not.toHaveBeenCalled();
});

it("answers 400 to malformed JSON and a bad payload, storing nothing", async () => {
	as(["ai_security.manage"]);
	expect((await post("{not json")).status).toBe(400);
	const res = await post({ ...body, schema: 9 });
	expect(res.status).toBe(400);
	expect((await res.json()).err).toContain("(schema)");
	expect(saveCodeScan).not.toHaveBeenCalled();
});

it("answers 413 to a body declared over the cap", async () => {
	as(["ai_security.manage"]);
	expect((await post(body, { "Content-Length": String(17 * 1024 * 1024) })).status).toBe(413);
	expect(saveCodeScan).not.toHaveBeenCalled();
});

it("answers 500 without detail when saving fails", async () => {
	as(["ai_security.manage"]);
	(saveCodeScan as jest.Mock).mockRejectedValue(new Error("db down: internal detail"));
	const res = await post(body);
	expect(res.status).toBe(500);
	expect(JSON.stringify(await res.json())).not.toContain("internal detail");
});
