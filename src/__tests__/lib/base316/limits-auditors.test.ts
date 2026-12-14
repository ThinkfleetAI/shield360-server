// SHIELD: auditor access — auditors hold no seat on a hosted plan.

const mockMemberCount = jest.fn();
const mockInvitedCount = jest.fn();

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		organisationUser: { count: (...a: unknown[]) => mockMemberCount(...a) },
		organisationInvitedUser: { count: (...a: unknown[]) => mockInvitedCount(...a) },
	},
}));
jest.mock("@/lib/base316/config", () => ({ usesBase316: () => true }));
jest.mock("@/lib/base316/plan-record", () => ({ resolvePlanRecord: jest.fn(), snapshotOf: jest.fn() }));

import { usage } from "@/lib/base316/limits";
import { AUDITOR_ROLE_KEY, PROVIDER_ROLE_KEY } from "@/lib/rbac/catalog";

describe("seat usage", () => {
	beforeEach(() => {
		mockMemberCount.mockResolvedValue(3);
		mockInvitedCount.mockResolvedValue(2);
	});

	it("counts members and outstanding invitations", async () => {
		await expect(usage("org-1", "seats")).resolves.toBe(5);
	});

	// SHIELD: managed services — and a monitoring provider's staff, likewise.
	it("leaves auditor and provider memberships and invitations out", async () => {
		await usage("org-1", "seats");
		const where = { organisationId: "org-1", role: { notIn: [AUDITOR_ROLE_KEY, PROVIDER_ROLE_KEY] } };
		// SHIELD: demo — and the demo's synthetic colleague accounts hold no seat.
		expect(mockMemberCount).toHaveBeenCalledWith({ where: { ...where, NOT: { userId: { startsWith: "demo_colleague_" } } } });
		expect(mockInvitedCount).toHaveBeenCalledWith({ where });
	});
});
