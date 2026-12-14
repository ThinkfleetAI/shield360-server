/**
 * @jest-environment node
 *
 * SHIELD: public demo — a prospect never sees a plan-limit banner. The demo
 * organisation's data is synthetic, so its usage meters read as unlimited
 * (no banner, no usage.threshold alert) and the module snapshot carries no
 * seat or usage warnings. A real organisation on the same plan is unchanged.
 */

const DEMO_ORG = "demo_org_northwind";
const REAL_ORG = "org_real_customer_1";
const ENV = { SHIELD360_EDITION: "cloud", SHIELD360_DEMO_ORGANISATION_ID: DEMO_ORG, SHIELD360_DEMO_USER_ID: "demo_user_northwind" };

const snapshotRow = { monitoredPeople: 40, productionApps: 10 };

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		usageSnapshot: { findUnique: jest.fn(async () => snapshotRow) },
		organisationUser: { findFirst: jest.fn() },
	},
}));
jest.mock("@/lib/licensing/required", () => ({ licenseRequired: () => false }));
jest.mock("@/lib/base316/plan-record", () => ({ planSnapshot: jest.fn(async () => ({ limits: { productionApps: 1 } })) }));
jest.mock("@/lib/modules/entitlements", () => ({
	moduleChannel: () => "hosted",
	entitlementsFor: jest.fn(async (organisationId: string) => ({
		organisationId,
		known: true,
		enforced: true,
		modules: ["security"],
		grants: [{ module: "security", source: "subscription", seats: 5, startsAt: null, endsAt: null }],
		discover: [],
		channel: "hosted",
	})),
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));

const saved = { ...process.env };
beforeEach(() => Object.assign(process.env, ENV));
afterEach(() => {
	process.env = { ...saved };
});

describe("usage meters", () => {
	it("are unlimited for the demo organisation: no allowances, no warnings", async () => {
		const { resolveAllowances, usageWarningsFor } = await import("@/lib/usage/store");
		const { NO_ALLOWANCES } = await import("@/lib/usage/shared");
		expect((await resolveAllowances(DEMO_ORG)).allowances).toEqual(NO_ALLOWANCES);
		expect(await usageWarningsFor(DEMO_ORG)).toEqual([]);
	});

	it("still warn a real organisation over its plan's production apps", async () => {
		const { resolveAllowances, usageWarningsFor } = await import("@/lib/usage/store");
		expect((await resolveAllowances(REAL_ORG)).allowances.apps).toBe(1);
		const warnings = await usageWarningsFor(REAL_ORG);
		expect(warnings.map((w) => w.meter)).toContain("apps");
	});

	it("treat an organisation named like the demo as real when the demo is off", async () => {
		delete process.env.SHIELD360_DEMO_USER_ID;
		const { resolveAllowances } = await import("@/lib/usage/store");
		expect((await resolveAllowances(DEMO_ORG)).allowances.apps).toBe(1);
	});
});

describe("module snapshot", () => {
	async function snapshotFor(organisationId: string) {
		const prisma = (await import("@/lib/prisma")).default as unknown as { organisationUser: { findFirst: jest.Mock } };
		const session = (await import("@/lib/session")) as unknown as { getCurrentUser: jest.Mock };
		session.getCurrentUser.mockResolvedValue({ id: "user_1" });
		prisma.organisationUser.findFirst.mockResolvedValue({ organisationId, role: "owner" });
		const { moduleAccessSnapshot } = await import("@/lib/modules/snapshot");
		return moduleAccessSnapshot();
	}

	it("carries no usage or seat warnings for the demo organisation", async () => {
		const snapshot = await snapshotFor(DEMO_ORG);
		expect(snapshot.enforced).toBe(true);
		expect(snapshot.usageWarnings).toEqual([]);
		expect(snapshot.seatWarnings).toEqual([]);
	});

	it("warns a real organisation's owner as before", async () => {
		const snapshot = await snapshotFor(REAL_ORG);
		expect(snapshot.usageWarnings?.some((w) => w.meter === "apps" && w.used === 10 && w.allowed === 1)).toBe(true);
	});
});
