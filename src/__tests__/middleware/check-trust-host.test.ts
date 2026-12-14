/**
 * @jest-environment node
 */

// SHIELD: trust center — on the trust host the middleware answers itself: the
// root shows the trust page, the trust API and Bot Check's challenge pass with
// no cookie, authorization or tenant header, and everything else is a 404.
// Other hosts are untouched. The public pages stay outside the matcher, and the
// form's API needs no session.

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

import fs from "fs";
import path from "path";
import checkTrustHost from "@/middleware/check-trust-host";
import { ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN } from "@/constants/route";

const TRUST = "trust.shield360.test";
const saved = process.env.SHIELD360_TRUST_HOST;

type Result = { kind: string; status: number; url?: string; headers?: Headers };

const request = (host: string, pathname: string, headers: Record<string, string> = {}) => {
	const url = new URL(`https://${host}${pathname}`);
	return { method: "GET", url: url.href, headers: new Headers({ host, ...headers }), nextUrl: Object.assign(url, { clone: () => new URL(url.href) }) };
};

const run = async (req: ReturnType<typeof request>) => {
	const next = jest.fn(async () => ({ kind: "saas", status: 200 }));
	const response = (await checkTrustHost(next as never)(req as never, {} as never)) as unknown as Result;
	return { response, next };
};

beforeEach(() => {
	process.env.SHIELD360_TRUST_HOST = TRUST;
});
afterAll(() => {
	process.env.SHIELD360_TRUST_HOST = saved;
});

describe("checkTrustHost", () => {
	it("leaves every other host to the rest of the chain", async () => {
		const { response, next } = await run(request("app.shield360.test", "/settings"));
		expect(response.kind).toBe("saas");
		expect(next).toHaveBeenCalled();
	});

	it("does nothing when no trust host is configured", async () => {
		delete process.env.SHIELD360_TRUST_HOST;
		const { response } = await run(request(TRUST, "/login"));
		expect(response.kind).toBe("saas");
	});

	it("shows the trust page at the root", async () => {
		const { response, next } = await run(request(TRUST, "/home"));
		expect(response.kind).toBe("rewrite");
		expect(new URL(response.url!).pathname).toBe("/trust");
		expect(next).not.toHaveBeenCalled();
	});

	it("passes the trust API without cookies, authorization or tenant headers", async () => {
		const { response } = await run(
			request(TRUST, "/api/trust/access-requests", { cookie: "next-auth.session-token=abc", authorization: "Bearer x", "x-database-config-id": "cfg" })
		);
		expect(response.kind).toBe("next");
		for (const name of ["cookie", "authorization", "x-database-config-id"]) expect(response.headers!.get(name)).toBeNull();
	});

	it("is a 404 for sign-in, the console and every other API", async () => {
		for (const pathname of ["/login", "/settings/super-admin/trust-center", "/api/admin/trust", "/api/organisation"]) {
			const { response, next } = await run(request(TRUST, pathname));
			expect([pathname, response.status]).toEqual([pathname, 404]);
			expect(next).not.toHaveBeenCalled();
		}
	});
});

describe("trust center routing", () => {
	const source = fs.readFileSync(path.join(__dirname, "..", "..", "middleware.ts"), "utf8");
	const matcher = Array.from(/matcher:\s*\[([\s\S]*?)\]/.exec(source)![1].matchAll(/"([^"]+)"/g), (m) => m[1]);

	it("keeps the public pages outside the matcher, so no sign-in is asked for", () => {
		expect(matcher.filter((p) => p === "/trust" || p.startsWith("/trust/"))).toEqual([]);
	});

	it("lets the form's API through without a session, and nothing else of the trust center", () => {
		expect(ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN.filter((p) => p.includes("trust"))).toEqual(["/api/trust/access-requests"]);
	});
});
