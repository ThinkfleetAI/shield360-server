/**
 * SHIELD: plans — an organization held to its plan's retention gets the
 * plan's days when it chose nothing, keeps a shorter choice, and never keeps
 * longer; one that is not held is unchanged.
 */
const mockPlanDays = { value: null as number | null };
const mockRows = { organisationDays: null as number | null, overrideDays: null as number | null };
jest.mock("@/lib/billing/plan-retention", () => ({ planRetentionDays: jest.fn(async () => mockPlanDays.value) }));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: { findUnique: jest.fn(async () => ({ project: { organisationId: "org_a" } })) },
		dataRetentionPolicy: { findUnique: jest.fn(async () => ({ logRetentionDays: mockRows.organisationDays })) },
		dataRetentionOverride: { findUnique: jest.fn(async () => ({ logRetentionDays: mockRows.overrideDays })) },
	},
}));

import { configuredLogRetention, planRetentionHoursFor } from "@/lib/platform/retention/store";

beforeEach(() => {
	mockPlanDays.value = null;
	mockRows.organisationDays = null;
	mockRows.overrideDays = null;
});

it("leaves an organization not held to a plan as it was", async () => {
	expect(await configuredLogRetention("cfg_a")).toEqual({ explicit: false, hours: 730 });
	expect(await planRetentionHoursFor("cfg_a")).toBeNull();
});

it("gives a held organization that chose nothing its plan's days", async () => {
	mockPlanDays.value = 7;
	expect(await configuredLogRetention("cfg_a")).toEqual({ explicit: true, hours: 168 });
	expect(await planRetentionHoursFor("cfg_a")).toBe(168);
	mockPlanDays.value = 90;
	expect(await configuredLogRetention("cfg_a")).toEqual({ explicit: true, hours: 2160 });
});

it("keeps a shorter choice, and caps a longer one at the plan", async () => {
	mockPlanDays.value = 30;
	mockRows.organisationDays = 14;
	expect((await configuredLogRetention("cfg_a")).hours).toBe(336);
	mockRows.organisationDays = 183;
	expect((await configuredLogRetention("cfg_a")).hours).toBe(720);
});
