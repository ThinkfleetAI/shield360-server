/**
 * @jest-environment node
 */

// SHIELD: Settings by subscription — data retention is basic on every plan;
// its EU AI Act logs preset needs Compliance, checked in the route because it
// is a value in the body rather than a path (lib/modules/routes.ts).

const mockRefuseWithoutModule = jest.fn(async (_organisationId: string, _module: string): Promise<Response | null> => null);
const mockUpdate = jest.fn(async () => ({ saved: true }));

jest.mock("@/lib/access/route-access", () => ({ withRouteAccess: (_access: string, handler: unknown) => handler }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/modules/enforcement", () => ({
	refuseWithoutModule: (organisationId: string, module: string) => mockRefuseWithoutModule(organisationId, module),
}));
jest.mock("@/lib/platform/retention/routes", () => ({
	NO_STORE: {},
	placeCaller: jest.fn(async () => ({ principal: { userId: "u1" }, organisationId: "org-1" })),
	updateOrganisationLogRetention: (...args: unknown[]) => (mockUpdate as unknown as (...a: unknown[]) => unknown)(...args),
	retentionError: () => Response.json({ err: "failed" }, { status: 500 }),
}));

import { PUT } from "@/app/api/data-retention/log-retention/route";

const put = (body: unknown) =>
	(PUT as unknown as (request: Request) => Promise<Response>)(
		new Request("http://x/api/data-retention/log-retention", { method: "PUT", body: typeof body === "string" ? body : JSON.stringify(body) })
	);

beforeEach(() => {
	mockRefuseWithoutModule.mockReset();
	mockRefuseWithoutModule.mockResolvedValue(null);
	mockUpdate.mockClear();
});

describe("PUT /api/data-retention/log-retention", () => {
	it("asks for Compliance before applying the EU AI Act logs preset, and refuses without it", async () => {
		mockRefuseWithoutModule.mockResolvedValue(Response.json({ code: "module_required", module: "compliance" }, { status: 402 }));
		const res = await put({ preset: "eu_ai_act_logs" });
		expect(res.status).toBe(402);
		expect(mockRefuseWithoutModule).toHaveBeenCalledWith("org-1", "compliance");
		expect(mockUpdate).not.toHaveBeenCalled();
	});

	it("applies the EU AI Act logs preset where Compliance is held", async () => {
		expect((await put({ preset: "eu_ai_act_logs" })).status).toBe(200);
		expect(mockUpdate).toHaveBeenCalled();
	});

	it("never asks for Compliance for the default preset or a number of days", async () => {
		expect((await put({ preset: "default" })).status).toBe(200);
		expect((await put({ days: 30 })).status).toBe(200);
		expect(mockRefuseWithoutModule).not.toHaveBeenCalled();
	});

	it("answers 400 for malformed JSON", async () => {
		expect((await put("{nope")).status).toBe(400);
	});
});
