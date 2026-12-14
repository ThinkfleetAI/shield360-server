/**
 * @jest-environment node
 *
 * SHIELD: Shield360 MCP server — POST /api/assistant/mcp. A verified API key
 * only (never a session); malformed and oversized bodies refused; each tool
 * checked with the real requireRouteAccess on its screen's path (permission
 * and product module) as the key's creator; reads in the key's own
 * environment whatever the arguments name; rate limited per key; audited
 * without argument values. The agent gateway (/api/mcp) is untouched.
 */
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => null) }));
jest.mock("@/lib/db-config", () => ({ getDBConfigByUser: jest.fn(async () => null) }));
jest.mock("@/helpers/server/api-key-binding", () => ({ getVerifiedApiKey: jest.fn() }));
jest.mock("@/lib/alerts/scope", () => ({ ...jest.requireActual("@/lib/alerts/scope"), alertScope: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/modules/entitlements", () => ({ modulesEnforced: jest.fn(() => false), holdsModule: jest.fn(async () => true) }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: jest.fn() }));
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/apm/read", () => ({ servicesOverview: jest.fn(async () => ({ range: "1h", services: [] })) }));
jest.mock("@/lib/command/projects", () => ({ commandProjects: jest.fn(async () => []) }));

import { GET, POST, DELETE } from "@/app/api/assistant/mcp/route";
import { getVerifiedApiKey } from "@/helpers/server/api-key-binding";
import { alertScope, AlertError } from "@/lib/alerts/scope";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { holdsModule, modulesEnforced } from "@/lib/modules/entitlements";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { writeAuditEvent } from "@/lib/audit/record";
import { servicesOverview } from "@/lib/apm/read";
import { ALLOWED_SHIELD360_ROUTES_WITH_TOKEN, ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN, ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN, ALLOWED_SHIELD360_ROUTE_PREFIXES_WITHOUT_TOKEN } from "@/constants/route";
import { MIDDLEWARE_DATABASE_CONFIG_HEADER } from "@/constants/shield360-context";
import { moduleForApiPath } from "@/lib/modules/routes";
import { MAX_BODY_BYTES } from "@/lib/platform/assistant-mcp/serve";
import * as messages from "@/constants/messages/en";

const mocked = (fn: unknown) => fn as jest.Mock;
const URL_ = "https://app.example/api/assistant/mcp";
const KEY = { id: "key_1", name: "laptop", createdByUserId: "user_b", databaseConfigId: "cfg_b" };
const SCOPE_B = { organisationId: "org_b", projectId: "proj_b", databaseConfigId: "cfg_b", userId: "user_b", canManage: false };
const consume = jest.fn(async () => ({ allowed: true, remaining: 59, resetMs: 60_000 }));

function rpc(body: unknown, headers: Record<string, string> = { authorization: "Bearer s360_key", [MIDDLEWARE_DATABASE_CONFIG_HEADER]: "cfg_b" }) {
	return new Request(URL_, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "application/json", ...headers } });
}
const call = (name: string, args: Record<string, unknown> = {}) => ({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args } });
const principal = (permissions: string[]) => ({ kind: "api_key", userId: "user_b", organisationId: "org_b", roleKey: "custom", permissions: new Set(permissions) });

beforeEach(() => {
	jest.clearAllMocks();
	mocked(getVerifiedApiKey).mockResolvedValue(KEY);
	mocked(alertScope).mockResolvedValue(SCOPE_B);
	mocked(currentPrincipal).mockResolvedValue(principal(["observability.read"]));
	mocked(getLimiter).mockReturnValue({ consume });
	mocked(modulesEnforced).mockReturnValue(false);
});

describe("who may connect", () => {
	it.each([
		["no credential", {}],
		["a session cookie only", { cookie: "next-auth.session-token=abc" }],
		["a bearer the middleware did not bind", { authorization: "Bearer s360_key" }],
	])("refuses %s with 401 and reads nothing", async (_label, headers) => {
		const res = await POST(rpc(call("list_services"), headers as Record<string, string>));
		expect(res.status).toBe(401);
		expect(res.headers.get("www-authenticate")).toMatch(/^Bearer/);
		expect((await res.json()).error.code).toBe(-32001);
		expect(getVerifiedApiKey).not.toHaveBeenCalled();
		expect(servicesOverview).not.toHaveBeenCalled();
	});

	it("refuses a key that no longer verifies (revoked, or its creator left)", async () => {
		mocked(getVerifiedApiKey).mockResolvedValue(undefined);
		expect((await POST(rpc(call("list_services")))).status).toBe(401);
		mocked(getVerifiedApiKey).mockResolvedValue({ ...KEY, createdByUserId: null });
		expect((await POST(rpc(call("list_services")))).status).toBe(401);
		expect(servicesOverview).not.toHaveBeenCalled();
	});

	it("refuses a key whose environment is not in its creator's organization", async () => {
		mocked(alertScope).mockRejectedValue(new AlertError("You need access to this project.", 403));
		const res = await POST(rpc(call("list_services")));
		expect(res.status).toBe(403);
		expect(servicesOverview).not.toHaveBeenCalled();
	});

	it("is reachable with an API key and not part of the agent gateway's paths", () => {
		expect(ALLOWED_SHIELD360_ROUTES_WITH_TOKEN).toContain("/api/assistant/mcp");
		expect(ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN.some((p) => "/api/assistant/mcp".startsWith(p))).toBe(false);
		expect(ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN).not.toContain("/api/assistant/mcp");
		expect(ALLOWED_SHIELD360_ROUTE_PREFIXES_WITHOUT_TOKEN.some((p) => "/api/assistant/mcp".startsWith(p))).toBe(false);
		expect(moduleForApiPath("/api/assistant/mcp")).toBe("core");
	});
});

describe("hostile bodies", () => {
	it("answers malformed JSON with 400 and a parse error", async () => {
		const res = await POST(rpc("{\"jsonrpc\":\"2.0\",,}"));
		expect(res.status).toBe(400);
		expect((await res.json()).error.code).toBe(-32700);
	});

	it("refuses a body over the cap, declared or not", async () => {
		const big = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: { pad: "x".repeat(MAX_BODY_BYTES) } });
		expect((await POST(rpc(big))).status).toBe(413);
		const declared = rpc(call("list_services"), { authorization: "Bearer s360_key", [MIDDLEWARE_DATABASE_CONFIG_HEADER]: "cfg_b", "content-length": String(MAX_BODY_BYTES + 1) });
		expect((await POST(declared)).status).toBe(413);
		expect(servicesOverview).not.toHaveBeenCalled();
	});

	it("acknowledges a notification with 202 and no body", async () => {
		const res = await POST(rpc({ jsonrpc: "2.0", method: "notifications/initialized" }));
		expect(res.status).toBe(202);
	});

	it("serves no stream and ends no session", async () => {
		expect((await GET()).status).toBe(405);
		expect((await DELETE()).status).toBe(405);
	});
});

describe("each tool call", () => {
	it("reads in the key's own environment whatever the arguments name", async () => {
		const res = await POST(rpc(call("list_services", { databaseConfigId: "cfg_a" })));
		const body = await res.json();
		expect(body.result.isError).toBe(false);
		expect(servicesOverview).toHaveBeenCalledWith("cfg_b", "1h", expect.any(Date));
	});

	it("answers a tool the key's creator may not use with the screen's refusal, and reads nothing", async () => {
		mocked(currentPrincipal).mockResolvedValue(principal(["costs.read"]));
		const body = await (await POST(rpc(call("list_services")))).json();
		expect(body.result.isError).toBe(true);
		expect(body.result.content[0].text).toMatch(/Your role does not allow this/);
		expect(servicesOverview).not.toHaveBeenCalled();
		// The check ran as the screen's route: its path, with the key's own headers.
		const asked: Request = mocked(currentPrincipal).mock.calls[0][0];
		expect(new URL(asked.url).pathname).toBe("/api/telemetry/services");
		expect(asked.headers.get("authorization")).toBe("Bearer s360_key");
		expect(asked.headers.get(MIDDLEWARE_DATABASE_CONFIG_HEADER)).toBe("cfg_b");
		expect(writeAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ outcome: "denied", targetId: "list_services" }), expect.anything(), expect.anything());
	});

	it("answers a tool whose product module the organization lacks with the module's refusal", async () => {
		mocked(modulesEnforced).mockReturnValue(true);
		mocked(holdsModule).mockResolvedValue(false);
		mocked(currentPrincipal).mockResolvedValue({ ...principal(["command.read"]), organisationPermissions: new Set(["command.read"]) });
		const body = await (await POST(rpc(call("security_events")))).json();
		expect(body.result.isError).toBe(true);
		expect(body.result.content[0].text).toBe(messages.MODULE_REQUIRED(messages.MODULE_NAME("security")));
	});

	it("is limited per key", async () => {
		consume.mockResolvedValueOnce({ allowed: false, remaining: 0, resetMs: 12_000 });
		const body = await (await POST(rpc(call("list_services")))).json();
		expect(body.result.isError).toBe(true);
		expect(body.result.content[0].text).toContain("12 seconds");
		expect(consume).toHaveBeenCalledWith("assistant-mcp:key_1", 60, 60_000);
		expect(servicesOverview).not.toHaveBeenCalled();
	});

	it("audits the call as the key with argument names only", async () => {
		await POST(rpc(call("list_services", { range: "6h", sort: "errors" })));
		const [record, actor] = mocked(writeAuditEvent).mock.calls[0];
		expect(record).toMatchObject({ category: "access", action: "assistant_mcp.tool_call", outcome: "success", targetType: "mcp_tool", targetId: "list_services", path: "/api/assistant/mcp" });
		expect(record.metadata).toMatchObject({ projectId: "proj_b", arguments: "range,sort" });
		expect(JSON.stringify(record)).not.toContain("6h");
		expect(actor).toMatchObject({ actorType: "api_key", actorId: "key_1", organisationId: "org_b", databaseConfigId: "cfg_b" });
		expect(JSON.stringify(actor)).not.toContain("s360_key");
	});
});
