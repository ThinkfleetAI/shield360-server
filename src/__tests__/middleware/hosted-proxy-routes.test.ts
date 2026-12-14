// SHIELD: the hosted AI proxy's service routes reach their handler without a
// session (the handler checks the service secret), are exempt from CSRF like
// every credential-in-handler route, and never take an API key: a Bearer
// header is refused before the handler.
import { NextResponse } from "next/server";

jest.mock("next/server", () => ({
	NextResponse: {
		next: jest.fn(() => ({ type: "next" })),
		redirect: jest.fn((url) => ({ type: "redirect", url: url.toString() })),
		json: jest.fn((body, init) => ({ type: "json", body, init })),
	},
	NextRequest: jest.fn(function (this: any, base: any, init: any) {
		this.__base = base;
		this.headers = init?.headers;
	}),
}));
jest.mock("next-auth/middleware", () => ({ withAuth: jest.fn((fn) => fn) }));
jest.mock("next-auth/jwt", () => ({ getToken: jest.fn() }));

import checkAuth from "@/middleware/check-auth";
import checkCsrf from "@/middleware/check-csrf";
import {
	ALLOWED_SHIELD360_ROUTES_WITH_TOKEN,
	ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN,
	ALLOWED_SHIELD360_ROUTE_PREFIXES_WITHOUT_TOKEN,
} from "@/constants/route";
import { getToken } from "next-auth/jwt";

const makeRequest = (method: string, pathname: string, headers: Record<string, string> = {}) => ({
	method,
	nextUrl: { pathname, search: "" },
	url: `http://localhost${pathname}`,
	headers: { get: (key: string) => headers[key.toLowerCase()] ?? null },
});

describe("hosted proxy service routes in middleware", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		(getToken as jest.Mock).mockResolvedValue(null);
	});

	it.each(["/api/internal/hosted-proxy/resolve", "/api/internal/hosted-proxy/events"])(
		"lets an unauthenticated POST %s through to the handler, exempt from CSRF",
		async (path) => {
			const auth = checkAuth(jest.fn(() => ({ type: "next" })) as any);
			await auth(makeRequest("POST", path, { "x-shield360-hosted-proxy-secret": "s" }) as any, {} as any);
			expect(NextResponse.next).toHaveBeenCalled();
			expect(NextResponse.json).not.toHaveBeenCalled();

			const csrf = checkCsrf(jest.fn(() => ({ type: "next" })) as any);
			await csrf(makeRequest("POST", path, { host: "shield360-service" }) as any, {} as any);
			expect(NextResponse.json).not.toHaveBeenCalled();
		}
	);

	it("never accepts an API key there", async () => {
		const auth = checkAuth(jest.fn(() => ({ type: "next" })) as any);
		await auth(makeRequest("POST", "/api/internal/hosted-proxy/resolve", { authorization: "Bearer s360-api-key" }) as any, {} as any);
		expect(NextResponse.json).toHaveBeenCalledWith({ error: "Forbidden" }, { status: 403 });
		expect(ALLOWED_SHIELD360_ROUTES_WITH_TOKEN.some((r) => r.startsWith("/api/internal"))).toBe(false);
		expect(ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN.some((r) => r.startsWith("/api/internal"))).toBe(false);
	});

	it("opens only the hosted proxy's routes, not /api/internal as a whole", async () => {
		expect(ALLOWED_SHIELD360_ROUTE_PREFIXES_WITHOUT_TOKEN).toContain("/api/internal/hosted-proxy/");
		expect(ALLOWED_SHIELD360_ROUTE_PREFIXES_WITHOUT_TOKEN).not.toContain("/api/internal/");
		const auth = checkAuth(jest.fn(() => ({ type: "next" })) as any);
		await auth(makeRequest("POST", "/api/internal/other") as any, {} as any);
		expect(NextResponse.json).toHaveBeenCalledWith({ error: "Unauthorized" }, { status: 401 });
		// The proxy key administration still needs a session.
		(NextResponse.json as jest.Mock).mockClear();
		await auth(makeRequest("GET", "/api/collector/proxy-keys") as any, {} as any);
		expect(NextResponse.json).toHaveBeenCalledWith({ error: "Unauthorized" }, { status: 401 });
	});
});
