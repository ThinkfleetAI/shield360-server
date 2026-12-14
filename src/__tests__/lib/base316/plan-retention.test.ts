/**
 * SHIELD: plans — the plan's telemetry retention holds only organizations
 * created at or after the cutoff (owner decision 2026-11-09: older
 * organizations keep their data and their own setting), and only on SaaS.
 */
const mockOrg = { createdAt: null as Date | null };
const mockLimits = { retentionDays: 7 as number | null };
let mockUsesBase316 = true;
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { organisation: { findUnique: jest.fn(async () => mockOrg) } } }));
jest.mock("@/lib/base316/config", () => ({ usesBase316: () => mockUsesBase316 }));
jest.mock("@/lib/base316/fair-use", () => ({ fairUseLimits: jest.fn(async () => mockLimits) }));

import { heldToPlanRetention, planRetentionCutoff, planRetentionDays, PLAN_RETENTION_FROM } from "@/lib/base316/plan-retention";

beforeEach(() => {
	mockUsesBase316 = true;
	mockLimits.retentionDays = 7;
	mockOrg.createdAt = new Date("2026-11-12T00:00:00Z");
});

it("starts on the cutoff, which an environment variable can move", () => {
	expect(planRetentionCutoff({}).toISOString()).toBe(PLAN_RETENTION_FROM);
	expect(planRetentionCutoff({ SHIELD360_PLAN_RETENTION_FROM: "2026-11-10T18:30:00Z" }).toISOString()).toBe("2026-11-10T18:30:00.000Z");
	expect(planRetentionCutoff({ SHIELD360_PLAN_RETENTION_FROM: "soon" }).toISOString()).toBe(PLAN_RETENTION_FROM);
	const cutoff = new Date(PLAN_RETENTION_FROM);
	expect(heldToPlanRetention(new Date(cutoff.getTime() - 1), cutoff)).toBe(false);
	expect(heldToPlanRetention(cutoff, cutoff)).toBe(true);
	expect(heldToPlanRetention(null, cutoff)).toBe(false);
});

it("gives a new organization its plan's days", async () => {
	expect(await planRetentionDays("org_new")).toBe(7);
});

it("leaves an organization created before the cutoff alone", async () => {
	mockOrg.createdAt = new Date("2026-10-01T00:00:00Z");
	expect(await planRetentionDays("org_old")).toBeNull();
});

it("limits nothing off SaaS or without a limit on the plan", async () => {
	mockUsesBase316 = false;
	expect(await planRetentionDays("org_new")).toBeNull();
	mockUsesBase316 = true;
	mockLimits.retentionDays = null;
	expect(await planRetentionDays("org_new")).toBeNull();
});
