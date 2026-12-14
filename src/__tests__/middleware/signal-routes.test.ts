// SHIELD: span rules — the bundled collector's internal routes reach their
// handler without a session only when the signal secret header is present
// (the handler compares it), are exempt from CSRF, and open nothing else
// under /api/internal.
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
import { SIGNAL_INTERNAL_ROUTES, SIGNAL_SECRET_HEADER } from "@/constants/route";
import { getToken } from "next-auth/jwt";

const makeRequest = (method: string, pathname: string, headers: Record<string, string> = {}) => ({
	method,
	nextUrl: { pathname, search: "" },
	url: `http://localhost${pathname}`,
	headers: { get: (key: string) => headers[key.toLowerCase()] ?? null },
});

describe("signal routes in middleware", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		(getToken as jest.Mock).mockResolvedValue(null);
	});

	it("covers exactly the two collector routes", () => {
		expect(SIGNAL_INTERNAL_ROUTES).toEqual(["/api/internal/alerts/span-rules", "/api/internal/alerts/span-matches"]);
	});

	it.each([
		["GET", "/api/internal/alerts/span-rules"],
		["POST", "/api/internal/alerts/span-matches"],
	])("lets %s %s through with the secret header, exempt from CSRF", async (method, path) => {
		const auth = checkAuth(jest.fn(() => ({ type: "next" })) as any);
		await auth(makeRequest(method, path, { [SIGNAL_SECRET_HEADER]: "anything" }) as any, {} as any);
		expect(NextResponse.next).toHaveBeenCalled();
		expect(NextResponse.json).not.toHaveBeenCalled();

		const csrf = checkCsrf(jest.fn(() => ({ type: "next" })) as any);
		await csrf(makeRequest(method, path, { host: "shield360" }) as any, {} as any);
		expect(NextResponse.json).not.toHaveBeenCalled();
	});

	it("refuses them without the header, even with a session", async () => {
		(getToken as jest.Mock).mockResolvedValue({ id: "user_1", hasCompletedOnboarding: true });
		const auth = checkAuth(jest.fn(() => ({ type: "next" })) as any);
		await auth(makeRequest("POST", "/api/internal/alerts/span-matches") as any, {} as any);
		expect(NextResponse.json).toHaveBeenCalledWith({ error: "Forbidden" }, { status: 403 });
	});

	it("opens nothing else under /api/internal/alerts", async () => {
		const auth = checkAuth(jest.fn(() => ({ type: "next" })) as any);
		await auth(makeRequest("POST", "/api/internal/alerts/other", { [SIGNAL_SECRET_HEADER]: "anything" }) as any, {} as any);
		expect(NextResponse.json).toHaveBeenCalledWith({ error: "Unauthorized" }, { status: 401 });
	});
});
