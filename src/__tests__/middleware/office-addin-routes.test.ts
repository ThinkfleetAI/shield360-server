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

// SHIELD: Shield360 for Microsoft 365 — a person's add-in token is let
// through to the add-in's own routes, which check it; nowhere else.

const TOKEN = `s360oa_${"A".repeat(43)}`;

const makeRequest = (method: string, pathname: string, headers: Record<string, string> = {}) => ({
	method,
	nextUrl: { pathname, search: "" },
	url: `http://localhost${pathname}`,
	headers: new Headers(headers),
});

describe("add-in token routing", () => {
	const fetchMock = jest.fn();
	beforeEach(() => {
		jest.clearAllMocks();
		(getToken as jest.Mock).mockResolvedValue(null);
		(globalThis as any).fetch = fetchMock;
	});

	it("passes an add-in token to /api/office-addin/* without asking verify-key, and drops cookies", async () => {
		const middleware = checkAuth(jest.fn() as any);
		await middleware(makeRequest("GET", "/api/office-addin/me", { authorization: `Bearer ${TOKEN}`, cookie: "next-auth.session-token=x", "x-database-config-id": "cfg_forged" }) as any, {} as any);
		expect(fetchMock).not.toHaveBeenCalled();
		const init = (NextResponse.next as jest.Mock).mock.calls[0][0] as { request: { headers: Headers } };
		expect(init.request.headers.get("cookie")).toBeNull();
		expect(init.request.headers.get("x-database-config-id")).toBeNull();
	});

	it("treats the same token anywhere else as a Bearer key that is not allowed there", async () => {
		const middleware = checkAuth(jest.fn() as any);
		await middleware(makeRequest("GET", "/api/organisation", { authorization: `Bearer ${TOKEN}` }) as any, {} as any);
		expect(NextResponse.json).toHaveBeenCalledWith({ error: "Forbidden" }, { status: 403 });
	});

	it("does not let a path trick move it out of the add-in's routes", async () => {
		const middleware = checkAuth(jest.fn() as any);
		fetchMock.mockResolvedValue({ ok: false });
		await middleware(makeRequest("GET", "/api/office-addin/../vault/get-secrets", { authorization: `Bearer ${TOKEN}` }) as any, {} as any);
		expect(fetchMock).toHaveBeenCalled();
		expect(NextResponse.json).toHaveBeenCalledWith({ error: "Invalid API key" }, { status: 401 });
	});

	it("checks a project API key on the add-in's routes as on any token route", async () => {
		const middleware = checkAuth(jest.fn() as any);
		fetchMock.mockResolvedValue({ ok: true, json: async () => ({ valid: true, databaseConfigId: "cfg_key" }) });
		await middleware(makeRequest("GET", "/api/office-addin/status", { authorization: "Bearer s360_project_key" }) as any, {} as any);
		expect(fetchMock).toHaveBeenCalled();
		const init = (NextResponse.next as jest.Mock).mock.calls[0][0] as { request: { headers: Headers } };
		expect(init.request.headers.get("x-database-config-id")).toBe("cfg_key");
	});
});
