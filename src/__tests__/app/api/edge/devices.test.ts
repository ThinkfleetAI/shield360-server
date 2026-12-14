/**
 * @jest-environment node
 *
 * SHIELD: /api/edge/devices (cli/internal/edge/platform_devices.go) — only an
 * Edge device, in its own environment; live devices only, public keys only;
 * 304 when unchanged.
 */

const mockAuth = jest.fn();
const mockFindMany = jest.fn();

jest.mock("@/lib/platform/collector/enrollment", () => ({ authenticateCollector: (...a: unknown[]) => mockAuth(...a), COLLECTOR_TOKEN_HEADER: "x-token" }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { edgeDevice: { findMany: (...a: unknown[]) => mockFindMany(...a) } } }));

import { GET } from "@/app/api/edge/devices/route";
import { edgeDeviceList, isDevicePublicKey, isPseudonymousUserRef } from "@/lib/platform/edge/devices";

const URL_ = "http://localhost/api/edge/devices";
const get = (headers: Record<string, string> = {}) => GET(new Request(URL_, { headers: { "x-token": "t", ...headers } }));
const KEY = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString("base64url");
const row = (over: Record<string, unknown> = {}) => ({ id: "clx0device0001", publicKey: KEY, app: "", routes: [], paths: ["/display"], trust: "hardware", requestsPerMinute: null, expiresAt: null, ...over });

beforeEach(() => {
	jest.clearAllMocks();
	mockAuth.mockResolvedValue({ kind: "edge", databaseConfigId: "db1" });
	mockFindMany.mockResolvedValue([row()]);
});

it("refuses a missing token and a device that is not Edge", async () => {
	mockAuth.mockResolvedValueOnce(null);
	expect((await get()).status).toBe(401);
	mockAuth.mockResolvedValueOnce({ kind: "proxy", databaseConfigId: "db1" });
	expect((await get()).status).toBe(403);
	expect(mockFindMany).not.toHaveBeenCalled();
});

it("reads the live devices of the token's environment, with no user id or label", async () => {
	const res = await get();
	expect(res.status).toBe(200);
	expect(res.headers.get("cache-control")).toBe("private, no-store");
	const body = await res.json();
	expect(body.devices).toEqual([{ id: "clx0device0001", publicKey: KEY, app: "", routes: [], paths: ["/display"], trust: "hardware", requestsPerMinute: 0, expiresAt: null, revoked: false }]);
	const where = mockFindMany.mock.calls[0][0].where;
	expect(where.databaseConfigId).toBe("db1");
	expect(where.revokedAt).toBeNull();
	expect(where.OR).toEqual([{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }]);
	expect(Object.keys(mockFindMany.mock.calls[0][0].select)).not.toEqual(expect.arrayContaining(["userRef"]));
	expect(JSON.stringify(body)).not.toMatch(/userRef|label/);
});

it("answers 304 when the list is unchanged and a new version when it changes", async () => {
	const first = await get();
	const etag = first.headers.get("etag")!;
	expect((await get({ "if-none-match": etag })).status).toBe(304);
	mockFindMany.mockResolvedValue([row(), row({ id: "clx0device0002", trust: "software" })]);
	const changed = await get({ "if-none-match": etag });
	expect(changed.status).toBe(200);
	expect(changed.headers.get("etag")).not.toBe(etag);
});

it("drops rows Edge could not use", async () => {
	mockFindMany.mockResolvedValue([row(), row({ id: "short" }), row({ id: "clx0device0003", publicKey: "not-a-key" }), row({ id: "clx0device0004", trust: "root" })]);
	const { devices } = await edgeDeviceList("db1");
	expect(devices.map((d) => d.id)).toEqual(["clx0device0001"]);
});

it("checks public keys and pseudonymous user ids", () => {
	expect(isDevicePublicKey(KEY)).toBe(true);
	expect(isDevicePublicKey(Buffer.alloc(65, 4).toString("base64url").replace(/^./, "A"))).toBe(false);
	expect(isDevicePublicKey(KEY.slice(1))).toBe(false);
	expect(isPseudonymousUserRef("user_8f2a91")).toBe(true);
	expect(isPseudonymousUserRef("ada@example.com")).toBe(false);
	expect(isPseudonymousUserRef("")).toBe(false);
});
