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
	ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN,
	ALLOWED_SHIELD360_ROUTE_PREFIXES_WITHOUT_TOKEN,
} from "@/constants/route";
import { getToken } from "next-auth/jwt";

const makeRequest = (method: string, pathname: string, headers: Record<string, string> = {}) => ({
	method,
	nextUrl: { pathname, search: "" },
	url: `http://localhost${pathname}`,
	headers: { get: (key: string) => headers[key.toLowerCase()] ?? null },
});

describe("collector route authentication", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		(getToken as jest.Mock).mockResolvedValue(null);
	});

	// A machine has no session and no API key: it fetches the CLI, then enrolls
	// with the organisation's install key, then uses its own collector token.
	// Each of those routes checks its own credential in the handler.
	it.each([
		["GET", "/api/cli/install.sh"],
		["GET", "/api/cli/install-cli.sh"],
		["GET", "/api/cli/targets"],
		["GET", "/api/cli/download/shield360-darwin-arm64"],
		// SHIELD: Shield360 Edge downloads and installers.
		["GET", "/api/edge/targets"],
		["GET", "/api/edge/install-edge.sh"],
		["GET", "/api/edge/install-edge.ps1"],
		["GET", "/api/edge/download/shield360-edge-linux-amd64"],
		["POST", "/api/collector/enroll"],
		["POST", "/api/collector/connect"],
		["GET", "/api/collector/device/policy"],
		["POST", "/api/collector/device/otlp/v1/logs"],
		// SHIELD: budget enforcement points ask for a decision with their collector token.
		["GET", "/api/budgets/decision"],
	])("lets an unauthenticated %s %s through to the handler", async (method, path) => {
		const middleware = checkAuth(jest.fn(() => ({ type: "next" })) as any);
		await middleware(makeRequest(method, path) as any, {} as any);
		expect(NextResponse.next).toHaveBeenCalled();
		expect(NextResponse.json).not.toHaveBeenCalled();
	});

	// SHIELD: the browser extension's CORS preflight carries no credential and
	// must reach the handler, which answers it.
	it.each([
		["OPTIONS", "/api/collector/enroll"],
		["OPTIONS", "/api/collector/connect"],
		["POST", "/api/collector/connect"],
		["OPTIONS", "/api/collector/device/policy"],
		["OPTIONS", "/api/collector/device/events"],
		["POST", "/api/collector/device/events"],
	])("lets an unauthenticated %s %s from an extension through", async (method, path) => {
		const middleware = checkAuth(jest.fn(() => ({ type: "next" })) as any);
		await middleware(makeRequest(method, path, { origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop" }) as any, {} as any);
		expect(NextResponse.next).toHaveBeenCalled();
		expect(NextResponse.json).not.toHaveBeenCalled();
		expect(NextResponse.redirect).not.toHaveBeenCalled();

		(NextResponse.json as jest.Mock).mockClear();
		const csrf = checkCsrf(jest.fn(() => ({ type: "next" })) as any);
		await csrf(makeRequest(method, path, { host: "app.local", origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop" }) as any, {} as any);
		expect(NextResponse.json).not.toHaveBeenCalled();
	});

	it("still requires a session for the administrative collector routes", async () => {
		const middleware = checkAuth(jest.fn(() => ({ type: "next" })) as any);
		for (const path of [
			"/api/collector/policy",
			"/api/collector/install-keys",
			// SHIELD: creating a connection code is an administrator action.
			"/api/collector/connect-codes",
			"/api/collector/devices",
			// SHIELD: Edge administration stays behind a session; only its downloads are public.
			"/api/edge/enrollment-tokens",
			"/api/edge/instances",
			"/api/edge/settings",
			"/api/edge/download",
			"/api/visibility/summary",
			"/api/visibility/websites",
			"/api/visibility/flow",
			"/api/visibility/options",
			"/api/visibility/week",
		]) {
			(NextResponse.json as jest.Mock).mockClear();
			await middleware(makeRequest("GET", path) as any, {} as any);
			expect(NextResponse.json).toHaveBeenCalledWith({ error: expect.any(String) }, { status: 401 });
		}
	});

	// Being exempt from auth also exempts a path from the CSRF check, so a
	// cookie-authenticated mutation must never be on the exempt list.
	it("keeps cookie-authenticated collector mutations under CSRF protection", async () => {
		const next = jest.fn(() => ({ type: "next" }));
		const middleware = checkCsrf(next as any);

		await middleware(makeRequest("PUT", "/api/collector/policy", { host: "app.local" }) as any, {} as any);
		expect(NextResponse.json).toHaveBeenCalledWith("Forbidden", { status: 403 });
		expect(next).not.toHaveBeenCalled();

		// SHIELD: the public connect route is exempt; creating its codes is not.
		(NextResponse.json as jest.Mock).mockClear();
		await middleware(makeRequest("POST", "/api/collector/connect-codes", { host: "app.local" }) as any, {} as any);
		expect(NextResponse.json).toHaveBeenCalledWith("Forbidden", { status: 403 });

		(NextResponse.json as jest.Mock).mockClear();
		await middleware(
			makeRequest("POST", "/api/collector/device/otlp/v1/logs", { host: "app.local" }) as any,
			{} as any
		);
		expect(NextResponse.json).not.toHaveBeenCalled();
	});

	it("does not accept a general API key for collector administration", () => {
		expect(ALLOWED_SHIELD360_ROUTES_WITH_TOKEN).not.toContain("/api/collector/policy");
		expect(ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN).toContain("/api/collector/enroll");
		expect(ALLOWED_SHIELD360_ROUTE_PREFIXES_WITHOUT_TOKEN).toEqual(
			expect.arrayContaining(["/api/collector/device/", "/api/cli/"])
		);
	});
});
