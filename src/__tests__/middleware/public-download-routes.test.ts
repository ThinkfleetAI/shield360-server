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
import { getToken } from "next-auth/jwt";

// SHIELD: public downloads — static files anyone may fetch without a
// session or key (kubectl apply -f <server>/api/downloads/...). Only the
// listed files are public; /api/downloads is not a public prefix.

const makeRequest = (method: string, pathname: string) => ({
	method,
	nextUrl: { pathname, search: "" },
	url: `http://localhost${pathname}`,
	headers: { get: () => null },
});

describe("public download routes", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		(getToken as jest.Mock).mockResolvedValue(null);
	});

	it("lets an unauthenticated GET of the Tetragon policies through to the handler", async () => {
		const middleware = checkAuth(jest.fn(() => ({ type: "next" })) as any);
		await middleware(makeRequest("GET", "/api/downloads/tetragon-policies") as any, {} as any);
		expect(NextResponse.next).toHaveBeenCalled();
		expect(NextResponse.json).not.toHaveBeenCalled();
	});

	it("does not open the rest of /api/downloads", async () => {
		const middleware = checkAuth(jest.fn(() => ({ type: "next" })) as any);
		await middleware(makeRequest("GET", "/api/downloads/something-else") as any, {} as any);
		expect(NextResponse.json).toHaveBeenCalledWith({ error: expect.any(String) }, { status: 401 });
	});
});
