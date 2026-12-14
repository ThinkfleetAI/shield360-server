// SHIELD: plans — a stored plan that missed its Base316 webhook does not refuse
// a paying organisation: the plan is read from Base316 again before refusing.

const mockMemberCount = jest.fn();
const mockResolve = jest.fn();
const mockSync = jest.fn();

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		organisationUser: { count: (...a: unknown[]) => mockMemberCount(...a) },
		organisationInvitedUser: { count: () => Promise.resolve(0) },
	},
}));
jest.mock("@/lib/base316/config", () => ({ usesBase316: () => true }));
jest.mock("@/lib/demo/config", () => ({ isDemoOrganisationId: () => false, DEMO_COLLEAGUE_ID_PREFIX: "demo_colleague_" }));
jest.mock("@/lib/base316/plan-record", () => ({
	resolvePlanRecord: (...a: unknown[]) => mockResolve(...a),
	syncPlanFromBase316: (...a: unknown[]) => mockSync(...a),
	// Personal allows one member; Enterprise has no member cap.
	snapshotOf: (record: { plan: string }) => ({ limits: { seats: record.plan === "personal" ? 1 : null } }),
}));

import { checkCloudPlanLimit, resetPlanRecheck } from "@/lib/base316/limits";

const personal = { organisationId: "org-1", plan: "personal" };
const enterprise = { organisationId: "org-1", plan: "enterprise" };

describe("re-checking the plan before refusing a seat", () => {
	beforeEach(() => {
		resetPlanRecheck();
		mockSync.mockReset();
		mockMemberCount.mockResolvedValue(1);
		mockResolve.mockResolvedValue(personal);
		jest.spyOn(console, "warn").mockImplementation(() => undefined);
	});

	it("lets the member in when Base316 says the plan is Enterprise", async () => {
		mockSync.mockResolvedValue(enterprise);
		await expect(checkCloudPlanLimit("org-1", "seats", 1)).resolves.toBeNull();
		expect(mockSync).toHaveBeenCalledWith("org-1");
		expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("did not arrive"));
	});

	it("still refuses when Base316 agrees the plan is Personal", async () => {
		mockSync.mockResolvedValue(personal);
		await expect(checkCloudPlanLimit("org-1", "seats", 1)).resolves.toEqual({ resource: "seats", allowed: 1, used: 1 });
	});

	it("keeps the stored answer when Base316 cannot be asked", async () => {
		mockSync.mockResolvedValue(null);
		await expect(checkCloudPlanLimit("org-1", "seats", 1)).resolves.toEqual({ resource: "seats", allowed: 1, used: 1 });
		mockSync.mockRejectedValue(new Error("down"));
		resetPlanRecheck();
		await expect(checkCloudPlanLimit("org-1", "seats", 1)).resolves.toEqual({ resource: "seats", allowed: 1, used: 1 });
	});

	it("asks Base316 at most once a minute per organization", async () => {
		mockSync.mockResolvedValue(personal);
		await checkCloudPlanLimit("org-1", "seats", 1);
		await checkCloudPlanLimit("org-1", "seats", 1);
		expect(mockSync).toHaveBeenCalledTimes(1);
	});

	it("does not ask Base316 when the stored plan already allows it", async () => {
		mockResolve.mockResolvedValue(enterprise);
		await expect(checkCloudPlanLimit("org-1", "seats", 1)).resolves.toBeNull();
		expect(mockSync).not.toHaveBeenCalled();
	});
});
