/**
 * @jest-environment node
 *
 * SHIELD: runtime protection (RASP) — an app's settings routes. Reading needs
 * Data protection, changing needs policies.manage; the environment is the
 * caller's current one and must belong to their organisation (another
 * project's config is refused); malformed JSON and bad fields are 400 and
 * write nothing; every change is audited with the settings before and after.
 * The report route reads the caller's own tenant only.
 */
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null), withLicensedChange: (handler: unknown) => handler }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined), withAccessLog: (_a: unknown, handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/platform/retention/store", () => ({ contentPolicyFor: jest.fn(async () => ({ settings: { storeContent: false } })) }));
jest.mock("@/lib/security/rasp/report", () => ({ getRaspReport: jest.fn(async () => ({ app: "orders-api", unavailable: [] })) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
// SHIELD: free app protection — the free tool's protected apps (the hosted rule is tested in lib/base316/app-protection.test.ts).
const mockRefuseApp = jest.fn(async (..._args: unknown[]): Promise<Response | null> => null);
jest.mock("@/lib/billing/app-protection", () => ({ refuseUnprotectedApp: (...args: unknown[]) => mockRefuseApp(...args) }));
const mockKey = jest.fn();
jest.mock("@/lib/platform/ai-code/attestation", () => ({ getAttestationKey: (...args: unknown[]) => mockKey(...args) }));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: { findUnique: jest.fn() },
		raspSetting: { findUnique: jest.fn(), upsert: jest.fn() }, raspEnvironmentDefaults: { findUnique: jest.fn(async () => null) }, edgeSettings: { findUnique: jest.fn(async () => null) },
	},
}));

import * as Settings from "@/app/api/app-security/rasp/route";
import { POST as REPORT } from "@/app/api/app-security/rasp/report/route";
import { safeMetadata } from "@/lib/audit/record";
import { recordAuditEvent } from "@/lib/audit/route";
import prisma from "@/lib/prisma";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { getRaspReport } from "@/lib/security/rasp/report";

const READ = ["compliance.dataprotection.view"];
const MANAGE = ["compliance.dataprotection.view", "policies.manage"];
const as = (permissions: string[] | null, organisationId = "org_a") =>
	(currentPrincipal as jest.Mock).mockResolvedValue(permissions ? { kind: "user", userId: "u1", organisationId, roleKey: "custom", permissions: new Set(permissions) } : null);

const get = (app = "orders-api") => Settings.GET(new Request(`http://localhost/api/app-security/rasp?app=${encodeURIComponent(app)}`));
const put = (body: unknown) =>
	Settings.PUT(new Request("http://localhost/api/app-security/rasp", { method: "PUT", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "Content-Type": "application/json" } }));

const VALID = {
	app: "orders-api",
	enabled: true,
	killSwitch: false,
	snippets: false,
	mode: "monitor",
	attacks: { sql_injection: "block", xss: "monitor", ssrf: "off" },
	allow: { commands: ["git", "git"], outboundHosts: ["API.Example.com", "*.example.org"], fileRoots: ["/srv/app/uploads", "C:\\app\\data"] },
};

const stored = (over: Record<string, unknown> = {}) => ({
	app: "orders-api",
	enabled: true,
	killSwitch: false,
	snippets: false,
	mode: "monitor",
	attacks: {},
	allowCommands: [],
	allowHosts: [],
	allowFileRoots: [],
	updatedAt: new Date("2026-10-29T00:00:00Z"),
	...over,
});

beforeEach(() => {
	jest.clearAllMocks();
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_a"]);
	(prisma.databaseConfig.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: { id: string } }) =>
		where.id === "cfg_a" ? { projectId: "proj_a", project: { organisationId: "org_a" } } : { projectId: "proj_b", project: { organisationId: "org_b" } }
	);
	(prisma.raspSetting.findUnique as jest.Mock).mockResolvedValue(null);
	(prisma.raspSetting.upsert as jest.Mock).mockImplementation(async ({ create }: { create: Record<string, unknown> }) => ({ ...create, updatedAt: new Date() }));
});

describe("GET /api/app-security/rasp", () => {
	it("needs Data protection", async () => {
		as(null);
		expect((await get()).status).toBe(401);
		as(["metrics.read"]);
		expect((await get()).status).toBe(403);
	});

	it("answers the defaults for an app with no settings, and what the caller may do", async () => {
		as(READ);
		const res = await get();
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data).toMatchObject({ saved: false, canManage: false, storesContent: false, settings: { app: "orders-api", enabled: true, killSwitch: false, mode: "monitor", attacks: {} } });
		expect(prisma.raspSetting.findUnique).toHaveBeenCalledWith({ where: { databaseConfigId_app: { databaseConfigId: "cfg_a", app: "orders-api" } } });
	});

	it("hands out the environment's public key (JWK) to pin, never the private half", async () => {
		const { generateKeyPairSync } = await import("crypto");
		const { publicKey, privateKey } = generateKeyPairSync("ed25519");
		mockKey.mockResolvedValue({ keyId: "kid_a", publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(), privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString() });
		as(READ);
		const { data } = await (await get()).json();
		expect(mockKey).toHaveBeenCalledWith("cfg_a");
		expect(data.publicKey).toMatchObject({ kty: "OKP", crv: "Ed25519", kid: "kid_a", alg: "EdDSA" });
		expect(data.publicKey.d).toBeUndefined();
		expect(JSON.stringify(data)).not.toContain("PRIVATE KEY");
		mockKey.mockRejectedValue(new Error("down"));
		expect((await (await get()).json()).data.publicKey).toBeNull();
	});

	it("needs a well-formed app", async () => {
		as(READ);
		expect((await get("bad'app")).status).toBe(400);
	});

	// SHIELD: RASP allow-list targets — the toggle is a settings change like any other: policies.manage, audited.
	it("switches Report allow-list targets only for a caller with policies.manage", async () => {
		as(READ);
		expect((await put({ ...VALID, reportTargets: true })).status).toBe(403);
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
		as(MANAGE);
		expect((await put({ ...VALID, reportTargets: "yes" })).status).toBe(400);
		const res = await put({ ...VALID, reportTargets: true });
		expect(res.status).toBe(200);
		expect((prisma.raspSetting.upsert as jest.Mock).mock.calls[0][0].create).toMatchObject({ reportTargets: true });
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ after: expect.objectContaining({ reportTargets: true }) }) }));
	});

	it("keeps Report allow-list targets off when the request leaves it out", async () => {
		as(MANAGE);
		await put(VALID);
		expect((prisma.raspSetting.upsert as jest.Mock).mock.calls[0][0].create).toMatchObject({ reportTargets: false });
	});

	it("refuses a config of another organisation's project", async () => {
		as(MANAGE);
		(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_b"]);
		expect((await get()).status).toBe(403);
		expect(prisma.raspSetting.findUnique).not.toHaveBeenCalled();
	});
});

describe("PUT /api/app-security/rasp", () => {
	it("needs policies.manage", async () => {
		as(READ);
		expect((await put(VALID)).status).toBe(403);
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
	});

	it("answers 400 to malformed JSON and writes nothing", async () => {
		as(MANAGE);
		expect((await put("{not json")).status).toBe(400);
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
	});

	it.each([
		["no app", { ...VALID, app: "" }],
		["a non-boolean switch", { ...VALID, killSwitch: "yes" }],
		["an off default mode", { ...VALID, mode: "off" }],
		["an unknown attack type", { ...VALID, attacks: { made_up: "block" } }],
		["an unknown mode", { ...VALID, attacks: { sql_injection: "deny" } }],
		["blocking XSS", { ...VALID, attacks: { xss: "block" } }],
		["a command with a path", { ...VALID, allow: { ...VALID.allow, commands: ["/usr/bin/git"] } }],
		["a host with a scheme", { ...VALID, allow: { ...VALID.allow, outboundHosts: ["https://example.com"] } }],
		["a relative file root", { ...VALID, allow: { ...VALID.allow, fileRoots: ["data/uploads"] } }],
		["a file root with ..", { ...VALID, allow: { ...VALID.allow, fileRoots: ["/srv/../etc"] } }],
		["too many entries", { ...VALID, allow: { ...VALID.allow, commands: Array.from({ length: 101 }, (_, i) => `cmd${i}`) } }],
		["an array body", [VALID]],
		["a sink rule with __proto__ in its target", { ...VALID, sinks: [{ id: "sink.x", module: "driver", target: "__proto__", check: "sql" }] }],
		["sink rules that are not a list", { ...VALID, sinks: { id: "sink.x" } }],
		["a relative decoy path", { ...VALID, deception: { paths: ["wp-admin"] } }],
		["a decoy for the whole site", { ...VALID, deception: { paths: ["/"] } }],
		["an unknown decoy action", { ...VALID, deception: { paths: ["/wp-admin"], action: "deny" } }],
		["a decoy TTL out of range", { ...VALID, deception: { paths: ["/wp-admin"], ttlSeconds: 5 } }],
	])("answers 400 to %s", async (_label, body) => {
		as(MANAGE);
		expect((await put(body)).status).toBe(400);
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
	});

	// SHIELD: free app protection — a second app on Free is refused with the upgrade, and nothing is saved.
	it("refuses switching protection on for an app beyond the plan, and saves nothing", async () => {
		as(MANAGE);
		mockRefuseApp.mockResolvedValueOnce(Response.json({ code: "app_protection_limit", upgrade: true }, { status: 402 }));
		const res = await put(VALID);
		expect(res.status).toBe(402);
		expect(await res.json()).toMatchObject({ code: "app_protection_limit", upgrade: true });
		expect(mockRefuseApp).toHaveBeenCalledWith(expect.any(Request), "org_a", "orders-api");
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
		expect(recordAuditEvent).not.toHaveBeenCalled();
	});

	it("never asks when protection is being switched off", async () => {
		as(MANAGE);
		expect((await put({ ...VALID, enabled: false })).status).toBe(200);
		expect(mockRefuseApp).not.toHaveBeenCalled();
	});

	it("saves normalised settings in the caller's own environment and audits before and after", async () => {
		as(MANAGE);
		(prisma.raspSetting.findUnique as jest.Mock).mockResolvedValue(stored({ mode: "block" }));
		const res = await put({ ...VALID, databaseConfigId: "cfg_b" });
		expect(res.status).toBe(200);
		const call = (prisma.raspSetting.upsert as jest.Mock).mock.calls[0][0];
		expect(call.where).toEqual({ databaseConfigId_app: { databaseConfigId: "cfg_a", app: "orders-api" } });
		expect(call.create).toMatchObject({
			databaseConfigId: "cfg_a",
			app: "orders-api",
			mode: "monitor",
			attacks: { sql_injection: "block", xss: "monitor", ssrf: "off" },
			allowCommands: ["git"],
			allowHosts: ["api.example.com", "*.example.org"],
			allowFileRoots: ["/srv/app/uploads", "C:\\app\\data"],
			sinks: [],
			updatedByUserId: "u1",
		});
		expect(recordAuditEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				action: "rasp.settings.update",
				targetType: "app",
				targetId: "orders-api",
				metadata: expect.objectContaining({ tenantId: "cfg_a", before: expect.objectContaining({ mode: "block" }), after: expect.objectContaining({ mode: "monitor" }) }),
			})
		);
	});

	it("saves decoy paths and audits them before and after", async () => {
		as(MANAGE);
		(prisma.raspSetting.findUnique as jest.Mock).mockResolvedValue(stored());
		const res = await put({ ...VALID, deception: { paths: ["/wp-admin/", "/.git/config"], action: "block", ttlSeconds: 600 } });
		expect(res.status).toBe(200);
		const call = (prisma.raspSetting.upsert as jest.Mock).mock.calls[0][0];
		expect(call.create.deception).toEqual({ paths: ["/wp-admin", "/.git/config"], action: "block", ttlSeconds: 600 });
		expect((await res.json()).data.settings.deception).toEqual({ paths: ["/wp-admin", "/.git/config"], action: "block", ttlSeconds: 600 });
		const kept = safeMetadata((recordAuditEvent as jest.Mock).mock.calls[0][0].metadata);
		expect(kept.deception).toMatchObject({ before: "off", after: "block 600s, 2 paths", added: 2, removed: 0, a_1: "/wp-admin", a_2: "/.git/config" });
	});

	it("keeps every decoy change in what the audit record stores, even with long paths", async () => {
		as(MANAGE);
		const long = "/" + "a".repeat(255);
		const audited = async (paths: string[]) => {
			jest.clearAllMocks();
			(prisma.raspSetting.findUnique as jest.Mock).mockResolvedValue(stored({ deception: { paths: [long, "/one"], action: "block", ttlSeconds: 600 } }));
			(prisma.raspSetting.upsert as jest.Mock).mockImplementation(async ({ create }: { create: Record<string, unknown> }) => ({ ...create, updatedAt: new Date() }));
			expect((await put({ ...VALID, deception: { paths, action: "block", ttlSeconds: 600 } })).status).toBe(200);
			return safeMetadata((recordAuditEvent as jest.Mock).mock.calls[0][0].metadata).deception as Record<string, unknown>;
		};
		const changed = await audited([long, "/two"]);
		const removed = await audited([long]);
		expect(changed).toMatchObject({ a_1: "/two", r_1: "/one" });
		expect(removed).toMatchObject({ r_1: "/one", added: 0, removed: 1 });
		expect(changed.digestAfter).not.toBe(removed.digestAfter);
		expect(changed.digestBefore).toBe(removed.digestBefore);
	});

	it("records how many changes it could not list, with digests of both lists", async () => {
		as(MANAGE);
		const paths = Array.from({ length: 30 }, (_, i) => `/d${i}`);
		expect((await put({ ...VALID, deception: { paths } })).status).toBe(200);
		const kept = safeMetadata((recordAuditEvent as jest.Mock).mock.calls[0][0].metadata).deception as Record<string, unknown>;
		expect(Object.keys(kept).length).toBeLessThanOrEqual(20);
		expect(kept).toMatchObject({ added: 30, unlisted: 30 - Object.keys(kept).filter((k) => /^[ar]_/.test(k)).length });
		expect(typeof kept.digestAfter).toBe("string");
	});

	it("turns decoys off when none are sent", async () => {
		as(MANAGE);
		(prisma.raspSetting.findUnique as jest.Mock).mockResolvedValue(stored({ deception: { paths: ["/wp-admin"], action: "monitor", ttlSeconds: 900 } }));
		expect((await put(VALID)).status).toBe(200);
		expect((prisma.raspSetting.upsert as jest.Mock).mock.calls[0][0].update.deception).toEqual({});
		expect(safeMetadata((recordAuditEvent as jest.Mock).mock.calls[0][0].metadata).deception).toMatchObject({ before: "monitor 900s, 1 path", after: "off", removed: 1, r_1: "/wp-admin" });
	});

	it("refuses decoy changes without policies.manage", async () => {
		as(READ);
		expect((await put({ ...VALID, deception: { paths: ["/wp-admin"] } })).status).toBe(403);
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
		expect(recordAuditEvent).not.toHaveBeenCalled();
	});

	it("refuses a config of another organisation's project", async () => {
		as(MANAGE);
		(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_b"]);
		expect((await put(VALID)).status).toBe(403);
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
		expect(recordAuditEvent).not.toHaveBeenCalled();
	});
});

describe("POST /api/app-security/rasp/report", () => {
	const WINDOW = { timeLimit: { start: "2026-10-20T00:00:00Z", end: "2026-10-27T00:00:00Z" } };
	const post = (body: string) => REPORT(new Request("http://localhost/api/app-security/rasp/report", { method: "POST", body, headers: { "Content-Type": "application/json" } }));

	it("saves an app's sink rules with its settings", async () => {
		as(MANAGE);
		const rule = { id: "sink.example.query", module: "example-driver", target: "Connection.prototype.query", check: "sql", action: "block" };
		expect((await put({ ...VALID, sinks: [rule] })).status).toBe(200);
		expect((prisma.raspSetting.upsert as jest.Mock).mock.calls[0][0].create.sinks).toEqual([{ ...rule, arg: 0 }]);
	});

	it("needs Data protection and reads the caller's own tenant, whatever the body names", async () => {
		as(["metrics.read"]);
		expect((await post(JSON.stringify({ ...WINDOW, app: "orders-api" }))).status).toBe(403);
		as(READ);
		const res = await post(JSON.stringify({ ...WINDOW, app: "orders-api", tenantId: "cfg_b" }));
		expect(res.status).toBe(200);
		expect((getRaspReport as jest.Mock).mock.calls[0][0]).toBe("cfg_a");
		expect((getRaspReport as jest.Mock).mock.calls[0][2]).toBe("orders-api");
	});

	it("answers 400 without a well-formed app", async () => {
		as(READ);
		for (const body of [JSON.stringify(WINDOW), JSON.stringify({ ...WINDOW, app: "x' OR 1=1 --" }), "{not json"]) expect((await post(body)).status).toBe(400);
		expect(getRaspReport).not.toHaveBeenCalled();
	});
});
