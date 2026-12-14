/**
 * @jest-environment node
 */

// SHIELD: licensing — PUT /api/license/revocations (Settings → Licence →
// Revocation list). Licence admins only, 400 on malformed input, a list must
// verify and be newer than the one in force, and an accepted list revokes.

jest.mock("@/lib/licensing/keys", () => {
	const { makeTestKeys } = require("../../../../../test-support/licensing");
	const keys = makeTestKeys();
	return { LICENSE_PUBLIC_KEYS: { [keys.kid]: keys.publicSpki }, REVOKED_LICENSE_IDS: new Set(), __testKeys: keys };
});

type Row = { token: string | null; sequence: number | null; source: "upload" | "online" | null; updatedAt: Date | null; refreshedAt: Date | null; refreshError: string | null };
const mockDb = {
	revocations: null as Row | null,
	stored: null as null | { token: string; licenseId: string; uploadedByUserId: string | null; uploadedAt: Date },
};
jest.mock("@/lib/licensing/store", () => ({
	readStoredRevocations: jest.fn(async () => mockDb.revocations),
	saveStoredRevocations: jest.fn(async (input: { token: string; sequence: number; source: "upload" | "online" }) => {
		if (mockDb.revocations?.sequence != null && mockDb.revocations.sequence >= input.sequence) return false;
		mockDb.revocations = { token: input.token, sequence: input.sequence, source: input.source, updatedAt: new Date(), refreshedAt: null, refreshError: null };
		return true;
	}),
	recordRevocationRefresh: jest.fn(async () => undefined),
	deploymentIdOf: jest.fn(async () => "s360d_testinstall"),
	readStoredLicense: jest.fn(async () => mockDb.stored),
	readStoredAddOns: jest.fn(async () => []),
	readPlatformState: jest.fn(async () => ({ firstStartedWithoutLicenseAt: null, firstLicensedAt: new Date(0) })),
	recordStartedWithoutLicense: jest.fn(async (now: Date) => now),
	recordLicensed: jest.fn(async (now: Date) => now),
	countSeatsUsed: jest.fn(async () => 1),
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/access/route-access", () => ({ requireRouteAccess: jest.fn() }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined) }));

import * as keysModule from "@/lib/licensing/keys";
import { PUT } from "@/app/api/license/revocations/route";
import { requireRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { clearLicenseStatusCache } from "@/lib/licensing/status";
import { saveStoredRevocations } from "@/lib/licensing/store";
import { getCurrentUser } from "@/lib/session";
import { makeLicense, makeRevocations, makeTestKeys, type TestKeys } from "../../../../../test-support/licensing";

const keys = (keysModule as unknown as { __testKeys: TestKeys }).__testKeys;
const user = getCurrentUser as jest.Mock;
const access = requireRouteAccess as jest.Mock;
const audit = recordAuditEvent as jest.Mock;
const save = saveStoredRevocations as jest.Mock;
const ENV_KEYS = ["SHIELD360_DEPLOYMENT", "SHIELD360_EDITION", "SHIELD360_PLATFORM_ADMINS", "SHIELD360_PLATFORM_ADMIN_USER_IDS", "SHIELD360_LICENSE_REVOCATION_URL", "SHIELD360_LICENSE_REVOCATION_FILE"];
const saved: Record<string, string | undefined> = {};
const NOW = Date.now();

beforeAll(() => ENV_KEYS.forEach((k) => (saved[k] = process.env[k])));
afterAll(() => ENV_KEYS.forEach((k) => (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]))));

beforeEach(() => {
	jest.clearAllMocks();
	ENV_KEYS.forEach((k) => delete process.env[k]);
	process.env.SHIELD360_DEPLOYMENT = "self-hosted";
	mockDb.revocations = null;
	mockDb.stored = null;
	clearLicenseStatusCache();
	user.mockResolvedValue({ id: "u1", email: "owner@acme.test" });
	access.mockResolvedValue(null);
});

const put = (body: string) =>
	PUT(new Request("http://x/api/license/revocations", { method: "PUT", headers: { "content-type": "application/json" }, body }));

describe("PUT /api/license/revocations", () => {
	it("is refused where no license is used", async () => {
		delete process.env.SHIELD360_DEPLOYMENT;
		expect((await put(JSON.stringify({ list: makeRevocations(keys) }))).status).toBe(409);
		expect(save).not.toHaveBeenCalled();
	});

	it("refuses anyone without the license permission, and audits it", async () => {
		access.mockResolvedValue(Response.json({ err: "no" }, { status: 403 }));
		const res = await put(JSON.stringify({ list: makeRevocations(keys) }));
		expect(res.status).toBe(403);
		expect(access).toHaveBeenCalledWith("billing.manage", expect.anything());
		expect(save).not.toHaveBeenCalled();
		expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "license.revocations.update", metadata: { outcome: "denied", status: 403 } }));
	});

	it("refuses an owner who is not a platform admin where those are named", async () => {
		process.env.SHIELD360_PLATFORM_ADMINS = "ops@acme.test";
		process.env.SHIELD360_PLATFORM_ADMIN_USER_IDS = "u-admin";
		expect((await put(JSON.stringify({ list: makeRevocations(keys) }))).status).toBe(403);
		expect(save).not.toHaveBeenCalled();
	});

	it.each([
		["malformed JSON", "{not json"],
		["an array", "[]"],
		["no list", JSON.stringify({})],
		["an empty list", JSON.stringify({ list: "  " })],
		["a list that is not a string", JSON.stringify({ list: 42 })],
		["something that is not a list", JSON.stringify({ list: "S360R1.nope" })],
		["a license instead of a list", JSON.stringify({ list: makeLicense(makeTestKeys()) })],
	])("answers 400 to %s", async (_label, body) => {
		expect((await put(body)).status).toBe(400);
		expect(save).not.toHaveBeenCalled();
	});

	it("answers 400 to a list with a bad signature or an unknown kid", async () => {
		const forged = await put(JSON.stringify({ list: makeRevocations(makeTestKeys(keys.kid)) }));
		expect(forged.status).toBe(400);
		expect((await forged.json()).reason).toBe("bad_signature");
		const stranger = await put(JSON.stringify({ list: makeRevocations(makeTestKeys("other-kid")) }));
		expect((await stranger.json()).reason).toBe("unknown_key");
		expect(save).not.toHaveBeenCalled();
	});

	it("saves a newer list, audits its sequence (not the ids) and revokes the license on it", async () => {
		mockDb.stored = { token: makeLicense(keys, { licenseId: "lic_customer" }), licenseId: "lic_customer", uploadedByUserId: null, uploadedAt: new Date() };
		const list = makeRevocations(keys, { revoked: ["lic_customer"] }, NOW);
		const res = await put(JSON.stringify({ list }));
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data).toMatchObject({ state: "invalid", reason: "revoked", revocations: { list: { source: "upload", sequence: NOW, count: 1 } } });
		expect(save).toHaveBeenCalledWith(expect.objectContaining({ token: list, sequence: NOW, source: "upload", updatedByUserId: "u1" }));
		const event = audit.mock.calls.find(([e]) => e.action === "license.revocations.update")?.[0];
		expect(event.metadata).toEqual({ sequence: NOW, issuedAt: new Date(NOW).toISOString(), kid: keys.kid, count: 1 });
		expect(JSON.stringify(event)).not.toContain(list);
	});

	it("refuses a list that is not newer than the one in force (no rollback)", async () => {
		mockDb.revocations = {
			token: makeRevocations(keys, { revoked: ["lic_customer"] }, NOW),
			sequence: NOW,
			source: "upload",
			updatedAt: new Date(),
			refreshedAt: null,
			refreshError: null,
		};
		const older = await put(JSON.stringify({ list: makeRevocations(keys, { revoked: [] }, NOW - 60_000) }));
		expect(older.status).toBe(409);
		expect((await older.json()).reason).toBe("older");
		const same = await put(JSON.stringify({ list: makeRevocations(keys, { revoked: [] }, NOW) }));
		expect(same.status).toBe(409);
		expect(save).not.toHaveBeenCalled();
	});
});
