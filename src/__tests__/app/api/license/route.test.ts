/**
 * @jest-environment node
 */

// SHIELD: licensing — /api/license. Who may read and change the licence,
// malformed input, verification before storage, the deployment-managed case,
// and that the audit log never receives the licence itself.

jest.mock("@/lib/licensing/keys", () => {
	const { makeTestKeys } = require("../../../../../test-support/licensing");
	const keys = makeTestKeys();
	return { LICENSE_PUBLIC_KEYS: { [keys.kid]: keys.publicSpki }, REVOKED_LICENSE_IDS: new Set(), __testKeys: keys };
});

type MockStored = { token: string; licenseId: string; uploadedByUserId: string | null; uploadedAt: Date };
const mockDb = { stored: null as null | MockStored, addOns: new Map<string, MockStored>() };
jest.mock("@/lib/licensing/store", () => ({
	// SHIELD: licensing — this install's deployment id.
	deploymentIdOf: jest.fn(async (env: Record<string, string | undefined> = {}) => (env.SHIELD360_DEPLOYMENT_ID || "").trim() || "s360d_testinstall"),
	readStoredLicense: jest.fn(async () => mockDb.stored),
	saveStoredLicense: jest.fn(async (input: { token: string; licenseId: string; uploadedByUserId: string | null }) => {
		mockDb.stored = { ...input, uploadedAt: new Date() };
	}),
	deleteStoredLicense: jest.fn(async () => {
		const had = mockDb.stored !== null;
		mockDb.stored = null;
		return had;
	}),
	// SHIELD: product modules — uploaded module licences.
	readStoredAddOns: jest.fn(async () => Array.from(mockDb.addOns.values())),
	saveStoredAddOn: jest.fn(async (input: { token: string; licenseId: string; uploadedByUserId: string | null }) => {
		mockDb.addOns.set(input.licenseId, { ...input, uploadedAt: new Date() });
	}),
	deleteStoredAddOn: jest.fn(async (licenseId: string) => mockDb.addOns.delete(licenseId)),
	readPlatformState: jest.fn(async () => ({ firstStartedWithoutLicenseAt: null, firstLicensedAt: null })),
	recordStartedWithoutLicense: jest.fn(async (now: Date) => now),
	recordLicensed: jest.fn(async (now: Date) => now),
	countSeatsUsed: jest.fn(async () => 4),
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/access/route-access", () => ({ requireRouteAccess: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({ hasPermission: jest.fn() }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined) }));

import * as keysModule from "@/lib/licensing/keys";
import { DELETE, GET, PUT } from "@/app/api/license/route";
import { requireRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { clearLicenseStatusCache } from "@/lib/licensing/status";
import { saveStoredLicense } from "@/lib/licensing/store";
import { hasPermission } from "@/lib/rbac/permissions";
import { getCurrentUser } from "@/lib/session";
import { makeLicense, makeTestKeys, payloadFor, signLicense, type TestKeys } from "../../../../../test-support/licensing";

const keys = (keysModule as unknown as { __testKeys: TestKeys }).__testKeys;
const user = getCurrentUser as jest.Mock;
const access = requireRouteAccess as jest.Mock;
const permitted = hasPermission as jest.Mock;
const audit = recordAuditEvent as jest.Mock;
const ENV_KEYS = ["SHIELD360_DEPLOYMENT", "SHIELD360_EDITION", "SHIELD360_LICENSE", "SHIELD360_LICENSE_FILE", "SHIELD360_PLATFORM_ADMINS", "SHIELD360_PLATFORM_ADMIN_USER_IDS", "SHIELD360_DEPLOYMENT_ID"];
const saved: Record<string, string | undefined> = {};

beforeAll(() => ENV_KEYS.forEach((k) => (saved[k] = process.env[k])));
afterAll(() => ENV_KEYS.forEach((k) => (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]))));

beforeEach(() => {
	jest.clearAllMocks();
	ENV_KEYS.forEach((k) => delete process.env[k]);
	process.env.SHIELD360_DEPLOYMENT = "self-hosted";
	mockDb.stored = null;
	mockDb.addOns.clear();
	clearLicenseStatusCache();
	user.mockResolvedValue({ id: "u1", email: "owner@acme.test" });
	access.mockResolvedValue(null);
	permitted.mockResolvedValue(true);
});

const put = (body: string) =>
	PUT(new Request("http://x/api/license", { method: "PUT", headers: { "content-type": "application/json" }, body }));
const del = () => DELETE(new Request("http://x/api/license", { method: "DELETE" }));
const get = () => GET(new Request("http://x/api/license"));
const denied = () => Response.json({ err: "Your role does not allow this." }, { status: 403 });

describe("GET /api/license", () => {
	it("needs a session", async () => {
		user.mockResolvedValue(null);
		expect((await get()).status).toBe(401);
	});

	it("says not_required on SaaS, and touches nothing else", async () => {
		delete process.env.SHIELD360_DEPLOYMENT;
		const res = await get();
		expect(await res.json()).toEqual({ data: { required: false, state: "not_required", daysLeft: null, canManage: false } });
		expect(permitted).not.toHaveBeenCalled();
	});

	it("tells any member the state and days left, but not the license", async () => {
		permitted.mockResolvedValue(false);
		mockDb.stored = { token: makeLicense(keys), licenseId: "lic_test_0001", uploadedByUserId: "u1", uploadedAt: new Date() };
		const { data } = await (await get()).json();
		expect(data).toEqual({ required: true, state: "valid", daysLeft: 365, seatsExceeded: false, canManage: false });
	});

	it("gives an owner the summary, never the signature", async () => {
		const token = makeLicense(keys);
		mockDb.stored = { token, licenseId: "lic_test_0001", uploadedByUserId: "u1", uploadedAt: new Date() };
		const res = await get();
		const body = await res.json();
		const text = JSON.stringify(body);
		const { data } = body;
		expect(data).toMatchObject({ canManage: true, source: "upload", license: { licenseId: "lic_test_0001", customer: { name: "Acme Test" } } });
		// SHIELD: licensing — the owner sees the deployment id to register; a member (above) does not.
		expect(data.deploymentId).toBe("s360d_testinstall");
		expect(data.seats).toEqual({ licensed: 10, used: 4, exceeded: false });
		expect(text).not.toContain(token.split(".")[2]);
		expect(permitted).toHaveBeenCalledWith("billing.manage", expect.anything());
	});
});

describe("PUT /api/license", () => {
	it("is refused where no license is used", async () => {
		delete process.env.SHIELD360_DEPLOYMENT;
		expect((await put(JSON.stringify({ license: makeLicense(keys) }))).status).toBe(409);
		expect(saveStoredLicense).not.toHaveBeenCalled();
	});

	it("needs billing.manage, and records the denial", async () => {
		access.mockResolvedValue(denied());
		const res = await put(JSON.stringify({ license: makeLicense(keys) }));
		expect(res.status).toBe(403);
		expect(access).toHaveBeenCalledWith("billing.manage", expect.anything());
		expect(saveStoredLicense).not.toHaveBeenCalled();
		expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "license.update", metadata: expect.objectContaining({ outcome: "denied" }) }));
	});

	it("also needs a platform administrator when platform administrators are configured", async () => {
		process.env.SHIELD360_PLATFORM_ADMINS = "ops@acme.test";
		process.env.SHIELD360_PLATFORM_ADMIN_USER_IDS = "u2";
		const res = await put(JSON.stringify({ license: makeLicense(keys) }));
		expect(res.status).toBe(403);
		expect(saveStoredLicense).not.toHaveBeenCalled();
		user.mockResolvedValue({ id: "u2", email: "OPS@acme.test" });
		expect((await put(JSON.stringify({ license: makeLicense(keys) }))).status).toBe(200);
	});

	it.each(["{", "not json", ""])("answers malformed JSON %p with 400", async (body) => {
		expect((await put(body)).status).toBe(400);
		expect(saveStoredLicense).not.toHaveBeenCalled();
	});

	it.each([["null"], ["[]"], ['"S360L1.a.b"'], ["{}"], ['{"license":42}'], ['{"license":"  "}']])(
		"answers %s with 400",
		async (body) => {
			expect((await put(body)).status).toBe(400);
			expect(saveStoredLicense).not.toHaveBeenCalled();
		}
	);

	it("verifies before storing: a license from another key is refused with its reason", async () => {
		const res = await put(JSON.stringify({ license: makeLicense(makeTestKeys("other")) }));
		expect(res.status).toBe(400);
		expect((await res.json()).reason).toBe("unknown_key");
		expect(saveStoredLicense).not.toHaveBeenCalled();
	});

	it("refuses a license bound to another deployment", async () => {
		process.env.SHIELD360_DEPLOYMENT_ID = "here";
		const res = await put(JSON.stringify({ license: makeLicense(keys, { deploymentId: "elsewhere" }) }));
		expect(res.status).toBe(400);
		expect((await res.json()).reason).toBe("deployment_mismatch");
	});

	it("stores a valid license and audits its id, customer and expiry — never the license", async () => {
		const token = makeLicense(keys, { licenseId: "lic_acme_1" });
		const res = await put(JSON.stringify({ license: `${token}\n` }));
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data).toMatchObject({ state: "valid", source: "upload", license: { licenseId: "lic_acme_1" } });
		expect(saveStoredLicense).toHaveBeenCalledWith({ token, licenseId: "lic_acme_1", uploadedByUserId: "u1" });
		const event = audit.mock.calls.map(([e]) => e).find((e) => e.action === "license.update" && !e.metadata?.outcome);
		expect(event.metadata).toEqual({ licenseId: "lic_acme_1", customer: "Acme Test", expiresAt: expect.any(String) });
		const everything = JSON.stringify(audit.mock.calls);
		expect(everything).not.toContain(token);
		expect(everything).not.toContain(token.split(".")[1]);
		expect(everything).not.toContain(token.split(".")[2]);
	});

	it("never audits a rejected license's contents", async () => {
		const forged = makeLicense(makeTestKeys(keys.kid));
		await put(JSON.stringify({ license: forged }));
		const everything = JSON.stringify(audit.mock.calls);
		expect(everything).toContain("bad_signature");
		expect(everything).not.toContain(forged.split(".")[1]);
	});

	it("refuses to change a license the deployment manages", async () => {
		process.env.SHIELD360_LICENSE = makeLicense(keys);
		expect((await put(JSON.stringify({ license: makeLicense(keys) }))).status).toBe(409);
		expect(saveStoredLicense).not.toHaveBeenCalled();
	});

	it("works while the deployment is read-only: that is how a license gets installed", async () => {
		// No licence and no grace: read-only.
		const store = jest.requireMock("@/lib/licensing/store");
		store.readPlatformState.mockResolvedValueOnce({ firstStartedWithoutLicenseAt: null, firstLicensedAt: new Date(0) });
		const res = await put(JSON.stringify({ license: makeLicense(keys) }));
		expect(res.status).toBe(200);
	});
});

describe("DELETE /api/license", () => {
	it("needs billing.manage", async () => {
		access.mockResolvedValue(denied());
		mockDb.stored = { token: makeLicense(keys), licenseId: "lic_test_0001", uploadedByUserId: "u1", uploadedAt: new Date() };
		expect((await del()).status).toBe(403);
		expect(mockDb.stored).not.toBeNull();
	});

	it("removes the uploaded license and audits it without the token", async () => {
		const token = makeLicense(keys);
		mockDb.stored = { token, licenseId: "lic_test_0001", uploadedByUserId: "u1", uploadedAt: new Date() };
		const res = await del();
		expect(res.status).toBe(200);
		expect(mockDb.stored).toBeNull();
		expect(audit).toHaveBeenCalledWith(
			expect.objectContaining({ action: "license.delete", metadata: expect.objectContaining({ licenseId: "lic_test_0001" }) })
		);
		expect(JSON.stringify(audit.mock.calls)).not.toContain(token.split(".")[2]);
		expect((await res.json()).data.state).toBe("install_grace");
	});

	it("refuses when the deployment manages the license", async () => {
		process.env.SHIELD360_LICENSE = makeLicense(keys);
		expect((await del()).status).toBe(409);
	});
});

describe("SHIELD: product modules — module licenses through /api/license", () => {
	const addOn = (overrides: Record<string, unknown> = {}) => {
		const { seats: _s, features: _f, ...rest } = payloadFor(keys);
		return signLicense(keys, { ...rest, v: 2, kind: "addon", licenseId: "lic_addon", modules: ["finance"], ...overrides });
	};
	const delAddOn = (id: string) => DELETE(new Request(`http://x/api/license?licenseId=${encodeURIComponent(id)}`, { method: "DELETE" }));

	it("adds a module license beside the base license instead of replacing it", async () => {
		const base = makeLicense(keys, { modules: ["developer"] });
		mockDb.stored = { token: base, licenseId: "lic_test_0001", uploadedByUserId: "u1", uploadedAt: new Date() };
		const res = await put(JSON.stringify({ license: addOn() }));
		expect(res.status).toBe(200);
		expect(mockDb.stored?.token).toBe(base);
		expect(mockDb.addOns.has("lic_addon")).toBe(true);
		const { data } = await res.json();
		expect(data.modules.granted).toEqual(["developer", "observability", "finance"]);
		expect(saveStoredLicense).not.toHaveBeenCalled();
		const event = audit.mock.calls.find(([e]) => e.action === "license.addon.update")?.[0];
		expect(event).toMatchObject({ targetId: "lic_addon", metadata: { modules: ["finance"] } });
		expect(JSON.stringify(audit.mock.calls)).not.toContain(addOn().split(".")[2]);
	});

	it("accepts a module license even where the deployment manages the base license", async () => {
		process.env.SHIELD360_LICENSE = makeLicense(keys, { modules: ["security"] });
		expect((await put(JSON.stringify({ license: addOn() }))).status).toBe(200);
	});

	it("refuses a module license for another customer", async () => {
		mockDb.stored = { token: makeLicense(keys, { customer: { name: "Acme", id: "acme" } }), licenseId: "lic_test_0001", uploadedByUserId: "u1", uploadedAt: new Date() };
		const res = await put(JSON.stringify({ license: addOn({ customer: { name: "Other", id: "other" } }) }));
		expect(res.status).toBe(400);
		expect((await res.json()).reason).toBe("customer_mismatch");
		expect(mockDb.addOns.size).toBe(0);
	});

	it("needs the same administrator as the base license", async () => {
		access.mockResolvedValue(denied());
		expect((await put(JSON.stringify({ license: addOn() }))).status).toBe(403);
		expect((await delAddOn("lic_addon")).status).toBe(403);
	});

	it("removes one uploaded module license, and answers 404 / 400 for a missing or bad id", async () => {
		await put(JSON.stringify({ license: addOn() }));
		expect((await delAddOn("lic_addon")).status).toBe(200);
		expect(mockDb.addOns.size).toBe(0);
		expect((await delAddOn("lic_addon")).status).toBe(404);
		expect((await delAddOn("../etc")).status).toBe(400);
	});
});
