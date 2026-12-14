/**
 * @jest-environment node
 *
 * SHIELD: incident memory — the resolve route takes an optional fix: an empty
 * body resolves without one, a JSON body is passed on, malformed JSON is a 400.
 * Permission (alerts.manage) and audit are applied by the wrappers.
 */
jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: (permission: string, handler: object) => Object.assign(handler, { permission }),
}));
jest.mock("@/lib/audit/route", () => ({ withAudit: (handler: unknown) => handler }));
jest.mock("@/lib/alerts/route", () => ({
	routeId: async (ctx: { params: Record<string, string> }) => ctx.params.id,
	withAlertScope: async (_request: Request, fn: (scope: unknown) => Promise<unknown>) => Response.json(await fn({ organisationId: "org", projectId: "proj" })),
}));
jest.mock("@/lib/incidents/store", () => ({ resolveIncident: jest.fn(async () => ({ id: "inc1", status: "resolved" })) }));

import * as Resolve from "@/app/api/alerting/incidents/[id]/resolve/route";
import { resolveIncident } from "@/lib/incidents/store";

const mockResolve = resolveIncident as unknown as jest.Mock;

const post = (body?: string) => new Request("http://x/api/alerting/incidents/inc1/resolve", { method: "POST", ...(body !== undefined ? { body } : {}) });
const ctx = { params: { id: "inc1" } };

beforeEach(() => mockResolve.mockClear());

it("needs alerts.manage", () => {
	expect((Resolve.POST as any).permission).toBe("alerts.manage");
});

it("resolves without a fix when the body is empty", async () => {
	const res = await (Resolve.POST as any)(post(), ctx);
	expect(res.status).toBe(200);
	expect(mockResolve).toHaveBeenCalledWith({ organisationId: "org", projectId: "proj" }, "inc1", null);
});

it("passes a fix on", async () => {
	await (Resolve.POST as any)(post(JSON.stringify({ fixKind: "rollback", note: "rolled back" })), ctx);
	expect(mockResolve.mock.calls[0][2]).toEqual({ fixKind: "rollback", note: "rolled back" });
});

it("refuses malformed JSON with a 400", async () => {
	const res = await (Resolve.POST as any)(post("{not json"), ctx);
	expect(res.status).toBe(400);
	expect(mockResolve).not.toHaveBeenCalled();
});
