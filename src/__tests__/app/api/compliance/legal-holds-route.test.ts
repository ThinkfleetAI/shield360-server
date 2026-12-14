/**
 * @jest-environment node
 */

// SHIELD: product modules — legal holds stay viewable whatever the
// organisation holds: the list answers with the holds and `canCreate: false`
// where placing a new one is not included, and placing one is still refused.

const mockEntitled = { refuse: false };
jest.mock("@/lib/rbac/entitlements", () => ({
	entitled: jest.fn(async () =>
		mockEntitled.refuse ? Response.json({ err: "This is not included in your plan.", feature: "legal_hold", upgrade: true }, { status: 402 }) : null
	),
}));
jest.mock("@/lib/platform/compliance/legal-holds", () => ({
	holdAdmin: jest.fn(async () => ({ tenantId: "cfg_1", userId: "u1", email: "a@x.test" })),
	listHolds: jest.fn(async () => [{ id: "hold_1", name: "Matter 7", status: "active" }]),
	createHold: jest.fn(async () => ({ id: "hold_2" })),
	parseHoldInput: jest.fn(() => [null, { name: "x" }]),
}));
jest.mock("@/lib/modules/enforcement", () => ({ withModuleAccess: (handler: unknown) => handler }));
jest.mock("@/lib/audit/route", () => ({ withAudit: (handler: unknown) => handler }));

import { GET, POST } from "@/app/api/compliance/legal-holds/route";

beforeEach(() => (mockEntitled.refuse = false));

describe("GET /api/compliance/legal-holds", () => {
	it("lists existing holds and says a new one may be placed", async () => {
		const res = await (GET as unknown as () => Promise<Response>)();
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ data: [{ id: "hold_1", name: "Matter 7", status: "active" }], canCreate: true });
	});

	it("still lists them where legal holds are not included, so they can be seen and released", async () => {
		mockEntitled.refuse = true;
		const res = await (GET as unknown as () => Promise<Response>)();
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ data: [{ id: "hold_1" }], canCreate: false });
	});

	it("refuses placing a new hold there", async () => {
		mockEntitled.refuse = true;
		const res = await (POST as unknown as (r: Request) => Promise<Response>)(new Request("http://x/api/compliance/legal-holds", { method: "POST", body: "{}" }));
		expect(res.status).toBe(402);
	});
});
