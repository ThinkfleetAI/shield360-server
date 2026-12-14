/**
 * @jest-environment node
 *
 * SHIELD: uploads — the upload protection routes. Viewing needs the
 * app-security read permission; changing settings, testing a connection and
 * the actions need policies.manage. Malformed JSON and bad fields are 400 and
 * write nothing; the reputation key is stored encrypted, never returned and
 * never in the audit record; every change is audited. The hosted edition
 * never connects to a customer's scanner; self-hosted also pings it. The
 * reputation route takes an API key and a hash only. The signed config
 * carries the upload block.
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
jest.mock("@/helpers/server/auth", () => ({ resolveRequestAuth: jest.fn() }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: jest.fn(async () => ({ allowed: true, resetMs: 0 })) }) }));
const mockLicense = jest.fn(() => false);
jest.mock("@/lib/licensing/required", () => ({ licenseRequired: () => mockLicense() }));
const mockPing = jest.fn(async (..._a: unknown[]) => ({ ok: false, reason: "unreachable" }));
jest.mock("@/lib/security/uploads/clamd", () => ({ pingClamd: (...a: unknown[]) => mockPing(...a) }));
const mockLookup = jest.fn();
jest.mock("@/lib/security/uploads/reputation", () => ({ ...jest.requireActual("@/lib/security/uploads/reputation"), reputationVerdict: (...a: unknown[]) => mockLookup(...a) }));

const rows = new Map<string, Record<string, unknown>>();
const key = (w: { databaseConfigId_app: { databaseConfigId: string; app: string } }) => `${w.databaseConfigId_app.databaseConfigId}|${w.databaseConfigId_app.app}`;
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: { findUnique: jest.fn() },
		uploadProtectionSetting: {
			findUnique: jest.fn(async ({ where }: { where: never }) => rows.get(key(where)) ?? null),
			upsert: jest.fn(async ({ where, create, update }: { where: never; create: Record<string, unknown>; update: Record<string, unknown> }) => {
				const k = key(where);
				const next = { ...(rows.get(k) ?? create), ...(rows.has(k) ? update : {}), updatedAt: new Date() };
				rows.set(k, next);
				return next;
			}),
		},
		uploadScannerStatus: { findMany: jest.fn(async () => [{ app: "payments-api", engine: "clamav", status: "unreachable", failMode: "open", since: new Date(Date.now() - 10 * 60_000), failures: 3, testId: null, reportedAt: new Date() }]) },
	},
}));

import * as Settings from "@/app/api/app-security/uploads/settings/route";
import { POST as TEST } from "@/app/api/app-security/uploads/test/route";
import { GET as STATUS } from "@/app/api/app-security/uploads/status/route";
import { POST as ACTION } from "@/app/api/app-security/uploads/actions/route";
import { POST as REPUTATION } from "@/app/api/rasp/upload-reputation/route";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { safeMetadata } from "@/lib/audit/record";
import { recordAuditEvent } from "@/lib/audit/route";
import prisma from "@/lib/prisma";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { signedUploadsFor } from "@/lib/security/uploads/store";

const READ = ["compliance.dataprotection.view"];
const MANAGE = ["compliance.dataprotection.view", "policies.manage"];
const as = (permissions: string[] | null) =>
	(currentPrincipal as jest.Mock).mockResolvedValue(permissions ? { kind: "user", userId: "u1", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null);
const json = (url: string, method: string, body: unknown) => new Request(url, { method, body: typeof body === "string" ? body : JSON.stringify(body), headers: { "Content-Type": "application/json" } });
const put = (body: unknown) => Settings.PUT(json("http://localhost/api/app-security/uploads/settings", "PUT", body));
const SECRET = "vt-test-key-0123456789";

beforeEach(() => {
	jest.clearAllMocks();
	rows.clear();
	process.env.SHIELD360_VAULT_ENCRYPTION_KEY ??= "uploads-routes-test-only";
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_a"]);
	(prisma.databaseConfig.findUnique as jest.Mock).mockResolvedValue({ projectId: "proj_a", project: { organisationId: "org_a" } });
	mockLicense.mockReturnValue(false);
});

describe("settings", () => {
	it("needs the read permission to view, and says the caller cannot manage", async () => {
		as(null);
		expect((await Settings.GET(new Request("http://localhost/api/app-security/uploads/settings"))).status).toBe(401);
		as(["metrics.read"]);
		expect((await Settings.GET(new Request("http://localhost/api/app-security/uploads/settings"))).status).toBe(403);
		as(READ);
		const res = await Settings.GET(new Request("http://localhost/api/app-security/uploads/settings?app=orders-api"));
		expect(res.status).toBe(200);
		expect((await res.json()).data).toMatchObject({ app: "orders-api", canManage: false, reputation: { provider: null, keySet: false } });
		expect((await Settings.GET(new Request("http://localhost/api/app-security/uploads/settings?app=bad'app"))).status).toBe(400);
	});

	it("needs policies.manage to change, refuses malformed input, writes nothing then", async () => {
		as(READ);
		expect((await put({ settings: {} })).status).toBe(403);
		as(MANAGE);
		expect((await put("{nope")).status).toBe(400);
		expect((await put({ settings: { deepScan: { mode: "maybe" } } })).status).toBe(400);
		expect((await put({ settings: {}, reputation: { provider: "evil" } })).status).toBe(400);
		expect((await put({ app: "orders-api", settings: { rules: [] } })).status).toBe(400);
		expect(prisma.uploadProtectionSetting.upsert).not.toHaveBeenCalled();
	});

	it("stores the reputation key encrypted, never returns or audits it, and audits the change", async () => {
		as(MANAGE);
		const res = await put({ settings: { deepScan: { mode: "block", clamav: "tcp:clamav:3310", reputation: true } }, reputation: { provider: "virustotal", key: SECRET } });
		expect(res.status).toBe(200);
		const text = await res.text();
		expect(text).not.toContain(SECRET);
		expect(JSON.parse(text).data.reputation).toEqual({ provider: "virustotal", keySet: true });
		const stored = rows.get("cfg_a|") as Record<string, unknown>;
		expect(stored.reputationKeyEnc).toBeTruthy();
		expect(stored.reputationKeyEnc).not.toContain(SECRET);
		const audit = (recordAuditEvent as jest.Mock).mock.calls[0][0];
		expect(audit).toMatchObject({ action: "uploads.settings.update", targetType: "environment", metadata: { reputationKey: "replaced", reputationProvider: "virustotal" } });
		expect(JSON.stringify(audit)).not.toContain(SECRET);
		expect(() => safeMetadata(audit.metadata)).not.toThrow();
		// The signed config: the deep scan with reputation ready, never the key.
		const signed = await signedUploadsFor("cfg_a", "orders-api");
		expect(signed?.deepScan).toMatchObject({ mode: "block", clamav: { address: "tcp:clamav:3310" }, reputation: true });
		expect(JSON.stringify(signed)).not.toContain(SECRET);
	});

	it("keeps an app's overrides apart from the environment's", async () => {
		as(MANAGE);
		await put({ settings: { allow: ["image"], deepScan: { mode: "monitor" } } });
		await put({ app: "orders-api", settings: { deepScan: { mode: "block" }, routes: [{ route: "/api/avatar", maxBytes: 10 }] } });
		const { data } = await (await Settings.GET(new Request("http://localhost/api/app-security/uploads/settings?app=orders-api"))).json();
		expect(data.effective).toMatchObject({ allow: ["image"], deepScan: { mode: "block" }, routes: [{ route: "/api/avatar", maxBytes: 10 }] });
		expect((await signedUploadsFor("cfg_a", "billing"))?.deepScan.mode).toBe("monitor");
	});
});

describe("test connection", () => {
	it("needs policies.manage; the hosted edition never connects to the scanner", async () => {
		as(READ);
		expect((await TEST(json("http://localhost/api/app-security/uploads/test", "POST", {}))).status).toBe(403);
		as(MANAGE);
		const res = await TEST(json("http://localhost/api/app-security/uploads/test", "POST", { address: "tcp:10.0.0.5:3310" }));
		const { data } = await res.json();
		expect(data).toMatchObject({ direct: null, saas: true });
		expect(data.testId).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
		expect(mockPing).not.toHaveBeenCalled();
		expect((await signedUploadsFor("cfg_a", "x"))?.deepScan.testId).toBe(data.testId);
		expect((recordAuditEvent as jest.Mock).mock.calls[0][0]).toMatchObject({ action: "uploads.scanner.test", metadata: { direct: "not_run" } });
	});

	it("self-hosted also pings the address itself", async () => {
		as(MANAGE);
		mockLicense.mockReturnValue(true);
		const { data } = await (await TEST(json("http://localhost/api/app-security/uploads/test", "POST", { address: "tcp:clamav:3310" }))).json();
		expect(mockPing).toHaveBeenCalledWith("tcp:clamav:3310");
		expect(data.direct).toMatchObject({ ok: false });
	});
});

describe("status and actions", () => {
	it("says the scanner status in a sentence", async () => {
		as(READ);
		const { data } = await (await STATUS(new Request("http://localhost/api/app-security/uploads/status"))).json();
		expect(data.statuses[0].text).toBe("ClamAV unreachable for 10 min on payments-api — uploads are being allowed (fail-open).");
		expect(data.statuses[0].fix).toBeTruthy();
	});

	it("allows a type on a route and marks a file safe, with manage only", async () => {
		as(READ);
		expect((await ACTION(json("http://localhost/api/app-security/uploads/actions", "POST", { action: "mark_safe", sha256: "a".repeat(64) }))).status).toBe(403);
		as(MANAGE);
		expect((await ACTION(json("http://localhost/api/app-security/uploads/actions", "POST", { action: "allow_type", route: "nope", type: "pe" }))).status).toBe(400);
		expect((await ACTION(json("http://localhost/api/app-security/uploads/actions", "POST", { app: "orders-api", action: "allow_type", route: "/api/tools", type: "pe" }))).status).toBe(200);
		expect((await ACTION(json("http://localhost/api/app-security/uploads/actions", "POST", { app: "orders-api", action: "mark_safe", sha256: "a".repeat(64) }))).status).toBe(200);
		const signed = await signedUploadsFor("cfg_a", "orders-api");
		expect(signed?.routes).toEqual([{ route: "/api/tools", allow: ["pe"] }]);
		expect(signed?.trusted).toEqual(["a".repeat(64)]);
		expect((recordAuditEvent as jest.Mock).mock.calls.map((c) => c[0].action)).toEqual(["uploads.allow_type", "uploads.mark_safe"]);
	});
});

describe("POST /api/rasp/upload-reputation", () => {
	const ask = (body: unknown) => REPUTATION(json("http://localhost/api/rasp/upload-reputation", "POST", body));
	it("takes an API key and a hash only", async () => {
		(resolveRequestAuth as jest.Mock).mockResolvedValue([null, { via: "session", databaseConfigId: "cfg_a" }]);
		expect((await ask({ sha256: "a".repeat(64) })).status).toBe(401);
		(resolveRequestAuth as jest.Mock).mockResolvedValue([null, { via: "apiKey", databaseConfigId: "cfg_a" }]);
		expect((await ask({ sha256: "not-a-hash" })).status).toBe(400);
		expect((await ask("{bad")).status).toBe(400);
		expect((await ask({ sha256: "a".repeat(64) })).status).toBe(404);
	});

	it("answers the provider's verdict with the stored key, which it never returns", async () => {
		as(MANAGE);
		await put({ settings: {}, reputation: { provider: "malwarebazaar", key: SECRET } });
		(resolveRequestAuth as jest.Mock).mockResolvedValue([null, { via: "apiKey", databaseConfigId: "cfg_a" }]);
		mockLookup.mockResolvedValue("malicious");
		const res = await ask({ sha256: "A".repeat(64) });
		const text = await res.text();
		expect(JSON.parse(text)).toEqual({ verdict: "malicious" });
		expect(text).not.toContain(SECRET);
		expect(mockLookup.mock.calls[0][0]).toBe("cfg_a");
		expect(mockLookup.mock.calls[0][1]).toEqual({ provider: "malwarebazaar", key: SECRET });
		expect(mockLookup.mock.calls[0][2]).toBe("a".repeat(64));
		const { ReputationUnavailable } = jest.requireActual("@/lib/security/uploads/reputation");
		mockLookup.mockRejectedValue(new ReputationUnavailable());
		expect((await ask({ sha256: "a".repeat(64) })).status).toBe(503);
	});
});
