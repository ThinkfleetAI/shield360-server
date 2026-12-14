import { NextResponse } from "next/server";

jest.mock("next/server", () => ({
	NextResponse: {
		next: jest.fn((init?: unknown) => ({ type: "next", init })),
		redirect: jest.fn((url) => ({ type: "redirect", url: url.toString() })),
		json: jest.fn((body, init) => ({ type: "json", body, init })),
	},
}));
jest.mock("next-auth/middleware", () => ({ withAuth: jest.fn((fn) => fn) }));
jest.mock("next-auth/jwt", () => ({ getToken: jest.fn() }));

import checkAuth from "@/middleware/check-auth";
import { getToken } from "next-auth/jwt";
import { AGENT_TOKEN_BEARER_PREFIX } from "@/constants/route";
import { AGENT_TOKEN_PREFIX } from "@/lib/platform/agent-gateway/identity";

// SHIELD: agent authorization — an agent's own token reaches the routes
// agents call (the AI proxy's check, request-access, payments under a
// mandate), which verify it; it used to be refused here with a 403 before the
// handler ran. Nowhere else, and never with a cookie or a tenant header.

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

const TOKEN = `${AGENT_TOKEN_BEARER_PREFIX}${"A".repeat(43)}`;

const makeRequest = (method: string, pathname: string, headers: Record<string, string> = {}) => ({
	method,
	nextUrl: { pathname, search: "" },
	url: `http://localhost${pathname}`,
	headers: new Headers(headers),
});

describe("agent token routing", () => {
	const fetchMock = jest.fn();
	beforeEach(() => {
		jest.clearAllMocks();
		(getToken as jest.Mock).mockResolvedValue(null);
		(globalThis as any).fetch = fetchMock;
	});

	// SHIELD: Shield360 Bot Check — a customer's server posts with no cookie or
	// CSRF token; a visitor's browser may carry anything at all.
	it.each([
		["a plain server-to-server POST", "POST", "/api/bot-check/siteverify", {}],
		["a stray Authorization header", "POST", "/api/bot-check/siteverify", { authorization: "Bearer anything" }],
		["a sandboxed frame's challenge", "GET", "/api/bot-check/challenge", { origin: "null" }],
		// SHIELD: browser monitoring — the Web SDK from a customer's page; the handler refuses an Authorization header itself.
		["a browser's telemetry", "POST", "/api/browser-ingest/v1/traces", { origin: "https://shop.example.com" }],
		["a secret key pasted into a page", "POST", "/api/browser-ingest/v1/logs", { authorization: "Bearer shield360-pasted" }],
	])("lets %s through to the handler", async (_name, method, path, headers) => {
		const middleware = checkAuth(jest.fn() as any) as any;
		const result = await middleware(makeRequest(method, path, headers as Record<string, string>) as any, {} as any);
		expect(result.type).toBe("next");
		expect(fetchMock).not.toHaveBeenCalled();
		expect(getToken).not.toHaveBeenCalled();
	});

	it("keeps the console's browser key routes behind a session", async () => {
		const middleware = checkAuth(jest.fn() as any) as any;
		await middleware(makeRequest("GET", "/api/browser-keys") as any, {} as any);
		expect(NextResponse.json).toHaveBeenCalledWith({ error: "Unauthorized" }, { status: 401 });
	});

	it("keeps the console's bot check routes behind a session", async () => {
		const middleware = checkAuth(jest.fn() as any) as any;
		await middleware(makeRequest("GET", "/api/bot-check/sites") as any, {} as any);
		expect(NextResponse.json).toHaveBeenCalledWith({ error: "Unauthorized" }, { status: 401 });
	});

	it("keeps the middleware's prefix in step with the tokens agents are issued", () => {
		expect(AGENT_TOKEN_BEARER_PREFIX).toBe(AGENT_TOKEN_PREFIX);
	});

	it.each(["/api/agent-authorization/check", "/api/agent-authorization/request-access", "/api/agent-mandates/authorize", "/api/agent-passports"])("passes an agent token to %s without a cookie or tenant header", async (path) => {
		const middleware = checkAuth(jest.fn() as any);
		await middleware(makeRequest("POST", path, { authorization: `Bearer ${TOKEN}`, cookie: "next-auth.session-token=x", "x-database-config-id": "cfg_forged" }) as any, {} as any);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(NextResponse.json).not.toHaveBeenCalled();
		const init = (NextResponse.next as jest.Mock).mock.calls[0][0] as { request: { headers: Headers } };
		expect(init.request.headers.get("cookie")).toBeNull();
		expect(init.request.headers.get("x-database-config-id")).toBeNull();
		expect(init.request.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
	});

	it("still refuses an agent token anywhere else", async () => {
		const middleware = checkAuth(jest.fn() as any);
		await middleware(makeRequest("GET", "/api/agent-authorization", { authorization: `Bearer ${TOKEN}` }) as any, {} as any);
		expect(NextResponse.json).toHaveBeenCalledWith({ error: "Forbidden" }, { status: 403 });
		(NextResponse.json as jest.Mock).mockClear();
		await middleware(makeRequest("POST", "/api/agent-authorization/check/../agents", { authorization: `Bearer ${TOKEN}` }) as any, {} as any);
		expect(NextResponse.json).toHaveBeenCalledWith({ error: "Forbidden" }, { status: 403 });
		(NextResponse.json as jest.Mock).mockClear();
		await middleware(makeRequest("POST", "/api/agent-passports/other", { authorization: `Bearer ${TOKEN}` }) as any, {} as any);
		expect(NextResponse.json).toHaveBeenCalledWith({ error: "Forbidden" }, { status: 403 });
	});

	it("lets a merchant or receiver reach the key and verify routes without any credential", async () => {
		const middleware = checkAuth(jest.fn() as any);
		for (const path of ["/api/agent-mandates/keys", "/api/agent-mandates/verify", "/api/agent-passports/keys", "/api/agent-passports/verify"]) {
			(NextResponse.json as jest.Mock).mockClear();
			(NextResponse.redirect as jest.Mock).mockClear();
			await middleware(makeRequest("POST", path) as any, {} as any);
			expect(NextResponse.json).not.toHaveBeenCalled();
			expect(NextResponse.redirect).not.toHaveBeenCalled();
		}
	});
});
