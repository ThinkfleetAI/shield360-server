/**
 * @jest-environment node
 *
 * SHIELD: POST /api/subscriptions/suggestions — one click to add a reported
 * plan: costs.manage (403 without it, nothing written), 400 for malformed
 * JSON and bad fields, 404 for a suggestion that no longer stands, and every
 * attempt audited.
 */
const requireRouteAccess = jest.fn();
jest.mock("@/lib/access/route-access", () => ({ requireRouteAccess: (...a: unknown[]) => requireRouteAccess(...a) }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null), refuseWhenLicenseReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
const writeAuditEvent = jest.fn(async () => undefined);
jest.mock("@/lib/audit/record", () => ({
	organisationOfConfig: jest.fn(),
	outcomeOf: (status: number) => (status < 400 ? "success" : "failure"),
	resolveActor: jest.fn(async () => ({ userId: "u1" })),
	writeAuditEvent: (...a: unknown[]) => writeAuditEvent(...(a as [])),
}));
jest.mock("@/lib/platform/collector/session", () => ({
	requireCollectorSession: jest.fn(async () => [null, { userId: "u1", databaseConfigId: "11111111-1111-4111-8111-111111111111" }]),
}));
jest.mock("@/lib/platform/collector/cost", () => ({ loadSubscriptions: jest.fn(async () => []) }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn() }));

const tx = {
	subscription: { findFirst: jest.fn(async () => null), create: jest.fn(async () => ({ id: "sub_new" })), updateMany: jest.fn(async () => ({ count: 1 })) },
	subscriptionSeat: { upsert: jest.fn(async () => ({})), count: jest.fn(async () => 1) },
};
const mockDb = {
	aiAccountIdentity: { findMany: jest.fn() },
	$transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));

import { POST } from "@/app/api/subscriptions/suggestions/route";

const call = (body: string) =>
	(POST as unknown as (r: Request, c: unknown) => Promise<Response>)(
		new Request("http://x/api/subscriptions/suggestions", { method: "POST", body, headers: { "content-type": "application/json" } }),
		{}
	);

beforeEach(() => {
	jest.clearAllMocks();
	requireRouteAccess.mockResolvedValue(null);
	mockDb.aiAccountIdentity.findMany.mockResolvedValue([
		{ userName: "ana", tool: "claude-code", authMode: "account", planTier: "claude_max", rateLimitTier: "default_claude_max_20x", lastSeenAt: new Date() },
	]);
});

describe("POST /api/subscriptions/suggestions", () => {
	it("needs costs.manage, writes nothing without it, and audits the refusal", async () => {
		requireRouteAccess.mockResolvedValue(Response.json({ err: "Forbidden" }, { status: 403 }));
		const res = await call(JSON.stringify({ userName: "ana", tool: "claude-code", planKey: "claude-max-20x" }));
		expect(res.status).toBe(403);
		expect(requireRouteAccess).toHaveBeenCalledWith("costs.manage", expect.anything());
		expect(mockDb.$transaction).not.toHaveBeenCalled();
		expect(writeAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ status: 403, category: "change" }), expect.anything(), expect.anything());
	});

	it("returns 400 for malformed JSON and bad fields", async () => {
		expect((await call("{not json")).status).toBe(400);
		expect((await call(JSON.stringify({ userName: "<script>", tool: "claude-code", planKey: "claude-max-20x" }))).status).toBe(400);
		expect((await call(JSON.stringify({ userName: "ana", tool: "claude-code" }))).status).toBe(400);
		expect(mockDb.$transaction).not.toHaveBeenCalled();
	});

	it("returns 404 for a plan that is not a current suggestion", async () => {
		const res = await call(JSON.stringify({ userName: "ana", tool: "claude-code", planKey: "claude-pro" }));
		expect(res.status).toBe(404);
		expect(mockDb.$transaction).not.toHaveBeenCalled();
	});

	it("creates the subscription at list price with the person's seat, and audits it", async () => {
		const res = await call(JSON.stringify({ userName: "ana", tool: "claude-code", planKey: "claude-max-20x" }));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ subscriptionId: "sub_new", created: true });
		expect(tx.subscription.create).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					databaseConfigId: "11111111-1111-4111-8111-111111111111",
					name: "Claude Max 20x",
					vendor: "anthropic",
					seatCostMonthly: 200,
					matchPlans: "claude_max",
					createdByUserId: "u1",
				}),
			})
		);
		expect(tx.subscriptionSeat.upsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({ subscriptionId: "sub_new", userName: "ana" }) }));
		expect(tx.subscription.updateMany).toHaveBeenCalledWith({
			where: { id: "sub_new", databaseConfigId: "11111111-1111-4111-8111-111111111111", seatsPurchased: { lt: 1 } },
			data: { seatsPurchased: 1 },
		});
		expect(writeAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ status: 200, category: "change", method: "POST" }), expect.anything(), expect.anything());
	});
});
