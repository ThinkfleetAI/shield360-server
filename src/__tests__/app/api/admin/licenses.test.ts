/**
 * @jest-environment node
 */

// SHIELD: licensing — the SaaS licence issuer, /api/admin/licenses. Only a
// platform administrator (SHIELD360_PLATFORM_ADMIN_USER_IDS), only in the cloud
// edition: an organisation owner with every permission is still refused.
// Malformed input is a 400, the licence string never appears in a list or the
// audit log, and every issue and revocation is audited.

type Row = Record<string, any>;
const mockRows: Row[] = [];
// SHIELD: licensing — the SaaS's signed revocation list (license_revocation_lists).
const mockList: { row: Row | null } = { row: null };

jest.mock("@/lib/licensing/keys", () => {
	const { generateKeyPairSync } = jest.requireActual("crypto");
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	return {
		LICENSE_PUBLIC_KEYS: { "2026-09": publicKey.export({ type: "spki", format: "der" }).toString("base64") },
		REVOKED_LICENSE_IDS: new Set<string>(),
		__testPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
	};
});
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseWhenLicenseReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/prisma", () => {
	const match = (row: Row, where: Row = {}): boolean =>
		Object.entries(where).every(([key, value]) => {
			if (key === "OR") return (value as Row[]).some((w) => match(row, w));
			if (value && typeof value === "object" && "not" in value) return row[key] !== value.not;
			return row[key] === value;
		});
	const issuedLicense = {
		create: jest.fn(async ({ data }: { data: Row }) => {
			const row = { id: `c${mockRows.length + 1}`, createdAt: new Date(), revokedAt: null, revokedByUserId: null, revokeReason: null, modules: null, ...data };
			mockRows.push(row);
			return row;
		}),
		findMany: jest.fn(async ({ where, select }: { where?: Row; select?: Row } = {}) => {
			const rows = mockRows.filter((row) => match(row, where));
			return select ? rows.map((row) => Object.fromEntries(Object.keys(select).map((key) => [key, row[key]]))) : rows;
		}),
		findFirst: jest.fn(async ({ where }: { where: Row }) => mockRows.find((row) => match(row, where)) ?? null),
		findUniqueOrThrow: jest.fn(async ({ where }: { where: Row }) => mockRows.find((row) => match(row, where))),
		updateMany: jest.fn(async ({ where, data }: { where: Row; data: Row }) => {
			const rows = mockRows.filter((row) => match(row, where));
			rows.forEach((row) => Object.assign(row, data));
			return { count: rows.length };
		}),
	};
	const licenseRevocationList = {
		findUnique: jest.fn(async () => (mockList.row ? { ...mockList.row } : null)),
		create: jest.fn(async ({ data }: { data: Row }) => {
			if (mockList.row) throw new Error("unique");
			mockList.row = { ...data };
			return mockList.row;
		}),
		updateMany: jest.fn(async ({ where, data }: { where: Row; data: Row }) => {
			if (!mockList.row || !(mockList.row.sequence < where.sequence.lt)) return { count: 0 };
			Object.assign(mockList.row, data);
			return { count: 1 };
		}),
	};
	const client = { issuedLicense, licenseRevocationList, user: { findMany: jest.fn(async () => [{ id: "u-admin", email: "ops@shield360.test", name: null }]) } };
	return { __esModule: true, default: client, prisma: client };
});
const mockAudit = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock("@/lib/audit/record", () => ({
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "u-admin", organisationId: "own-org" })),
	writeAuditEvent: (...a: unknown[]) => mockAudit(...a),
	outcomeOf: (status: number) => (status < 400 ? "success" : status === 403 ? "denied" : "failed"),
}));

import { GET as list, POST as issue } from "@/app/api/admin/licenses/route";
import { GET as getOne } from "@/app/api/admin/licenses/[id]/route";
import { POST as revoke } from "@/app/api/admin/licenses/[id]/revoke/route";
import { GET as revokedIds } from "@/app/api/admin/licenses/revoked/route";
import { GET as publicRevocations } from "@/app/api/licenses/revocations/route";
import { verifyRevocationList } from "@/lib/licensing/revocations";
import { verifyLicense } from "@/lib/licensing/verify";
import { getCurrentUser } from "@/lib/session";
const { __testPem: TEST_PEM, LICENSE_PUBLIC_KEYS: TEST_KEYS } = require("@/lib/licensing/keys");

const user = getCurrentUser as jest.Mock;
const ADMIN = { id: "u-admin", email: "ops@shield360.test" };
const OWNER = { id: "u-owner", email: "owner@acme.test", role: "owner", permissions: ["*"] };
const saved = { ...process.env };

const post = (body: string) =>
	issue(new Request("http://x/api/admin/licenses", { method: "POST", headers: { "content-type": "application/json" }, body }));
const postRevoke = (id: string, body: string) =>
	revoke(new Request(`http://x/api/admin/licenses/${id}/revoke`, { method: "POST", headers: { "content-type": "application/json" }, body }), {
		params: Promise.resolve({ id }),
	});
const VALID = { kind: "base", customerName: "Acme", customerId: "acme-001", seats: 25, modules: ["finance"], expiresAt: "2099-01-01" };

beforeEach(() => {
	jest.clearAllMocks();
	mockRows.length = 0;
	mockList.row = null;
	process.env.SHIELD360_EDITION = "cloud";
	process.env.SHIELD360_PLATFORM_ADMINS = "ops@shield360.test";
	process.env.SHIELD360_PLATFORM_ADMIN_USER_IDS = "u-admin";
	process.env.SHIELD360_LICENSE_SIGNING_KEY = TEST_PEM;
	delete process.env.SHIELD360_LICENSE_SIGNING_KID;
	process.env.NEXTAUTH_SECRET = "test-secret-for-encryption";
	user.mockResolvedValue(ADMIN);
});
afterAll(() => {
	process.env = saved;
});

describe("who may issue", () => {
	it("needs a session", async () => {
		user.mockResolvedValue(null);
		expect((await list()).status).toBe(401);
		expect((await post(JSON.stringify(VALID))).status).toBe(401);
	});

	it("refuses an organization owner with every permission who is not a platform administrator", async () => {
		user.mockResolvedValue(OWNER);
		for (const res of [
			await list(),
			await post(JSON.stringify(VALID)),
			await getOne(new Request("http://x/api/admin/licenses/c1"), { params: Promise.resolve({ id: "c1" }) }),
			await postRevoke("c1", JSON.stringify({ reason: "x" })),
			await revokedIds(),
		]) {
			expect(res.status).toBe(403);
		}
		expect(mockRows).toHaveLength(0);
	});

	it.each(["oss", "enterprise", undefined])("does not exist outside the cloud edition (%p), even for a platform administrator", async (edition) => {
		if (edition) process.env.SHIELD360_EDITION = edition;
		else delete process.env.SHIELD360_EDITION;
		expect((await list()).status).toBe(404);
		expect((await post(JSON.stringify(VALID))).status).toBe(404);
		expect((await revokedIds()).status).toBe(404);
		expect(mockRows).toHaveLength(0);
	});
});

describe("issuing", () => {
	it.each(["{", "not json", ""])("answers malformed JSON %p with 400", async (body) => {
		expect((await post(body)).status).toBe(400);
	});

	it.each([
		[{ ...VALID, seats: 0 }],
		[{ ...VALID, modules: ["payroll"] }],
		[{ ...VALID, features: ["NOT OK"] }],
		[{ ...VALID, expiresAt: "soon" }],
		[{ ...VALID, graceDays: 400 }],
		[{ ...VALID, deploymentId: "a b" }],
		[{ ...VALID, kind: "addon", customerId: undefined }],
	])("refuses invalid fields %p with 400", async (body) => {
		const res = await post(JSON.stringify(body));
		expect(res.status).toBe(400);
		expect((await res.json()).err).toEqual(expect.any(String));
		expect(mockRows).toHaveLength(0);
	});

	it("answers 503 when no signing key is configured, or the key is not the listed one", async () => {
		delete process.env.SHIELD360_LICENSE_SIGNING_KEY;
		let res = await post(JSON.stringify(VALID));
		expect(res.status).toBe(503);
		expect(await res.json()).toMatchObject({ problem: "not_configured" });
		const listed = await (await list()).json();
		expect(listed.data.signing).toEqual({ configured: false, kid: "2026-09", problem: "not_configured" });

		const { generateKeyPairSync } = jest.requireActual("crypto");
		process.env.SHIELD360_LICENSE_SIGNING_KEY = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString();
		res = await post(JSON.stringify(VALID));
		expect(res.status).toBe(503);
		expect(await res.json()).toMatchObject({ problem: "mismatch" });
		expect(mockRows).toHaveLength(0);
	});

	it("signs a license that verifies, stores it encrypted, returns it once and audits it without the token", async () => {
		const res = await post(JSON.stringify(VALID));
		expect(res.status).toBe(201);
		const { data } = await res.json();
		expect(verifyLicense(data.token, { keys: TEST_KEYS })).toMatchObject({
			ok: true,
			payload: { customer: { name: "Acme", id: "acme-001" }, seats: 25, modules: [{ id: "finance" }] },
		});
		expect(data.license).toMatchObject({ customerName: "Acme", kind: "base", status: "active", issuedBy: "ops@shield360.test" });
		expect(data.license).not.toHaveProperty("token");

		expect(mockRows[0].token.startsWith("enc:v1:")).toBe(true);
		expect(mockRows[0].token).not.toContain(data.token);
		expect(mockRows[0].issuedByUserId).toBe("u-admin");

		const events = mockAudit.mock.calls.map((call) => call[0] as Record<string, unknown>);
		expect(events.map((e) => e.action)).toEqual(expect.arrayContaining(["license.issue", "admin.licenses.create"]));
		expect(events.find((e) => e.action === "license.issue")).toMatchObject({ targetId: data.license.licenseId });
		expect(JSON.stringify(mockAudit.mock.calls)).not.toContain(data.token);
	});

	it("issues an add-on license", async () => {
		const res = await post(JSON.stringify({ kind: "addon", customerName: "Acme", customerId: "acme-001", modules: [{ id: "security", seats: 10 }], expiresAt: "2099-01-01" }));
		expect(res.status).toBe(201);
		const { data } = await res.json();
		expect(verifyLicense(data.token, { keys: TEST_KEYS })).toMatchObject({ ok: true, payload: { v: 2, kind: "addon" } });
		expect(data.license).toMatchObject({ kind: "addon", seats: 0, modules: [{ id: "security", seats: 10 }] });
	});
});

describe("listing and reading", () => {
	it("never puts the license string in the list", async () => {
		const { data } = await (await post(JSON.stringify(VALID))).json();
		const res = await list();
		expect(res.status).toBe(200);
		const text = JSON.stringify(await res.json());
		expect(text).not.toContain(data.token);
		expect(text).not.toContain("enc:v1:");
		expect(JSON.parse(text).data).toMatchObject({ licenses: [{ licenseId: data.license.licenseId }], signing: { configured: true, kid: "2026-09" } });
	});

	it("returns one license with its decrypted license string, and logs the read", async () => {
		const { data } = await (await post(JSON.stringify(VALID))).json();
		mockAudit.mockClear();
		const res = await getOne(new Request(`http://x/api/admin/licenses/${data.license.id}`), { params: Promise.resolve({ id: data.license.id }) });
		expect(res.status).toBe(200);
		expect((await res.json()).data).toMatchObject({ id: data.license.id, token: data.token });
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ category: "access", action: "license.read" }), expect.anything(), expect.anything());
		expect(JSON.stringify(mockAudit.mock.calls)).not.toContain(data.token);
	});

	it("validates the id", async () => {
		expect((await getOne(new Request("http://x"), { params: Promise.resolve({ id: "bad id!" }) })).status).toBe(400);
		expect((await getOne(new Request("http://x"), { params: Promise.resolve({ id: "missing" }) })).status).toBe(404);
	});
});

describe("revoking", () => {
	it("needs a reason, valid JSON and a known license", async () => {
		const { data } = await (await post(JSON.stringify(VALID))).json();
		expect((await postRevoke(data.license.id, "{")).status).toBe(400);
		expect((await postRevoke(data.license.id, JSON.stringify({ reason: "  " }))).status).toBe(400);
		expect((await postRevoke(data.license.id, JSON.stringify({ reason: "x".repeat(501) }))).status).toBe(400);
		expect((await postRevoke("missing", JSON.stringify({ reason: "refund" }))).status).toBe(404);
		expect((await postRevoke("bad id!", JSON.stringify({ reason: "refund" }))).status).toBe(400);
	});

	it("marks the license revoked once, audits it, and lists its id for the next release", async () => {
		const { data } = await (await post(JSON.stringify(VALID))).json();
		mockAudit.mockClear();
		const res = await postRevoke(data.license.id, JSON.stringify({ reason: "Refunded" }));
		expect(res.status).toBe(200);
		expect((await res.json()).data).toMatchObject({ status: "revoked", revokeReason: "Refunded" });
		expect(mockRows[0]).toMatchObject({ revokedByUserId: "u-admin", revokeReason: "Refunded" });
		expect(mockAudit).toHaveBeenCalledWith(
			expect.objectContaining({ action: "license.revoke", targetId: data.license.licenseId }),
			expect.anything(),
			expect.anything()
		);
		expect((await postRevoke(data.license.id, JSON.stringify({ reason: "again" }))).status).toBe(409);

		const ids = await (await revokedIds()).json();
		expect(ids.data.licenseIds).toEqual([data.license.licenseId]);
	});
});

// SHIELD: licensing — the public signed revocation list.
describe("GET /api/licenses/revocations", () => {
	const fetchList = (headers: Record<string, string> = {}) => publicRevocations(new Request("http://x/api/licenses/revocations", { headers }));

	it("needs no session, and returns a signed list of license ids only", async () => {
		const { data } = await (await post(JSON.stringify({ ...VALID, customerName: "Secret Customer Ltd" }))).json();
		await postRevoke(data.license.id, JSON.stringify({ reason: "Refunded" }));
		user.mockResolvedValue(null);
		const res = await fetchList();
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toContain("text/plain");
		expect(res.headers.get("cache-control")).toContain("public");
		const text = (await res.text()).trim();
		expect(text).not.toContain("Secret Customer");
		const verified = verifyRevocationList(text, { keys: TEST_KEYS });
		expect(verified.ok).toBe(true);
		if (!verified.ok) return;
		expect(verified.list.revoked).toEqual([data.license.licenseId]);
		expect(Object.keys(verified.list).sort()).toEqual(["issuedAt", "kid", "revoked", "sequence", "v"]);
		expect(JSON.stringify(verified.list)).not.toContain("Secret Customer");
	});

	it("is re-signed with a higher sequence on each revocation, and answers 304 to a matching ETag", async () => {
		const first = (await (await post(JSON.stringify(VALID))).json()).data.license;
		const second = (await (await post(JSON.stringify({ ...VALID, customerName: "Beta" }))).json()).data.license;
		await postRevoke(first.id, JSON.stringify({ reason: "Refunded" }));
		const one = verifyRevocationList(mockList.row?.token, { keys: TEST_KEYS });
		await postRevoke(second.id, JSON.stringify({ reason: "Leaked" }));
		const two = verifyRevocationList(mockList.row?.token, { keys: TEST_KEYS });
		expect(one.ok && two.ok).toBe(true);
		if (!one.ok || !two.ok) return;
		expect(one.list.revoked).toEqual([first.licenseId]);
		expect(two.list.revoked).toEqual([first.licenseId, second.licenseId].sort());
		expect(two.list.sequence).toBeGreaterThan(one.list.sequence);

		const res = await fetchList();
		const etag = res.headers.get("etag") as string;
		expect(etag).toContain(String(two.list.sequence));
		expect((await fetchList({ "if-none-match": etag })).status).toBe(304);
		// Reading does not re-sign an unchanged list.
		expect(verifyRevocationList(mockList.row?.token, { keys: TEST_KEYS })).toEqual(two);
	});

	it("shows the signed list on the issuer page", async () => {
		const { data } = await (await post(JSON.stringify(VALID))).json();
		await postRevoke(data.license.id, JSON.stringify({ reason: "Refunded" }));
		const body = await (await revokedIds()).json();
		expect(body.data.publicPath).toBe("/api/licenses/revocations");
		expect(body.data.signedList).toMatchObject({ count: 1, token: mockList.row?.token });
	});

	it("answers 503 when nothing can be signed, and 404 outside the cloud edition", async () => {
		delete process.env.SHIELD360_LICENSE_SIGNING_KEY;
		expect((await fetchList()).status).toBe(503);
		process.env.SHIELD360_EDITION = "enterprise";
		expect((await fetchList()).status).toBe(404);
	});
});
