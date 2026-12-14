/**
 * @jest-environment node
 */

// SHIELD: customer portal — host-based routing. The portal host serves only
// portal pages (rewritten to /portal/...), portal APIs, static assets and the
// health probe; everything else there is a 404 and never reaches the SaaS
// chain. Every other host 404s /portal and /api/portal. With
// SHIELD360_PORTAL_HOST unset there is no portal anywhere.

// next/server is replaced as in the other middleware suites: jest.setup's
// Response polyfill is not the one NextResponse extends.
jest.mock("next/server", () => {
	class MockResponse {
		status: number;
		kind = "response";
		constructor(_body: unknown, init?: { status?: number }) {
			this.status = init?.status ?? 200;
		}
		static rewrite(url: URL, init: { request: { headers: Headers } }) {
			return { kind: "rewrite", status: 200, url: String(url), headers: init.request.headers };
		}
		static next(init: { request: { headers: Headers } }) {
			return { kind: "next", status: 200, headers: init.request.headers };
		}
	}
	return { NextResponse: MockResponse };
});

import checkPortalHost from "@/middleware/check-portal-host";
import { configuredPortalHost, isPortalHostRequest, portalHostDecision } from "@/lib/portal/host";

const PORTAL = "portal.shield360.test";
const SAAS = "app.shield360.test";
const saved = process.env.SHIELD360_PORTAL_HOST;

type Result = { kind: string; status: number; url?: string; headers?: Headers };

const request = (host: string, path: string, headers: Record<string, string> = {}, method = "GET") => {
	const url = new URL(`https://${host}${path}`);
	return { method, url: url.href, headers: new Headers({ host, ...headers }), nextUrl: Object.assign(url, { clone: () => new URL(url.href) }) };
};

const run = async (req: ReturnType<typeof request>) => {
	const next = jest.fn(async () => ({ kind: "saas", status: 200 }));
	const response = (await checkPortalHost(next as never)(req as never, {} as never)) as unknown as Result;
	return { response, next };
};

const rewriteOf = (response: Result) => (response.kind === "rewrite" ? response.url : null);

beforeEach(() => {
	process.env.SHIELD360_PORTAL_HOST = PORTAL;
});
afterAll(() => {
	if (saved === undefined) delete process.env.SHIELD360_PORTAL_HOST;
	else process.env.SHIELD360_PORTAL_HOST = saved;
});

describe("portal host configuration", () => {
	it("is off when unset, blank or not a bare host", () => {
		expect(configuredPortalHost({})).toBeNull();
		expect(configuredPortalHost({ SHIELD360_PORTAL_HOST: "  " })).toBeNull();
		expect(configuredPortalHost({ SHIELD360_PORTAL_HOST: "https://portal.x/y" })).toBeNull();
		expect(configuredPortalHost({ SHIELD360_PORTAL_HOST: "Portal.Shield360.AI" })).toBe("portal.shield360.ai");
	});

	it("matches Host or any X-Forwarded-Host entry, with or without a port", () => {
		const env = { SHIELD360_PORTAL_HOST: PORTAL };
		const h = (values: Record<string, string>) => ({ get: (name: string) => values[name.toLowerCase()] ?? null });
		expect(isPortalHostRequest(h({ host: PORTAL }), env)).toBe(true);
		expect(isPortalHostRequest(h({ host: `${PORTAL}:443` }), env)).toBe(true);
		expect(isPortalHostRequest(h({ host: "10.0.0.1", "x-forwarded-host": `other.test, ${PORTAL}` }), env)).toBe(true);
		expect(isPortalHostRequest(h({ host: SAAS }), env)).toBe(false);
		expect(isPortalHostRequest(h({ host: `evil.${PORTAL}.attacker.test` }), env)).toBe(false);
		expect(isPortalHostRequest(h({ host: PORTAL }), {})).toBe(false);
	});

	it("decides each path on the portal host", () => {
		expect(portalHostDecision("/home")).toEqual({ kind: "rewrite", pathname: "/portal" });
		expect(portalHostDecision("/downloads")).toEqual({ kind: "rewrite", pathname: "/portal/downloads" });
		expect(portalHostDecision("/support/ckabc123")).toEqual({ kind: "rewrite", pathname: "/portal/support/ckabc123" });
		expect(portalHostDecision("/support/a/b")).toEqual({ kind: "not_found" });
		expect(portalHostDecision("/api/portal/me")).toEqual({ kind: "pass" });
		expect(portalHostDecision("/api/health")).toEqual({ kind: "pass" });
		for (const path of ["/dashboard", "/login", "/api/organisation", "/api/auth/session", "/settings/super-admin/licenses", "/api/admin/portal/customers"]) {
			expect([path, portalHostDecision(path).kind]).toEqual([path, "not_found"]);
		}
	});
});

describe("on the portal host", () => {
	it.each([
		["/home", "/portal"],
		["/sign-in", "/portal/sign-in"],
		["/downloads", "/portal/downloads"],
		["/deployments", "/portal/deployments"],
		["/support", "/portal/support"],
		["/support/ckticket1", "/portal/support/ckticket1"],
		["/team", "/portal/team"],
		["/magic-link?token=abc", "/portal/magic-link"],
	])("rewrites %s to %s without running the SaaS chain", async (path, target) => {
		const { response, next } = await run(request(PORTAL, path));
		expect(next).not.toHaveBeenCalled();
		expect(new URL(rewriteOf(response) as string).pathname).toBe(target);
	});

	it("passes portal APIs and the health probe straight through, not to the SaaS chain", async () => {
		for (const path of ["/api/portal/me", "/api/portal/auth/login", "/portal/downloads", "/api/health"]) {
			const { response, next } = await run(request(PORTAL, path));
			expect(next).not.toHaveBeenCalled();
			expect(response.kind).toBe("next");
		}
	});

	it.each(["/dashboard", "/login", "/register", "/settings/super-admin/licenses", "/api/organisation", "/api/auth/session", "/api/admin/portal/customers", "/api/admin/licenses", "/onboarding"])(
		"answers %s with a 404",
		async (path) => {
			const { response, next } = await run(request(PORTAL, path));
			expect(next).not.toHaveBeenCalled();
			expect(response.status).toBe(404);
		}
	);

	it("strips client-sent middleware and tenant headers and any Authorization header", async () => {
		const { response } = await run(
			request(PORTAL, "/api/portal/me", { "x-middleware-subrequest": "middleware", "x-database-config-id": "cfg", authorization: "Bearer key" })
		);
		const forwarded = response.headers as Headers;
		expect(forwarded.get("x-middleware-subrequest")).toBeNull();
		expect(forwarded.get("x-database-config-id")).toBeNull();
		expect(forwarded.get("authorization")).toBeNull();
		expect(forwarded.get("host")).toBe(PORTAL);
	});

	it("is recognized by X-Forwarded-Host as well", async () => {
		const { response, next } = await run(request("10.0.0.5", "/dashboard", { "x-forwarded-host": PORTAL }));
		expect(next).not.toHaveBeenCalled();
		expect(response.status).toBe(404);
	});
});

describe("on any other host", () => {
	it.each(["/portal", "/portal/downloads", "/Portal/team", "/api/portal/me", "/api/portal/auth/login", "/api//portal/me"])("answers %s with a 404", async (path) => {
		const { response, next } = await run(request(SAAS, path, {}, "POST"));
		expect(next).not.toHaveBeenCalled();
		expect(response.status).toBe(404);
	});

	it("hands SaaS paths to the SaaS chain unchanged", async () => {
		for (const path of ["/dashboard", "/home", "/api/organisation", "/downloads"]) {
			const { next } = await run(request(SAAS, path));
			expect(next).toHaveBeenCalledTimes(1);
		}
	});
});

describe("with the portal off (SHIELD360_PORTAL_HOST unset)", () => {
	beforeEach(() => {
		delete process.env.SHIELD360_PORTAL_HOST;
	});

	it("serves no portal on any host, including the would-be portal host", async () => {
		for (const host of [PORTAL, SAAS]) {
			expect((await run(request(host, "/portal"))).response.status).toBe(404);
			expect((await run(request(host, "/api/portal/me"))).response.status).toBe(404);
		}
	});

	it("leaves every other request to the SaaS chain", async () => {
		const { next } = await run(request(PORTAL, "/home"));
		expect(next).toHaveBeenCalledTimes(1);
	});
});
