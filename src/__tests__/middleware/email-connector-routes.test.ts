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
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import checkAuth from "@/middleware/check-auth";
import checkCsrf from "@/middleware/check-csrf";
import { getToken } from "next-auth/jwt";

// SHIELD: email connectors — Microsoft Graph and Google Pub/Sub reach their
// webhook routes without a session; Pub/Sub's own OIDC token (and the Bot
// Framework's, for the Teams bot) is let through as a Bearer header to those
// exact paths only, without a cookie and without asking verify-key. The
// handlers verify them. Every other route still refuses a stranger's Bearer.

const makeRequest = (method: string, pathname: string, headers: Record<string, string> = {}) => ({
	method,
	nextUrl: { pathname, search: "" },
	url: `http://localhost${pathname}`,
	headers: new Headers(headers),
});
const JWT = "Bearer eyJhbGciOiJSUzI1NiJ9.eyJpc3MiOiJ4In0.c2ln";

describe("email connector webhooks in middleware", () => {
	const fetchMock = jest.fn();
	beforeEach(() => {
		jest.clearAllMocks();
		(getToken as jest.Mock).mockResolvedValue(null);
		(globalThis as any).fetch = fetchMock;
	});

	it("lets Graph's notifications through without a session or a token", async () => {
		const middleware = checkAuth(jest.fn() as any) as any;
		const result = await middleware(makeRequest("POST", "/api/security/email-connectors/microsoft/notifications") as any, {} as any);
		expect(result.type).toBe("next");
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it.each(["/api/security/email-connectors/google/push", "/api/alerting/teams/messages"])("passes a provider's own JWT to %s without a cookie or asking verify-key", async (path) => {
		const middleware = checkAuth(jest.fn() as any) as any;
		await middleware(makeRequest("POST", path, { authorization: JWT, cookie: "next-auth.session-token=x", "x-database-config-id": "forged" }) as any, {} as any);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(NextResponse.json).not.toHaveBeenCalled();
		const init = (NextResponse.next as jest.Mock).mock.calls[0][0] as { request: { headers: Headers } };
		expect(init.request.headers.get("cookie")).toBeNull();
		expect(init.request.headers.get("x-database-config-id")).toBeNull();
		expect(init.request.headers.get("authorization")).toBe(JWT);
	});

	it("still refuses that Bearer anywhere else, including the console's connector routes", async () => {
		const middleware = checkAuth(jest.fn() as any) as any;
		await middleware(makeRequest("POST", "/api/security/email-safety/connectors", { authorization: JWT }) as any, {} as any);
		expect(NextResponse.json).toHaveBeenCalledWith({ error: "Forbidden" }, { status: 403 });
	});

	it("keeps the scheduled run behind the cron secret", async () => {
		const middleware = checkAuth(jest.fn() as any) as any;
		await middleware(makeRequest("POST", "/api/security/email-connectors/cron") as any, {} as any);
		expect(NextResponse.json).toHaveBeenCalledWith({ error: "Forbidden" }, { status: 403 });
	});

	it("does not ask Graph or Pub/Sub for a same-origin CSRF header", async () => {
		const next = jest.fn(() => "passed");
		const csrf = checkCsrf(next as any);
		expect(await csrf(makeRequest("POST", "/api/security/email-connectors/microsoft/notifications") as any, {} as any)).toBe("passed");
		expect(await csrf(makeRequest("POST", "/api/security/email-connectors/google/push") as any, {} as any)).toBe("passed");
	});
});
