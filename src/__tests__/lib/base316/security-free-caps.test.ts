/**
 * SHIELD: security-first pricing — Free's hard caps on servers, mailboxes and
 * AI agents (and computers counted without hosts, Edge or proxies), never on a
 * paid plan (billed instead), a standalone product covering only its own unit,
 * and a plain-sentence refusal.
 */
const mockPrisma = {
	collectorDevice: { count: jest.fn(async () => 0) },
	databaseConfig: { findMany: jest.fn(async () => [{ id: "cfg-1" }]) },
	hostAgent: { findMany: jest.fn(async () => [] as { hostname: string }[]) },
	officeAddinSession: { findMany: jest.fn(async () => [] as { userId: string }[]) },
	agentIdentity: { count: jest.fn(async () => 0) },
	organisationUser: { count: jest.fn(async () => 0) },
	organisationInvitedUser: { count: jest.fn(async () => 0) },
	project: { count: jest.fn(async () => 0) },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
jest.mock("@/lib/base316/config", () => ({ usesBase316: () => true }));
jest.mock("@/lib/demo/config", () => ({ isDemoOrganisationId: () => false, DEMO_COLLEAGUE_ID_PREFIX: "demo-" }));
const mockRecord: { value: unknown } = { value: null };
jest.mock("@/lib/base316/plan-record", () => ({
	...jest.requireActual("@/lib/base316/plan-record"),
	resolvePlanRecord: jest.fn(async () => mockRecord.value),
	syncPlanFromBase316: jest.fn(async () => null),
}));

import { checkCloudPlanLimit, resetPlanRecheck, usage } from "@/lib/base316/limits";
import { planLimitMessage } from "@/lib/billing/limits";

const record = (key: string | null, plan = "personal", seats: number | null = null) => ({
	organisationId: "org-1",
	plan,
	status: "active",
	seats,
	base316PlanKey: key,
	addOns: null,
	effectiveLimits: null,
	limitOverrides: null,
	currentPeriodEnd: null,
	trialEndsAt: null,
	cancelAtPeriodEnd: false,
	createdAt: new Date("2026-11-01T00:00:00Z"),
});

beforeEach(() => {
	resetPlanRecheck();
	jest.clearAllMocks();
});

it("caps the security Free at 2 AI agents, 1 server and no mailboxes", async () => {
	mockRecord.value = record("security_free");
	mockPrisma.agentIdentity.count.mockResolvedValueOnce(2);
	expect(await checkCloudPlanLimit("org-1", "aiAgents", 1)).toEqual({ resource: "aiAgents", allowed: 2, used: 2 });
	mockPrisma.hostAgent.findMany.mockResolvedValueOnce([{ hostname: "web-1" }, { hostname: "WEB-1 " }]);
	expect(await checkCloudPlanLimit("org-1", "hosts", 1)).toEqual({ resource: "hosts", allowed: 1, used: 1 });
	expect(await checkCloudPlanLimit("org-1", "mailboxes", 1)).toEqual({ resource: "mailboxes", allowed: 0, used: 0 });
	// A person who already has a mailbox adds none.
	mockPrisma.officeAddinSession.findMany.mockResolvedValueOnce([]);
	expect(await checkCloudPlanLimit("org-1", "mailboxes", 0)).toBeNull();
});

it("never refuses a covered type on a paid security plan: the overage is billed", async () => {
	mockRecord.value = record("security_team_monthly", "team");
	mockPrisma.agentIdentity.count.mockResolvedValue(500);
	expect(await checkCloudPlanLimit("org-1", "aiAgents", 1)).toBeNull();
	expect(await checkCloudPlanLimit("org-1", "hosts", 1)).toBeNull();
	expect(await checkCloudPlanLimit("org-1", "devices", 1)).toBeNull();
	expect(mockPrisma.agentIdentity.count).not.toHaveBeenCalled();
});

it("leaves the legacy Free's servers, mailboxes and agents unlimited (grandfathered)", async () => {
	mockRecord.value = record(null);
	mockPrisma.agentIdentity.count.mockResolvedValue(50);
	expect(await checkCloudPlanLimit("org-1", "aiAgents", 1)).toBeNull();
	expect(await checkCloudPlanLimit("org-1", "mailboxes", 1)).toBeNull();
});

it("caps a standalone product outside its own unit", async () => {
	mockRecord.value = record("email_security_monthly", "team", 40);
	mockPrisma.agentIdentity.count.mockResolvedValue(0);
	expect(await checkCloudPlanLimit("org-1", "aiAgents", 1)).toEqual({ resource: "aiAgents", allowed: 0, used: 0 });
	mockPrisma.officeAddinSession.findMany.mockResolvedValueOnce(Array.from({ length: 39 }, (_, i) => ({ userId: `u${i}` })));
	expect(await checkCloudPlanLimit("org-1", "mailboxes", 1)).toBeNull();
});

it("counts computers without servers, Edge or proxies", async () => {
	await usage("org-1", "devices");
	expect(mockPrisma.collectorDevice.count).toHaveBeenCalledWith({ where: expect.objectContaining({ kind: { in: ["machine", "browser", "ide"] } }) });
});

it("says what was reached and what to do, in a plain sentence", async () => {
	expect(await planLimitMessage({ resource: "aiAgents", allowed: 2, used: 2 })).toBe(
		"The Free plan includes 2 AI agents, and they are all in use. Move to Team under Settings → Billing to add more. Everything already protected stays protected."
	);
	expect(await planLimitMessage({ resource: "mailboxes", allowed: 0, used: 0 })).toContain("doesn't include mailboxes");
});
