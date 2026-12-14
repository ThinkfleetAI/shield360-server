/**
 * @jest-environment node
 */
const currentPrincipal = jest.fn();

jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: (...args: unknown[]) => currentPrincipal(...args),
}));

import { requireRouteAccess, withRouteAccess } from "@/lib/access/route-access";

const asRole = (permissions: string[]) => ({
	kind: "user",
	userId: "u1",
	organisationId: "org-1",
	roleKey: "test",
	permissions: new Set(permissions),
});

beforeEach(() => jest.clearAllMocks());

describe("route access", () => {
	it("runs the handler when the role allows it", async () => {
		currentPrincipal.mockResolvedValue(asRole(["metrics.read"]));
		const handler = jest.fn(async (_request?: unknown, _context?: unknown) => new Response("ok", { status: 200 }));
		const response = await withRouteAccess("metrics.read", handler)(new Request("http://x/api/x"), {});
		expect(response.status).toBe(200);
		expect(handler).toHaveBeenCalledTimes(1);
	});

	it("refuses, without running the handler, when it does not", async () => {
		currentPrincipal.mockResolvedValue(asRole(["metrics.read"]));
		const handler = jest.fn();
		const response = await withRouteAccess("vault.read", handler)(new Request("http://x/api/x"), {});
		expect(response.status).toBe(403);
		expect(handler).not.toHaveBeenCalled();
	});

	it("asks for a sign-in when nobody is", async () => {
		currentPrincipal.mockResolvedValue(null);
		expect((await requireRouteAccess("metrics.read"))?.status).toBe(401);
	});

	it("refuses someone who is in no organization", async () => {
		currentPrincipal.mockResolvedValue({ kind: "user", userId: "u1", roleKey: "none", permissions: new Set() });
		expect((await requireRouteAccess("metrics.read"))?.status).toBe(403);
	});
});
