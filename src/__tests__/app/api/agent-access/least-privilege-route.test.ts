/**
 * @jest-environment node
 */
jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: jest.fn((_access: unknown, handler: unknown) => handler),
}));
jest.mock("@/app/api/agent-access/shared", () => ({
	adminContext: jest.fn(),
}));
jest.mock("@/lib/platform/agent-gateway/least-privilege", () => ({
	leastPrivilege: jest.fn(),
}));

import { withRouteAccess } from "@/lib/access/route-access";
import { GET } from "@/app/api/agent-access/least-privilege/route";
import { adminContext } from "@/app/api/agent-access/shared";
import { leastPrivilege } from "@/lib/platform/agent-gateway/least-privilege";

const context = adminContext as jest.Mock;
const review = leastPrivilege as jest.Mock;
const request = () => new Request("http://localhost/api/agent-access/least-privilege");

beforeEach(() => {
	context.mockReset();
	review.mockReset();
});

describe("GET /api/agent-access/least-privilege", () => {
	it("needs the agent access view, with a neutral key", () => {
		expect(withRouteAccess).toHaveBeenCalledWith("agent_access.read", expect.any(Function));
	});

	it("reviews the caller's own tenant", async () => {
		context.mockResolvedValue({ tenantId: "cfg1", userId: "u1" });
		review.mockResolvedValue({ lookbackDays: 90, agents: 0, grants: 0, findings: [] });
		const res = await GET(request());
		expect(res.status).toBe(200);
		expect(review).toHaveBeenCalledWith("cfg1");
	});

	it("refuses a caller without a tenant, reading nothing", async () => {
		context.mockResolvedValue({ denied: Response.json({ err: "Unauthorized" }, { status: 401 }) });
		expect((await GET(request())).status).toBe(401);
		expect(review).not.toHaveBeenCalled();
	});
});
