/**
 * @jest-environment node
 *
 * SHIELD: POST /api/visibility/extension — one browser extension for the
 * Computer page. The real route-access wrapper runs, so a role without the
 * Computer page's permission is refused; the device is read within the
 * caller's own environment, and its token hash never leaves the server.
 */
jest.mock("@/lib/rbac/permissions", () => ({
	currentPrincipal: jest.fn(),
	allowsOrganisationWide: (grants: { permissions: Set<string> }, key: string) => grants.permissions.has(key),
}));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn().mockResolvedValue(null) }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/platform/collector/enforcement-store", () => ({ effectiveEnforcementPolicy: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { collectorDevice: { findMany: jest.fn() } } }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { POST } from "@/app/api/visibility/extension/route";
import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { effectiveEnforcementPolicy } from "@/lib/platform/collector/enforcement-store";

const m = getMessage();
const principal = currentPrincipal as jest.Mock;
const tenant = resolveCollectorTenant as jest.Mock;
const collector = intelligenceDataCollector as jest.Mock;
const enforcement = effectiveEnforcementPolicy as jest.Mock;
const findMany = (prisma as unknown as { collectorDevice: { findMany: jest.Mock } }).collectorDevice.findMany;

const HOST = "browser:3f2b6c1e-8a1d-4f7e-9b2a-0c1d2e3f4a5b";
const DEVICE = {
	id: "dev_1",
	databaseConfigId: "cfg_a",
	tokenHash: "f".repeat(64),
	installKeyId: "key_1",
	hostname: HOST,
	username: "ana@acme.com",
	osType: "chrome",
	arch: "",
	collectorVersion: "extension/1.4.2",
	kind: "browser",
	enrolledAt: new Date("2026-09-01T00:00:00Z"),
	lastSeenAt: new Date("2026-09-30T08:00:00Z"),
	revokedAt: null,
	updatedAt: new Date(),
};
const DEVICES = [DEVICE, { ...DEVICE, id: "dev_b", databaseConfigId: "cfg_b" }];

const call = (body: unknown) =>
	(POST as unknown as (r: Request) => Promise<Response>)(
		new Request("http://localhost/api/visibility/extension", {
			method: "POST",
			body: typeof body === "string" ? body : JSON.stringify(body),
		})
	);

beforeEach(() => {
	jest.clearAllMocks();
	principal.mockResolvedValue({ kind: "user", userId: "u-1", organisationId: "org-1", permissions: new Set(["metrics.read"]) });
	tenant.mockResolvedValue([null, "cfg_a"]);
	// Behaves like the database: filters by where, returns only the selected fields.
	findMany.mockImplementation(async ({ where, select }: { where: Record<string, string>; select: Record<string, boolean> }) =>
		DEVICES.filter((d) => d.databaseConfigId === where.databaseConfigId && d.hostname === where.hostname).map((d) =>
			Object.fromEntries(Object.entries(d).filter(([k]) => select[k]))
		)
	);
	enforcement.mockResolvedValue({ view: { aiGuard: "warn", aiGuardKinds: {}, aiTools: { default: "allow" }, aiWarnOverride: true } });
	collector.mockResolvedValue({ data: [{ outcome: "blocked", client: "chatgpt-web", n: 2, last: 1790000000 }] });
});

describe("POST /api/visibility/extension", () => {
	it("refuses a role without the Computer page's permission", async () => {
		principal.mockResolvedValue({ kind: "user", userId: "u-1", organisationId: "org-1", permissions: new Set(["costs.read"]) });
		const res = await call({ host: HOST });
		expect(res.status).toBe(403);
		expect(findMany).not.toHaveBeenCalled();
	});

	it("refuses a caller with no environment", async () => {
		tenant.mockResolvedValue(["No database configuration is selected.", null]);
		expect((await call({ host: HOST })).status).toBe(403);
		expect(findMany).not.toHaveBeenCalled();
	});

	it.each([[{}], [{ host: "ana-macbook" }], [{ host: "browser:a'b" }], [{ host: 7 }], ["not json"]])("400s an invalid host %p", async (body) => {
		const res = await call(body);
		expect(res.status).toBe(400);
		expect((await res.json()).err).toBe(m.EXTENSION_DEVICE_INVALID_HOST);
		expect(findMany).not.toHaveBeenCalled();
	});

	it("404s a device that is not enrolled in the caller's environment", async () => {
		const res = await call({ host: "browser:0000-unknown" });
		expect(res.status).toBe(404);
		expect((await res.json()).err).toBe(m.EXTENSION_DEVICE_NOT_FOUND);
	});

	it("reads only the caller's environment, even when another has the same host", async () => {
		tenant.mockResolvedValue([null, "cfg_c"]);
		expect((await call({ host: HOST })).status).toBe(404);
		expect(findMany.mock.calls[0][0].where).toEqual({ databaseConfigId: "cfg_c", hostname: HOST });
	});

	it("returns status, policy and decisions, without the token hash", async () => {
		const res = await call({ host: HOST, timeLimit: { start: "2026-09-23T00:00:00Z", end: "2026-09-30T00:00:00Z" } });
		expect(res.status).toBe(200);
		const json = await res.json();
		const text = JSON.stringify(json);
		expect(text).not.toContain("tokenHash");
		expect(text).not.toContain("f".repeat(64));
		const { data } = json;
		expect(data.device).toEqual(expect.objectContaining({ id: "dev_1", username: "ana@acme.com", osType: "chrome", kind: "browser" }));
		expect(data.device.databaseConfigId).toBeUndefined();
		expect(data.policy).toEqual(expect.objectContaining({ sensitiveDefault: "warn", aiToolsDefault: "allow", warnOverride: true }));
		expect(data.decisions).toEqual(expect.objectContaining({ total: 2 }));
		expect(enforcement).toHaveBeenCalledWith("cfg_a");
		const sql = collector.mock.calls[0][0].query as string;
		expect(sql).toContain("'cfg_a'");
		expect(sql).toContain(`host_name = '${HOST}'`);
		expect(collector.mock.calls[0][2]).toBe("cfg_a");
	});

	it("still answers when the decisions or the policy cannot be read", async () => {
		collector.mockResolvedValue({ err: "connection refused" });
		enforcement.mockRejectedValue(new Error("db down"));
		const res = await call({ host: HOST });
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data.decisions).toBeNull();
		expect(data.policy).toBeNull();
		expect(data.device.id).toBe("dev_1");
	});

	it("400s a backwards time range", async () => {
		expect((await call({ host: HOST, timeLimit: { start: "2026-09-30", end: "2026-09-01" } })).status).toBe(400);
	});
});
