import { NextResponse } from "next/server";

jest.mock("next/server", () => ({
	NextResponse: {
		json: jest.fn((body, init) => ({ body, init })),
	},
}));

import checkCsrf from "@/middleware/check-csrf";

const makeRequest = (
	method: string,
	pathname: string,
	headers: Record<string, string | undefined> = {}
) => ({
	method,
	nextUrl: { pathname },
	headers: {
		get: (key: string) => headers[key.toLowerCase()],
	},
});

const makeFetchEvent = () => ({} as any);

describe("checkCsrf", () => {
	const nextHandler = jest.fn();
	let middleware: ReturnType<typeof checkCsrf>;

	beforeEach(() => {
		jest.clearAllMocks();
		middleware = checkCsrf(nextHandler);
	});

	it("blocks state-changing API requests from a different origin", async () => {
		const req = makeRequest("POST", "/api/db-config", {
			origin: "https://evil.example.com",
			host: "app.example.com",
		});

		const result = await middleware(req as any, makeFetchEvent());

		expect(NextResponse.json).toHaveBeenCalledWith("Forbidden", {
			status: 403,
		});
		expect(result).toEqual({ body: "Forbidden", init: { status: 403 } });
		expect(nextHandler).not.toHaveBeenCalled();
	});

	// SHIELD: Shield360 Bot Check — a customer's server has no Origin or CSRF token; the console's routes stay protected.
	it("lets a server post to siteverify, and nothing else under bot check", async () => {
		await middleware(makeRequest("POST", "/api/bot-check/siteverify", { host: "app.example.com" }) as any, makeFetchEvent());
		expect(nextHandler).toHaveBeenCalledTimes(1);
		await middleware(makeRequest("POST", "/api/bot-check/sites", { host: "app.example.com" }) as any, makeFetchEvent());
		expect(nextHandler).toHaveBeenCalledTimes(1);
		expect(NextResponse.json).toHaveBeenCalledWith("Forbidden", { status: 403 });
	});

	// SHIELD: browser monitoring — a customer's page posts cross-site; the console's key routes stay protected.
	it("lets a browser post telemetry cross-site, and nothing else of browser monitoring", async () => {
		await middleware(makeRequest("POST", "/api/browser-ingest/v1/traces", { host: "app.example.com", origin: "https://shop.example.com" }) as any, makeFetchEvent());
		expect(nextHandler).toHaveBeenCalledTimes(1);
		await middleware(makeRequest("POST", "/api/browser-keys", { host: "app.example.com", origin: "https://shop.example.com" }) as any, makeFetchEvent());
		expect(nextHandler).toHaveBeenCalledTimes(1);
		expect(NextResponse.json).toHaveBeenCalledWith("Forbidden", { status: 403 });
	});

	it("blocks protected state-changing API requests without an Origin header", async () => {
		const req = makeRequest("POST", "/api/db-config", {
			host: "app.example.com",
		});

		const result = await middleware(req as any, makeFetchEvent());

		expect(NextResponse.json).toHaveBeenCalledWith("Forbidden", {
			status: 403,
		});
		expect(result).toEqual({ body: "Forbidden", init: { status: 403 } });
		expect(nextHandler).not.toHaveBeenCalled();
	});

	it("allows state-changing API requests from the same origin", async () => {
		const req = makeRequest("DELETE", "/api/api-key/key-1", {
			origin: "https://app.example.com",
			host: "app.example.com",
		});

		await middleware(req as any, makeFetchEvent());

		expect(nextHandler).toHaveBeenCalledWith(req, expect.anything());
	});

	it("skips Origin enforcement for token-auth API routes", async () => {
		const req = makeRequest("POST", "/api/vault/get-secrets", {
			host: "app.example.com",
		});

		await middleware(req as any, makeFetchEvent());

		expect(nextHandler).toHaveBeenCalledWith(req, expect.anything());
	});

	// SHIELD: customer portal SSO — the IdP posts the SAML response cross-site.
	it("lets an identity provider post to a portal customer's SAML ACS, and nothing else under /api/portal", async () => {
		const acs = makeRequest("POST", "/api/portal/sso/cust_123/saml/acs", { origin: "https://idp.acme.test", host: "portal.example.com" });
		await middleware(acs as any, makeFetchEvent());
		expect(nextHandler).toHaveBeenCalledWith(acs, expect.anything());

		nextHandler.mockClear();
		for (const pathname of ["/api/portal/sso/discover", "/api/portal/sso/cust_123/saml/acs/extra", "/api/portal/auth/login", "/api/portal/sso/a/b/saml/acs"]) {
			const req = makeRequest("POST", pathname, { origin: "https://evil.example.com", host: "portal.example.com" });
			const result = await middleware(req as any, makeFetchEvent());
			expect(result).toEqual({ body: "Forbidden", init: { status: 403 } });
		}
		expect(nextHandler).not.toHaveBeenCalled();
	});

	it("skips token-auth API routes", async () => {
		const req = makeRequest("POST", "/api/rule-engine/evaluate", {
			origin: "https://evil.example.com",
			host: "app.example.com",
		});

		await middleware(req as any, makeFetchEvent());

		expect(nextHandler).toHaveBeenCalledWith(req, expect.anything());
	});
});
