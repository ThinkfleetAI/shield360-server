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
import { getToken } from "next-auth/jwt";

// The SDK's OTLP entrance has to get past the middleware before its handler
// can decide anything. It did not, at first: the middleware admits a bearer
// token only on listed routes and answered every SDK with its own 403 —
// which the handler's tests could not see, because they call the handler
// directly. This is the test that would have caught it.

const makeRequest = (method: string, pathname: string, headers: Record<string, string> = {}) => ({
	method,
	nextUrl: { pathname, search: "" },
	url: `http://localhost${pathname}`,
	headers: { get: (key: string) => headers[key.toLowerCase()] ?? null },
});

const bearer = { authorization: "Bearer s360-test-key" };

describe("the SDK ingest route and the middleware", () => {
	const fetchMock = jest.fn();

	beforeEach(() => {
		jest.clearAllMocks();
		(getToken as jest.Mock).mockResolvedValue(null);
		(global as any).fetch = fetchMock;
		fetchMock.mockReset();
	});

	it.each(["traces", "metrics", "logs"])(
		"lets a bearer-authenticated POST to /api/ingest/otlp/v1/%s reach the handler",
		async (signal) => {
			// The middleware verifies the key through /api/auth/verify-key.
			fetchMock.mockResolvedValue({
				ok: true,
				json: async () => ({ valid: true, databaseConfigId: "db-platform" }),
			});
			const next = jest.fn(() => ({ type: "next" }));
			const middleware = checkAuth(next as any);

			await middleware(makeRequest("POST", `/api/ingest/otlp/v1/${signal}`, bearer) as any, {} as any);

			// SHIELD: forwarded with NextResponse.next({ request }), carrying the
			// verified binding to the handler.
			expect(NextResponse.next).toHaveBeenCalled();
			const init = (NextResponse.next as jest.Mock).mock.calls.at(-1)?.[0];
			expect(init.request.headers.get("x-database-config-id")).toBe("db-platform");
			expect(NextResponse.json).not.toHaveBeenCalled();
		}
	);

	it("still refuses a bearer on a route that takes no token", async () => {
		const middleware = checkAuth(jest.fn(() => ({ type: "next" })) as any);
		await middleware(makeRequest("GET", "/api/visibility/summary", bearer) as any, {} as any);
		expect(NextResponse.json).toHaveBeenCalledWith({ error: "Forbidden" }, { status: 403 });
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("turns an unverifiable key away before the handler", async () => {
		fetchMock.mockResolvedValue({ ok: false });
		const next = jest.fn(() => ({ type: "next" }));
		await checkAuth(next as any)(makeRequest("POST", "/api/ingest/otlp/v1/traces", bearer) as any, {} as any);
		expect(next).not.toHaveBeenCalled();
		expect(NextResponse.json).toHaveBeenCalledWith({ error: "Invalid API key" }, { status: 401 });
	});

	it("is not subject to the cross-origin check when a bearer is present", async () => {
		// An SDK is not a browser; there is no cookie for CSRF to protect.
		const next = jest.fn(() => ({ type: "next" }));
		await checkCsrf(next as any)(
			makeRequest("POST", "/api/ingest/otlp/v1/traces", { ...bearer, origin: "https://elsewhere.example" }) as any,
			{} as any
		);
		expect(next).toHaveBeenCalled();
	});
});
