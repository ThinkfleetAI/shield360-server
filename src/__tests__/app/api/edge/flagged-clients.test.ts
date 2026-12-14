/**
 * @jest-environment node
 *
 * SHIELD: /api/edge/flagged-clients — only an Edge device, in its own
 * environment; malformed reports are a 400; private addresses never land.
 */

const mockAuth = jest.fn();
const mockRecord = jest.fn();
const mockList = jest.fn();

jest.mock("@/lib/platform/collector/enrollment", () => ({ authenticateCollector: (...a: unknown[]) => mockAuth(...a), COLLECTOR_TOKEN_HEADER: "x-token" }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/edge/flagged-clients", () => ({
	...jest.requireActual("@/lib/platform/edge/flagged-clients"),
	recordFlaggedClients: (...a: unknown[]) => mockRecord(...a),
	listFlaggedClients: (...a: unknown[]) => mockList(...a),
}));

import { GET, POST } from "@/app/api/edge/flagged-clients/route";
import { parseFlaggedReport } from "@/lib/platform/edge/flagged-clients";

const URL_ = "http://localhost/api/edge/flagged-clients";
const post = (body: string) => POST(new Request(URL_, { method: "POST", body, headers: { "x-token": "t" } }));
const get = () => GET(new Request(URL_, { headers: { "x-token": "t" } }));

beforeEach(() => {
	jest.clearAllMocks();
	mockAuth.mockResolvedValue({ kind: "edge", databaseConfigId: "db1" });
	mockList.mockResolvedValue([{ address: "203.0.113.9", ttlSeconds: 60 }]);
});

it("refuses a missing token and a device that is not Edge", async () => {
	mockAuth.mockResolvedValueOnce(null);
	expect((await get()).status).toBe(401);
	mockAuth.mockResolvedValueOnce({ kind: "proxy", databaseConfigId: "db1" });
	expect((await post("{}")).status).toBe(403);
	expect(mockRecord).not.toHaveBeenCalled();
	expect(mockList).not.toHaveBeenCalled();
});

it("reads the list of the token's environment", async () => {
	const res = await get();
	expect(await res.json()).toEqual({ clients: [{ address: "203.0.113.9", ttlSeconds: 60 }] });
	expect(mockList).toHaveBeenCalledWith("db1");
});

it("returns 400 for malformed reports", async () => {
	for (const body of ["{", "[]", "{}", '{"clients":[{"address":1,"ttlSeconds":60}]}', '{"clients":[{"address":"203.0.113.9"}]}', '{"clients":[{"address":"203.0.113.0/24","ttlSeconds":60}]}']) {
		expect((await post(body)).status).toBe(400);
	}
	expect(mockRecord).not.toHaveBeenCalled();
});

it("records public addresses in the token's environment and keeps the lifetime in bounds", async () => {
	const res = await post(JSON.stringify({ clients: [{ address: "203.0.113.9", ttlSeconds: 1 }, { address: "203.0.113.10", ttlSeconds: 9e9 }, { address: "10.0.0.1", ttlSeconds: 60 }, { address: "127.0.0.1", ttlSeconds: 60 }] }));
	expect(res.status).toBe(200);
	expect(mockRecord).toHaveBeenCalledWith("db1", [{ address: "203.0.113.9", ttlSeconds: 60 }, { address: "203.0.113.10", ttlSeconds: 604_800 }]);
});

it("caps a batch", () => {
	expect(parseFlaggedReport({ clients: Array.from({ length: 101 }, () => ({ address: "203.0.113.9", ttlSeconds: 60 })) })).toBeNull();
});
