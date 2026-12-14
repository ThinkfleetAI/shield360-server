/**
 * @jest-environment node
 */
const mockPrisma = {
	organisationPlan: { findMany: jest.fn(), update: jest.fn() },
	collectorDevice: { findFirst: jest.fn() },
	organisationUser: { findMany: jest.fn() },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
const mockClose = jest.fn();
jest.mock("@/lib/offboarding/lifecycle", () => ({ closeOrganisation: (...a: unknown[]) => mockClose(...a) }));
const mockAudit = jest.fn();
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: (...a: unknown[]) => mockAudit(...a) }));
const mockWarn = jest.fn();
jest.mock("@/lib/mail/plan-notices", () => ({ sendIdleWarning: (...a: unknown[]) => mockWarn(...a) }));
jest.mock("@/lib/demo/config", () => ({ isDemoOrganisationId: () => false }));

import { idleSettings, runIdleCleanup } from "@/lib/base316/idle-cleanup";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-12-31T00:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);
const candidate = (over: Record<string, unknown> = {}) => ({
	organisationId: "org-1",
	lastActivityAt: daysAgo(70),
	idleWarnedAt: null,
	organisation: { name: "Personal", createdAt: daysAgo(200) },
	...over,
});

beforeEach(() => {
	jest.clearAllMocks();
	mockPrisma.collectorDevice.findFirst.mockResolvedValue(null);
	mockPrisma.organisationUser.findMany.mockResolvedValue([{ user: { email: "owner@example.com" } }]);
	mockPrisma.organisationPlan.update.mockResolvedValue({});
	mockClose.mockResolvedValue({ changed: true });
});

describe("idle settings", () => {
	it("default to the catalog and keep closing after warning", () => {
		expect(idleSettings({})).toEqual({ warnAfterDays: 60, closeAfterDays: 75 });
		expect(idleSettings({ SHIELD360_FREE_IDLE_WARN_DAYS: "30", SHIELD360_FREE_IDLE_CLOSE_DAYS: "10" })).toEqual({
			warnAfterDays: 30,
			closeAfterDays: 31,
		});
	});
});

describe("idle cleanup of free organizations", () => {
	it("only ever looks at Personal organizations that are not already closing", async () => {
		mockPrisma.organisationPlan.findMany.mockResolvedValue([]);
		await runIdleCleanup(NOW);
		const { where } = mockPrisma.organisationPlan.findMany.mock.calls[0][0];
		expect(where.plan).toBe("personal");
		expect(where.organisation.terminatedAt).toBeNull();
	});

	it("warns the owners first, and does not close", async () => {
		mockPrisma.organisationPlan.findMany.mockResolvedValue([candidate()]);
		const outcome = await runIdleCleanup(NOW);
		expect(outcome).toMatchObject({ warned: 1, closed: 0 });
		expect(mockWarn).toHaveBeenCalledWith(expect.objectContaining({ to: ["owner@example.com"], idleDays: 70, closeInDays: 15 }));
		expect(mockPrisma.organisationPlan.update).toHaveBeenCalledWith({ where: { organisationId: "org-1" }, data: { idleWarnedAt: NOW } });
		expect(mockClose).not.toHaveBeenCalled();
	});

	it("closes through the closure flow once idle long enough and warned long enough ago", async () => {
		mockPrisma.organisationPlan.findMany.mockResolvedValue([candidate({ lastActivityAt: daysAgo(80), idleWarnedAt: daysAgo(16) })]);
		const outcome = await runIdleCleanup(NOW);
		expect(outcome.closed).toBe(1);
		expect(mockClose).toHaveBeenCalledWith({ organisationId: "org-1", reason: "idle_free", now: NOW });
	});

	it("does not close when the warning is too recent, even if the idle days are past", async () => {
		mockPrisma.organisationPlan.findMany.mockResolvedValue([candidate({ lastActivityAt: daysAgo(100), idleWarnedAt: daysAgo(2) })]);
		expect((await runIdleCleanup(NOW)).closed).toBe(0);
		expect(mockClose).not.toHaveBeenCalled();
	});

	it("counts a device reporting as activity", async () => {
		mockPrisma.organisationPlan.findMany.mockResolvedValue([candidate({ lastActivityAt: daysAgo(100), idleWarnedAt: daysAgo(30) })]);
		mockPrisma.collectorDevice.findFirst.mockResolvedValue({ lastSeenAt: daysAgo(1) });
		const outcome = await runIdleCleanup(NOW);
		expect(outcome).toMatchObject({ warned: 0, closed: 0 });
	});

	it("warns again rather than closing when there was activity after the last warning", async () => {
		mockPrisma.organisationPlan.findMany.mockResolvedValue([candidate({ lastActivityAt: daysAgo(80), idleWarnedAt: daysAgo(90) })]);
		const outcome = await runIdleCleanup(NOW);
		expect(outcome).toMatchObject({ warned: 1, closed: 0 });
	});
});
