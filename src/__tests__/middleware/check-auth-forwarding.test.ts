/**
 * @jest-environment node
 */
// SHIELD: the middleware's real response semantics, with the real next/server.
//
// Next.js forwards headers to the route only through the
// `x-middleware-override-headers` / `x-middleware-request-*` response headers
// that NextResponse.next({ request: { headers } }) writes. The API-key path
// used to pass a NextRequest as the response init instead, so the verified
// tenant never reached the route (the client's own header did) and every
// request header, Authorization included, was echoed back to the caller.

jest.mock("next-auth/middleware", () => ({
	withAuth: jest.fn((fn) => fn),
}));

jest.mock("next-auth/jwt", () => ({
	getToken: jest.fn(),
}));

// jest.setup.ts replaces the global Response with a minimal polyfill, and
// NextResponse extends whatever Response is global when next/server loads.
// Node's own Response comes back from fetch (a data: URL needs no network),
// so it is restored first and everything else is required after it.
let NextResponse: typeof import("next/server").NextResponse;
let NextRequest: typeof import("next/server").NextRequest;
let getToken: jest.Mock;
let run: (request: unknown, event: unknown) => Promise<unknown>;

beforeAll(async () => {
	const native = await fetch("data:,ok");
	(globalThis as any).Response = native.constructor;
	({ NextResponse, NextRequest } = require("next/server"));
	getToken = require("next-auth/jwt").getToken;
	const { chain } = require("@/middleware/chain");
	const checkAuth = require("@/middleware/check-auth").default;
	run = chain([checkAuth]) as any;
});

function request(path: string, headers: Record<string, string>) {
	return new NextRequest(new URL(path, "http://localhost"), { headers });
}

function forwardedHeaders(response: Response): Map<string, string> {
	const names = (response.headers.get("x-middleware-override-headers") || "")
		.split(",")
		.map((name) => name.trim())
		.filter(Boolean);
	const forwarded = new Map<string, string>();
	for (const name of names) {
		const value = response.headers.get(`x-middleware-request-${name}`);
		if (value !== null) forwarded.set(name, value);
	}
	return forwarded;
}

describe("checkAuth forwarding (real NextResponse)", () => {
	const realFetch = global.fetch;

	afterEach(() => {
		global.fetch = realFetch;
		jest.clearAllMocks();
	});

	it("forwards the verified tenant to the route and drops the client's", async () => {
		global.fetch = jest.fn().mockResolvedValue({
			ok: true,
			json: async () => ({ valid: true, databaseConfigId: "config-a" }),
		}) as any;

		const response = (await run(
			request("/api/vault/get-secrets", {
				authorization: "Bearer key-for-a",
				cookie: "next-auth.session-token=member-session",
				"x-database-config-id": "config-b",
				"x-shield360-database-config-id": "config-b",
				"x-middleware-subrequest": "middleware",
			}),
			{} as any
		)) as Response;

		expect(response).toBeInstanceOf(NextResponse);
		const forwarded = forwardedHeaders(response);
		expect(forwarded.get("x-database-config-id")).toBe("config-a");
		// The SDK's requested environment is forwarded on a verified key, for
		// the SDK routes to check against the key's project (403 outside it).
		expect(forwarded.get("x-shield360-database-config-id")).toBe("config-b");
		expect(forwarded.has("cookie")).toBe(false);
		expect(forwarded.has("x-middleware-subrequest")).toBe(false);
		expect(forwarded.get("authorization")).toBe("Bearer key-for-a");
	});

	it("does not echo request headers back to the caller", async () => {
		global.fetch = jest.fn().mockResolvedValue({
			ok: true,
			json: async () => ({ valid: true, databaseConfigId: "config-a" }),
		}) as any;

		const response = (await run(
			request("/api/vault/get-secrets", {
				authorization: "Bearer key-for-a",
				cookie: "next-auth.session-token=member-session",
			}),
			{} as any
		)) as Response;

		expect(response.headers.get("authorization")).toBeNull();
		expect(response.headers.get("cookie")).toBeNull();
		expect(response.headers.get("set-cookie")).toBeNull();
	});

	it("forwards no requested database config when the SDK sends none", async () => {
		global.fetch = jest.fn().mockResolvedValue({
			ok: true,
			json: async () => ({ valid: true, databaseConfigId: "config-a" }),
		}) as any;

		const response = (await run(
			request("/api/vault/get-secrets", { authorization: "Bearer key-for-a" }),
			{} as any
		)) as Response;

		const forwarded = forwardedHeaders(response);
		expect(forwarded.get("x-database-config-id")).toBe("config-a");
		expect(forwarded.has("x-shield360-database-config-id")).toBe(false);
	});

	it("refuses an invalid key without forwarding the requested database config", async () => {
		global.fetch = jest.fn().mockResolvedValue({
			ok: false,
			json: async () => ({ valid: false }),
		}) as any;

		const response = (await run(
			request("/api/vault/get-secrets", {
				authorization: "Bearer not-a-key",
				"x-shield360-database-config-id": "config-b",
			}),
			{} as any
		)) as Response;

		expect(response.status).toBe(401);
		expect(response.headers.get("x-middleware-override-headers")).toBeNull();
	});

	it("strips a forged tenant header from a session request", async () => {
		getToken.mockResolvedValue({ hasCompletedOnboarding: true });

		const response = (await run(
			request("/api/metrics/request", {
				"x-database-config-id": "config-b",
				"x-shield360-database-config-id": "config-b",
			}),
			{} as any
		)) as Response;

		const forwarded = forwardedHeaders(response);
		expect(response.headers.get("x-middleware-override-headers")).not.toBeNull();
		expect(forwarded.has("x-database-config-id")).toBe(false);
		expect(forwarded.has("x-shield360-database-config-id")).toBe(false);
	});

	it("refuses a key on the API-key management routes", async () => {
		global.fetch = jest.fn() as any;
		for (const path of ["/api/api-key", "/api/api-key/key-1"]) {
			const response = (await run(
				request(path, { authorization: "Bearer key-for-a" }),
				{} as any
			)) as Response;
			expect(response.status).toBe(403);
		}
		expect(global.fetch).not.toHaveBeenCalled();
	});
});
