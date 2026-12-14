/**
 * @jest-environment node
 *
 * SHIELD: GET /api/edge/decisions — only an Edge device, in the token's own
 * environment; 304 while the held version is current; a failure is an error,
 * never an empty answer; the device is read at most once per cache window.
 */

const mockAuth = jest.fn();
const mockVersion = jest.fn();

jest.mock("@/lib/platform/collector/enrollment", () => ({
	authenticateCollector: (...a: unknown[]) => mockAuth(...a),
	COLLECTOR_TOKEN_HEADER: "x-token",
	hashSecret: (s: string) => require("crypto").createHash("sha256").update(s).digest("hex"),
}));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/response-rules/delivery", () => ({
	EDGE_DECISIONS_EVERY_SECONDS: 5,
	edgeDecisionsVersion: (...a: unknown[]) => mockVersion(...a),
}));

import { GET } from "@/app/api/edge/decisions/route";
import { authenticateCollectorCached, EDGE_AUTH_CACHE_MS, resetEdgeAuthCache } from "@/lib/platform/edge/edge-auth-cache";

const URL_ = "http://localhost/api/edge/decisions";
const get = (headers: Record<string, string> = { "x-token": "s360c_a" }) => GET(new Request(URL_, { headers }));
const VERSION = "0123456789abcdef0123456789abcdef";

beforeEach(() => {
	jest.clearAllMocks();
	resetEdgeAuthCache();
	mockAuth.mockImplementation(async (token: string) => (token === "s360c_a" ? { id: "dev1", kind: "edge", databaseConfigId: "db1", hostname: "", username: "" } : null));
	mockVersion.mockResolvedValue(VERSION);
});

it("refuses a missing or unknown token and a device that is not Edge", async () => {
	expect((await get({})).status).toBe(401);
	expect((await get({ "x-token": "s360c_other" })).status).toBe(401);
	mockAuth.mockResolvedValueOnce({ id: "dev2", kind: "proxy", databaseConfigId: "db1", hostname: "", username: "" });
	expect((await get({ "x-token": "s360c_proxy" })).status).toBe(403);
	expect(mockVersion).not.toHaveBeenCalled();
});

it("answers the version of the token's environment, and 304 while it is held", async () => {
	const res = await get();
	expect(res.status).toBe(200);
	expect(await res.json()).toEqual({ version: VERSION, everySeconds: 5 });
	expect(res.headers.get("etag")).toBe(`"${VERSION}"`);
	expect(mockVersion).toHaveBeenCalledWith("db1");
	const held = await get({ "x-token": "s360c_a", "if-none-match": `"${VERSION}"` });
	expect(held.status).toBe(304);
	const stale = await get({ "x-token": "s360c_a", "if-none-match": `"ffff"` });
	expect(stale.status).toBe(200);
});

it("ignores an oversized If-None-Match", async () => {
	const res = await get({ "x-token": "s360c_a", "if-none-match": `"${VERSION}", ${"x".repeat(200)}` });
	expect(res.status).toBe(200);
});

it("fails rather than answering an empty version when the stores cannot be read", async () => {
	mockVersion.mockRejectedValueOnce(new Error("db down"));
	const res = await get();
	expect(res.status).toBe(500);
	expect(await res.json()).not.toHaveProperty("version");
});

describe("authenticateCollectorCached", () => {
	it("reads the device once per window and keeps only accepted tokens", async () => {
		const now = 1_000_000;
		expect(await authenticateCollectorCached("s360c_a", now)).toMatchObject({ databaseConfigId: "db1" });
		expect(await authenticateCollectorCached("s360c_a", now + 1_000)).toMatchObject({ databaseConfigId: "db1" });
		expect(mockAuth).toHaveBeenCalledTimes(1);
		// A rejected token is asked again every time, never cached.
		expect(await authenticateCollectorCached("s360c_bad", now)).toBeNull();
		expect(await authenticateCollectorCached("s360c_bad", now)).toBeNull();
		expect(mockAuth).toHaveBeenCalledTimes(3);
		// After the window the device is read again: a revoked one is refused.
		mockAuth.mockResolvedValueOnce(null);
		expect(await authenticateCollectorCached("s360c_a", now + EDGE_AUTH_CACHE_MS)).toBeNull();
		expect(await authenticateCollectorCached(null, now)).toBeNull();
	});

	it("keeps each token to its own environment", async () => {
		mockAuth.mockImplementation(async (token: string) => ({ id: token, kind: "edge", databaseConfigId: token === "s360c_a" ? "db1" : "db2", hostname: "", username: "" }));
		expect(await authenticateCollectorCached("s360c_a")).toMatchObject({ databaseConfigId: "db1" });
		expect(await authenticateCollectorCached("s360c_b")).toMatchObject({ databaseConfigId: "db2" });
		expect(await authenticateCollectorCached("s360c_a")).toMatchObject({ databaseConfigId: "db1" });
	});
});
