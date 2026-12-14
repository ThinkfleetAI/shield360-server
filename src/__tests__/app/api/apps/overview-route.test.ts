/**
 * @jest-environment node
 *
 * SHIELD: app overview — the route refuses a bad app or range with 400 and a
 * caller who is not signed in, and hands the reader the caller's own
 * permissions and environment.
 */
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/audit/route", () => ({ withAccessLog: (_a: unknown, handler: unknown) => handler }));
jest.mock("@/lib/rbac/permissions", () => ({ currentPrincipal: jest.fn() }));
jest.mock("@/lib/alerts/scope", () => {
	class AlertError extends Error {
		constructor(message: string, readonly status = 400) {
			super(message);
		}
	}
	return { AlertError, alertScope: jest.fn() };
});
jest.mock("@/lib/apps/overview", () => ({ readAppOverview: jest.fn(async () => ({ app: "checkout" })) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { GET } from "@/app/api/apps/overview/route";
import { AlertError, alertScope } from "@/lib/alerts/scope";
import { readAppOverview } from "@/lib/apps/overview";
import { currentPrincipal } from "@/lib/rbac/permissions";

const get = (q: string) => GET(new Request(`http://localhost/api/apps/overview?${q}`));

beforeEach(() => {
	jest.clearAllMocks();
	(alertScope as jest.Mock).mockResolvedValue({ organisationId: "org_a", projectId: "p1", databaseConfigId: "cfg_a", userId: "u1" });
	(currentPrincipal as jest.Mock).mockResolvedValue({ permissions: new Set(["logs.read"]) });
});

it("refuses a missing or bad app and an unknown range", async () => {
	expect((await get("")).status).toBe(400);
	expect((await get("app=" + encodeURIComponent("x".repeat(500)))).status).toBe(400);
	expect((await get("app=checkout&range=1y")).status).toBe(400);
	expect(readAppOverview).not.toHaveBeenCalled();
});

it("refuses a caller with no session", async () => {
	(alertScope as jest.Mock).mockRejectedValue(new AlertError("Unauthorized", 401));
	expect((await get("app=checkout")).status).toBe(401);
});

it("reads with the caller's permissions, 24 hours by default", async () => {
	const res = await get("app=checkout");
	expect(res.status).toBe(200);
	expect(readAppOverview).toHaveBeenCalledWith(expect.objectContaining({ databaseConfigId: "cfg_a" }), { permissions: new Set(["logs.read"]), auditor: false }, "checkout", "24h");
});
