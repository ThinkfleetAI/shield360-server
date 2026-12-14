/**
 * @jest-environment node
 *
 * SHIELD: virtual patching, OS layer — /api/security/virtual-patching/containment.
 * Reading needs the Known CVEs read permission and only ever reads the
 * caller's current environment; Protect and the allow list need
 * policies.manage, parse JSON safely (400), validate identifiers and every
 * entry (400), refuse an advisory that does not affect an OS package of the
 * asset (404), make block a confirmed second step (409), only switch off what
 * they switched on (409), stop on a change freeze (423), and audit.
 */
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null), withLicensedChange: (handler: unknown) => handler }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined), withAccessLog: (_a: unknown, handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/billing/app-protection", () => ({ refuseUnprotectedApp: jest.fn(async () => null) }));
jest.mock("@/lib/security/patch-feed/exposure-read", () => ({ readExposures: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: { findUnique: jest.fn() },
		policyChangeControl: { findUnique: jest.fn(async () => null) },
		containmentPolicy: { findUnique: jest.fn(), upsert: jest.fn(async () => ({})) },
		virtualPatchProtection: { findUnique: jest.fn(), findMany: jest.fn(), upsert: jest.fn(async () => ({})), update: jest.fn(async () => ({})) },
	},
}));

import { GET, PATCH, POST } from "@/app/api/security/virtual-patching/containment/route";
import { recordAuditEvent } from "@/lib/audit/route";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import prisma from "@/lib/prisma";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { readExposures } from "@/lib/security/patch-feed/exposure-read";

const READ = ["compliance.dataprotection.view"];
const MANAGE = ["compliance.dataprotection.view", "policies.manage"];
const as = (permissions: string[] | null) =>
	(currentPrincipal as jest.Mock).mockResolvedValue(permissions ? { kind: "user", userId: "u1", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null);

const URL_ = "http://localhost/api/security/virtual-patching/containment";
const send = (method: "POST" | "PATCH", body: unknown) =>
	(method === "POST" ? POST : PATCH)(new Request(URL_, { method, body: typeof body === "string" ? body : JSON.stringify(body), headers: { "Content-Type": "application/json" } }));

const osAsset = { kind: "workload", name: "api", ecosystem: "debian:12", package: "openssl", version: "3.0.11-1", status: "affected" };
const MONITOR = { advisory: "CVE-2026-0001", asset: "api", mode: "monitor" };

const policy = (mode: string) => ({ id: "p1", databaseConfigId: "cfg_a", target: "api", mode, learnUntil: null, learningHours: 24, allow: {}, learned: {}, reported: {}, reportedAt: null });

beforeEach(() => {
	jest.clearAllMocks();
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_a"]);
	(prisma.databaseConfig.findUnique as jest.Mock).mockResolvedValue({ projectId: "proj_a", project: { organisationId: "org_a" } });
	(readExposures as jest.Mock).mockResolvedValue({ exposures: [{ advisory: "CVE-2026-0001", assets: [osAsset, { ...osAsset, name: "shop", ecosystem: "npm" }] }] });
	(prisma.containmentPolicy.findUnique as jest.Mock).mockResolvedValue(null);
	(prisma.virtualPatchProtection.findUnique as jest.Mock).mockResolvedValue(null);
	(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue([]);
	(intelligenceDataCollector as jest.Mock).mockResolvedValue({ data: [] });
	(prisma.policyChangeControl.findUnique as jest.Mock).mockResolvedValue(null);
});

describe("POST (Protect)", () => {
	it("needs policies.manage", async () => {
		as(READ);
		expect((await send("POST", MONITOR)).status).toBe(403);
		expect(prisma.containmentPolicy.upsert).not.toHaveBeenCalled();
	});

	it("is 400 for malformed JSON and bad fields, writing nothing", async () => {
		as(MANAGE);
		expect((await send("POST", "{nope")).status).toBe(400);
		expect((await send("POST", { ...MONITOR, asset: "a'b" })).status).toBe(400);
		expect((await send("POST", { ...MONITOR, mode: "kill" })).status).toBe(400);
		expect((await send("POST", { ...MONITOR, layer: "sdk" })).status).toBe(400);
		expect(prisma.containmentPolicy.upsert).not.toHaveBeenCalled();
	});

	it("is 404 unless the advisory affects an OS package of the asset here", async () => {
		as(MANAGE);
		expect((await send("POST", { ...MONITOR, asset: "shop" })).status).toBe(404);
		expect((await send("POST", { ...MONITOR, advisory: "CVE-2026-9999" })).status).toBe(404);
		expect(readExposures).toHaveBeenCalledWith("cfg_a", expect.any(Date));
	});

	it("switches containment on in monitor with a learning period, records it and audits it", async () => {
		as(MANAGE);
		const res = await send("POST", MONITOR);
		expect(res.status).toBe(200);
		expect((await res.json()).data).toMatchObject({ changed: true, mode: "monitor", viaFlow: true });
		const upsert = (prisma.containmentPolicy.upsert as jest.Mock).mock.calls[0][0];
		expect(upsert.where).toEqual({ databaseConfigId_target: { databaseConfigId: "cfg_a", target: "api" } });
		expect(upsert.create).toMatchObject({ mode: "monitor", enabledByUserId: "u1" });
		expect(upsert.create.learnUntil.getTime()).toBeGreaterThan(Date.now() + 23 * 3_600_000);
		expect((prisma.virtualPatchProtection.upsert as jest.Mock).mock.calls[0][0].create).toMatchObject({ databaseConfigId: "cfg_a", advisory: "CVE-2026-0001", asset: "api", layer: "containment", mode: "monitor", previous: { mode: "off" } });
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "virtual_patch.protect", metadata: expect.objectContaining({ layer: "containment", modeAfter: "monitor" }) }));
	});

	it("makes block a second, confirmed step", async () => {
		as(MANAGE);
		const first = await send("POST", { ...MONITOR, mode: "block", confirmBlock: true });
		expect(first.status).toBe(409);
		expect((await first.json()).code).toBe("monitor_first");
		(prisma.containmentPolicy.findUnique as jest.Mock).mockResolvedValue(policy("monitor"));
		(prisma.virtualPatchProtection.findUnique as jest.Mock).mockResolvedValue({ id: "r1", mode: "monitor", previous: { mode: "off" }, retiredAt: null });
		const unconfirmed = await send("POST", { ...MONITOR, mode: "block" });
		expect(unconfirmed.status).toBe(409);
		expect((await unconfirmed.json()).code).toBe("confirm_block");
		expect(prisma.containmentPolicy.upsert).not.toHaveBeenCalled();
		const confirmed = await send("POST", { ...MONITOR, mode: "block", confirmBlock: true });
		expect(confirmed.status).toBe(200);
		expect((prisma.containmentPolicy.upsert as jest.Mock).mock.calls[0][0].update).toMatchObject({ mode: "block" });
	});

	it("only switches off what it switched on", async () => {
		as(MANAGE);
		(prisma.containmentPolicy.findUnique as jest.Mock).mockResolvedValue(policy("monitor"));
		const res = await send("POST", { ...MONITOR, mode: "off" });
		expect(res.status).toBe(409);
		expect((await res.json()).code).toBe("not_flow_enabled");
		(prisma.virtualPatchProtection.findUnique as jest.Mock).mockResolvedValue({ id: "r1", mode: "monitor", previous: { mode: "off" }, retiredAt: null });
		expect((await send("POST", { ...MONITOR, mode: "off" })).status).toBe(200);
		expect((prisma.containmentPolicy.upsert as jest.Mock).mock.calls[0][0].update).toMatchObject({ mode: "off" });
		expect((prisma.virtualPatchProtection.update as jest.Mock).mock.calls[0][0].data).toMatchObject({ retiredReason: "off" });
	});

	it("stops on a change freeze (423)", async () => {
		as(MANAGE);
		(prisma.policyChangeControl.findUnique as jest.Mock).mockResolvedValue({ organisationId: "org_a", freezeEnabled: true, freezeStartsAt: null, freezeEndsAt: null, freezeReason: "release", freezeAllowedUserIds: [], commentMode: "off", requireApproval: false, approverUserIds: [] });
		expect((await send("POST", MONITOR)).status).toBe(423);
		expect(prisma.containmentPolicy.upsert).not.toHaveBeenCalled();
	});
});

describe("PATCH (allow list)", () => {
	it("needs policies.manage, and refuses the edit for one bad entry", async () => {
		as(READ);
		expect((await send("PATCH", { target: "api", exec: ["/usr/bin/node"] })).status).toBe(403);
		as(MANAGE);
		expect((await send("PATCH", "{")).status).toBe(400);
		const bad = await send("PATCH", { target: "api", exec: ["/usr/bin/node", "sh -c x"] });
		expect(bad.status).toBe(400);
		expect((await bad.json()).field).toBe("exec");
		expect(prisma.containmentPolicy.upsert).not.toHaveBeenCalled();
	});

	it("replaces the lists in the caller's environment and audits counts only", async () => {
		as(MANAGE);
		const res = await send("PATCH", { target: "api", exec: ["/usr/bin/node"], hosts: ["10.0.0.5:5432"], learningHours: 48 });
		expect(res.status).toBe(200);
		const upsert = (prisma.containmentPolicy.upsert as jest.Mock).mock.calls[0][0];
		expect(upsert.where.databaseConfigId_target.databaseConfigId).toBe("cfg_a");
		expect(upsert.update).toEqual({ allow: { exec: ["/usr/bin/node"], write: [], hosts: ["10.0.0.5:5432"], protectedPaths: [] }, learningHours: 48 });
		const audit = (recordAuditEvent as jest.Mock).mock.calls[0][0];
		expect(audit.action).toBe("virtual_patch.containment_allow");
		expect(JSON.stringify(audit)).not.toContain("/usr/bin/node");
	});
});

describe("GET", () => {
	it("needs the read permission and a valid target", async () => {
		as(null);
		expect((await GET(new Request(`${URL_}?target=api`))).status).toBe(401);
		as(READ);
		expect((await GET(new Request(`${URL_}?target=a%27b`))).status).toBe(400);
		expect((await GET(new Request(URL_))).status).toBe(400);
	});

	it("reads the caller's environment only, events by tenant", async () => {
		as(READ);
		(prisma.containmentPolicy.findUnique as jest.Mock).mockResolvedValue(policy("monitor"));
		(intelligenceDataCollector as jest.Mock).mockResolvedValue({ data: [{ at: "2026-11-24 10:00:00.000", kind: "exec", action: "killed", mechanism: "sigkill", exe: "/bin/sh", parent_exe: "/usr/bin/node", args: "-c *", path: "", dst: "", events: 3 }] });
		const res = await GET(new Request(`${URL_}?target=api`));
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data).toMatchObject({ target: "api", policy: { mode: "monitor" }, canManage: false, events: [{ kind: "exec", action: "killed", exe: "/bin/sh", count: 3 }] });
		expect((prisma.containmentPolicy.findUnique as jest.Mock).mock.calls[0][0].where).toEqual({ databaseConfigId_target: { databaseConfigId: "cfg_a", target: "api" } });
		const [{ query, query_params }, , tenant] = (intelligenceDataCollector as jest.Mock).mock.calls[0];
		expect(tenant).toBe("cfg_a");
		expect(query).toContain("database_config_id = 'cfg_a'");
		expect(query_params).toEqual({ target: "api" });
	});
});
