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

const makeRequest = (method: string, pathname: string, headers: Record<string, string> = {}) => ({
	method,
	nextUrl: { pathname, search: "" },
	url: `http://localhost${pathname}`,
	headers: { get: (key: string) => headers[key.toLowerCase()] ?? null },
});

describe("browser extension route authentication", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		(getToken as jest.Mock).mockResolvedValue(null);
	});

	// Chrome and Edge fetch the update manifest and the .crx in the background,
	// with no cookies. The package holds no secrets.
	it.each([
		["GET", "/api/extension/updates.xml"],
		["GET", "/api/extension/download/shield360-extension.crx"],
		["GET", "/api/extension/download/shield360-extension.zip"],
		// SHIELD: the editor extension package, the same for everyone.
		["GET", "/api/ide/download/shield360-ide.vsix"],
	])("lets an unauthenticated %s %s through to the handler", async (method, path) => {
		const middleware = checkAuth(jest.fn(() => ({ type: "next" })) as any);
		await middleware(makeRequest(method, path) as any, {} as any);
		expect(NextResponse.next).toHaveBeenCalled();
		expect(NextResponse.json).not.toHaveBeenCalled();
		expect(NextResponse.redirect).not.toHaveBeenCalled();
	});

	it.each(["/api/extension/info", "/api/extension/updates.xml/../info", "/api/extension/updates.xmlx", "/api/extension", "/api/ide/info"])(
		"still requires a session for %s",
		async (path) => {
			const middleware = checkAuth(jest.fn(() => ({ type: "next" })) as any);
			await middleware(makeRequest("GET", path) as any, {} as any);
			expect(NextResponse.json).toHaveBeenCalledWith({ error: expect.any(String) }, { status: 401 });
		}
	);
});
