/**
 * @jest-environment node
 *
 * SHIELD: Connect an app — POST /api/connect/status reads the caller's own
 * tenant and refuses a body without a valid app name.
 */
jest.mock("@/lib/access/route-access", () => ({ withRouteAccess: (_access: unknown, handler: unknown) => handler }));
const mockContext = jest.fn();
jest.mock("@/lib/platform/collector/read-context", () => ({
	collectorRequestContext: (...a: unknown[]) => mockContext(...a),
	collectorReadError: () => Response.json({ err: "read failed" }, { status: 500 }),
}));
const mockRead = jest.fn();
jest.mock("@/lib/platform/connect/status", () => ({ readConnectStatus: (...a: unknown[]) => mockRead(...a) }));

import { POST } from "@/app/api/connect/status/route";

const post = () => POST(new Request("http://x/api/connect/status", { method: "POST" }));

beforeEach(() => jest.clearAllMocks());

it("answers the live check for the app, from the caller's tenant", async () => {
	mockContext.mockResolvedValue({ body: { app: " orders-api " }, tenantId: "cfg_1" });
	mockRead.mockResolvedValue({ traces: null, logs: null, heartbeat: null, rasp: null });
	const response = await post();
	expect(response.status).toBe(200);
	expect(mockRead).toHaveBeenCalledWith("cfg_1", "orders-api");
});

it("refuses a missing or invalid app name with 400", async () => {
	for (const app of [undefined, "", "'; DROP TABLE x; --", 42]) {
		mockContext.mockResolvedValue({ body: { app }, tenantId: "cfg_1" });
		expect((await post()).status).toBe(400);
	}
	expect(mockRead).not.toHaveBeenCalled();
});

it("passes the tenant refusal through", async () => {
	mockContext.mockResolvedValue({ body: {}, denied: Response.json({ err: "no" }, { status: 403 }) });
	expect((await post()).status).toBe(403);
});
