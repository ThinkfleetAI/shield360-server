/**
 * @jest-environment node
 */
// SHIELD: gateway workspaces — the admin routes: neutral access keys,
// tenant from the session only, 400 for malformed JSON.

jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: jest.fn((_access: unknown, handler: unknown) => handler),
}));
jest.mock("@/lib/audit/route", () => ({ withAudit: (handler: unknown) => handler }));
jest.mock("@/app/api/agent-access/shared", () => ({
	...jest.requireActual("@/app/api/agent-access/shared"),
	adminContext: jest.fn(),
}));
jest.mock("@/lib/platform/agent-gateway/workspaces", () => ({
	listWorkspaces: jest.fn().mockResolvedValue([]),
	createWorkspace: jest.fn().mockResolvedValue({ id: "ws1" }),
	updateWorkspace: jest.fn().mockResolvedValue({ id: "ws1" }),
	deleteWorkspace: jest.fn(),
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/platform/vault/external/request", () => ({ storeRequestTenant: jest.fn() }));

import { withRouteAccess } from "@/lib/access/route-access";
import { adminContext } from "@/app/api/agent-access/shared";
import { createWorkspace, deleteWorkspace, updateWorkspace } from "@/lib/platform/agent-gateway/workspaces";
import { GET, POST } from "@/app/api/agent-access/workspaces/route";
import { DELETE, PUT } from "@/app/api/agent-access/workspaces/[id]/route";

// The wrapping happens once, at import; captured before any mock is cleared.
const ACCESS_KEYS = (withRouteAccess as jest.Mock).mock.calls.map((c) => c[0]);
const context = adminContext as jest.Mock;
const req = (body?: string, method = "POST") =>
	new Request("http://localhost/api/agent-access/workspaces", { method, body, headers: { "content-type": "application/json" } });

beforeEach(() => {
	jest.clearAllMocks();
	context.mockResolvedValue({ tenantId: "cfg1", userId: "u1" });
});

it("guards every handler with neutral agent-access keys", () => {
	expect(ACCESS_KEYS).toEqual(["agent_access.read", "agent_access.write", "agent_access.write", "agent_access.delete"]);
});

it("refuses a caller without a tenant before reading the body", async () => {
	context.mockResolvedValue({ denied: Response.json({ err: "Unauthorized" }, { status: 401 }) });
	expect((await POST(req('{"name":"W"}'))).status).toBe(401);
	expect((await GET(req(undefined, "GET"))).status).toBe(401);
	expect(createWorkspace).not.toHaveBeenCalled();
});

it("answers 400 to malformed or non-object JSON", async () => {
	for (const body of ["{nope", "[]", '"text"', "null"]) {
		expect((await POST(req(body))).status).toBe(400);
		expect((await PUT(req(body, "PUT"), { params: Promise.resolve({ id: "ws1" }) })).status).toBe(400);
	}
	expect(createWorkspace).not.toHaveBeenCalled();
	expect(updateWorkspace).not.toHaveBeenCalled();
});

it("acts on the session's tenant, whatever the body says", async () => {
	await POST(req('{"name":"W","databaseConfigId":"someone-else"}'));
	expect(createWorkspace).toHaveBeenCalledWith("cfg1", "u1", expect.objectContaining({ name: "W" }));
	await PUT(req('{"name":"W2"}', "PUT"), { params: Promise.resolve({ id: "ws1" }) });
	expect(updateWorkspace).toHaveBeenCalledWith("cfg1", "ws1", { name: "W2" });
});

it("answers 404 when deleting a workspace the tenant does not have", async () => {
	(deleteWorkspace as jest.Mock).mockResolvedValue(false);
	expect((await DELETE(req(undefined, "DELETE"), { params: Promise.resolve({ id: "other" }) })).status).toBe(404);
	expect(deleteWorkspace).toHaveBeenCalledWith("cfg1", "other");
});
