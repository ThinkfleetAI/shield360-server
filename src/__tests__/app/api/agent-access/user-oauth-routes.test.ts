/**
 * @jest-environment node
 */
// SHIELD: per-person OAuth — the connect, callback and disconnect routes act
// for the signed-in person in their own tenant only.

jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: jest.fn((_access: unknown, handler: unknown) => handler),
}));
jest.mock("@/lib/audit/route", () => ({ withAudit: (handler: unknown) => handler }));
jest.mock("@/lib/demo/read-only", () => ({ withDemoReadOnly: jest.fn((handler: unknown) => handler) }));
jest.mock("@/app/api/agent-access/shared", () => ({ adminContext: jest.fn() }));
jest.mock("@/lib/platform/agent-gateway/resources", () => ({ clientSecretOf: jest.fn(), refreshCatalog: jest.fn() }));
jest.mock("@/lib/platform/agent-gateway/user-oauth", () => {
	const actual = jest.requireActual("@/lib/platform/agent-gateway/user-oauth");
	return { ...actual, startUserSignIn: jest.fn(), finishUserSignIn: jest.fn(), disconnectUser: jest.fn() };
});
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { withRouteAccess } from "@/lib/access/route-access";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import { adminContext } from "@/app/api/agent-access/shared";
import { refreshCatalog } from "@/lib/platform/agent-gateway/resources";
import { UserSignInError, disconnectUser, finishUserSignIn, startUserSignIn } from "@/lib/platform/agent-gateway/user-oauth";
import { GET as CONNECT } from "@/app/api/agent-access/mcp-services/[id]/connect/route";
import { DELETE as DISCONNECT } from "@/app/api/agent-access/mcp-services/[id]/connection/route";
import { GET as CALLBACK } from "@/app/api/agent-access/oauth/callback/route";

// The wrapping happens once, at import; captured before any mock is cleared.
const ACCESS_KEYS = (withRouteAccess as jest.Mock).mock.calls.map((c) => c[0]);
const DEMO_GUARDED = (withDemoReadOnly as jest.Mock).mock.calls.length;
const context = adminContext as jest.Mock;
const req = (path: string, method = "GET") => new Request(`https://app.example${path}`, { method, headers: { host: "app.example", "x-forwarded-proto": "https" } });

beforeEach(() => {
	jest.clearAllMocks();
	context.mockResolvedValue({ tenantId: "cfg1", userId: "u1" });
});

it("guards each route with the agent access view, and the callback against the demo", () => {
	expect(ACCESS_KEYS).toEqual(["agent_access.read", "agent_access.read", "agent_access.read"]);
	expect(DEMO_GUARDED).toBe(1);
});

it("refuses a caller without a session or tenant", async () => {
	context.mockResolvedValue({ denied: Response.json({ err: "Unauthorized" }, { status: 401 }) });
	expect((await CONNECT(req("/api/agent-access/mcp-services/res1/connect"), { params: Promise.resolve({ id: "res1" }) })).status).toBe(401);
	expect((await CALLBACK(req("/api/agent-access/oauth/callback?code=x&state=y"))).status).toBe(401);
	expect((await DISCONNECT(req("/api/agent-access/mcp-services/res1/connection", "DELETE"), { params: Promise.resolve({ id: "res1" }) })).status).toBe(401);
	expect(startUserSignIn).not.toHaveBeenCalled();
	expect(finishUserSignIn).not.toHaveBeenCalled();
	expect(disconnectUser).not.toHaveBeenCalled();
});

it("starts the sign-in for the signed-in person in their tenant", async () => {
	(startUserSignIn as jest.Mock).mockResolvedValue({ location: "https://github.example/authorize?x=1", cookie: "s360_gateway_oauth=abc" });
	const res = await CONNECT(req("/api/agent-access/mcp-services/res1/connect"), { params: Promise.resolve({ id: "res1" }) });
	expect(res.status).toBe(302);
	expect(res.headers.get("location")).toBe("https://github.example/authorize?x=1");
	expect(res.headers.get("set-cookie")).toBe("s360_gateway_oauth=abc");
	expect(startUserSignIn).toHaveBeenCalledWith(expect.anything(), "cfg1", "u1", "res1");
});

it("sends a refused start back to Agent access with the reason", async () => {
	(startUserSignIn as jest.Mock).mockRejectedValue(new UserSignInError("This service does not use per-person sign-in."));
	const res = await CONNECT(req("/api/agent-access/mcp-services/res1/connect"), { params: Promise.resolve({ id: "res1" }) });
	expect(res.status).toBe(302);
	expect(new URL(res.headers.get("location") || "").searchParams.get("connectError")).toMatch(/per-person/);
});

it("finishes the sign-in, reads the tools as that person, and clears the cookie", async () => {
	(finishUserSignIn as jest.Mock).mockResolvedValue({ resourceId: "res1", name: "GitHub" });
	const res = await CALLBACK(req("/api/agent-access/oauth/callback?code=x&state=y"));
	expect(res.status).toBe(302);
	expect(new URL(res.headers.get("location") || "").searchParams.get("connected")).toBe("GitHub");
	expect(res.headers.get("set-cookie")).toMatch(/Max-Age=0/);
	expect(finishUserSignIn).toHaveBeenCalledWith(expect.anything(), "u1", "cfg1", expect.any(Function));
	expect(refreshCatalog).toHaveBeenCalledWith("cfg1", "res1", undefined, "u1");
});

it("reports a failed sign-in without reading anything", async () => {
	(finishUserSignIn as jest.Mock).mockRejectedValue(new UserSignInError("This sign-in was started by someone else."));
	const res = await CALLBACK(req("/api/agent-access/oauth/callback?code=x&state=y"));
	expect(new URL(res.headers.get("location") || "").searchParams.get("connectError")).toMatch(/someone else/);
	expect(refreshCatalog).not.toHaveBeenCalled();
});

it("disconnects only the signed-in person's own connection", async () => {
	(disconnectUser as jest.Mock).mockResolvedValue(false);
	const res = await DISCONNECT(req("/api/agent-access/mcp-services/res1/connection", "DELETE"), { params: Promise.resolve({ id: "res1" }) });
	expect(res.status).toBe(404);
	expect(disconnectUser).toHaveBeenCalledWith("cfg1", "u1", "res1");
});
