/**
 * @jest-environment node
 *
 * GET /api/fleet-hub/[id]: the id is validated before the OpAMP server is
 * asked, and a failure answers with a status and a message the page can show
 * rather than 200 or an exception.
 */
jest.mock("@/lib/rbac/current", () => ({
	withCurrentOrganisationPermission: (_permission: string, handler: unknown) => handler,
}));
jest.mock("@/lib/platform/fleet-hub", () => ({ getAgentByInstanceId: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { GET } from "@/app/api/fleet-hub/[id]/route";
import { getAgentByInstanceId } from "@/lib/platform/fleet-hub";
import getMessage from "@/constants/messages";

const lookup = getAgentByInstanceId as jest.Mock;
const ID = "01a0f00e-3332-7ddf-b0ae-f922f2627e61";

const call = (id: unknown) => GET(new Request(`http://localhost/api/fleet-hub/${id}`), { params: Promise.resolve({ id: id as string }) });

beforeEach(() => jest.clearAllMocks());

describe("GET /api/fleet-hub/[id]", () => {
	it("returns the collector for a UUIDv7 instance id", async () => {
		const agent = { InstanceIdStr: ID };
		lookup.mockResolvedValue({ data: agent });

		const res = await call(ID);
		expect(res.status).toBe(200);
		await expect(res.json()).resolves.toEqual({ data: agent });
		expect(lookup).toHaveBeenCalledWith(ID);
	});

	it.each(["not-a-uuid", "../agents", `${ID}&id=x`, undefined])("refuses %p with 400 without asking the OpAMP server", async (id) => {
		const res = await call(id);
		expect(res.status).toBe(400);
		await expect(res.json()).resolves.toEqual({ err: getMessage().FLEET_HUB_AGENT_INVALID_ID });
		expect(lookup).not.toHaveBeenCalled();
	});

	it("answers 404 with a readable message when the OpAMP server does not hold the collector", async () => {
		lookup.mockResolvedValue({ err: "Agent not found", status: 404 });

		const res = await call(ID);
		expect(res.status).toBe(404);
		await expect(res.json()).resolves.toEqual({ err: getMessage().FLEET_HUB_AGENT_NOT_FOUND });
	});

	it.each([401, 500, 502])("answers 502 without the upstream detail when the OpAMP server fails with %p", async (status) => {
		lookup.mockResolvedValue({ err: "Unauthorized", status });

		const res = await call(ID);
		expect(res.status).toBe(502);
		await expect(res.json()).resolves.toEqual({ err: getMessage().FLEET_HUB_AGENT_LOAD_FAILED });
	});
});
