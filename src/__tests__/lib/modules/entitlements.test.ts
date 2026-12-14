/**
 * @jest-environment node
 */

// SHIELD: product modules — entitlementsFor(): where modules come from in the
// hosted SaaS (subscription, add-ons, grandfathered and manual grants, the
// demo) and self-hosted (licences), the unknown case, and that a deployment
// that sells nothing locks nothing.

const mockState = {
	usesBase316: true,
	licenseRequired: false,
	grants: [] as { module: string; source: string; seats: number | null; startsAt: Date | null; endsAt: Date | null }[],
	plan: null as null | Record<string, unknown>,
	grantsFail: false,
	licenseStatus: null as unknown,
};

jest.mock("@/lib/base316/config", () => ({ usesBase316: () => mockState.usesBase316 }));
jest.mock("@/lib/licensing/required", () => ({ licenseRequired: () => mockState.licenseRequired }));
jest.mock("@/lib/licensing/status", () => ({ getLicenseStatus: async () => mockState.licenseStatus }));
jest.mock("@/lib/demo/config", () => ({ isDemoOrganisationId: (id: string) => id === "demo-org" }));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		organisationModuleGrant: {
			findMany: jest.fn(async () => {
				if (mockState.grantsFail) throw new Error("postgres down");
				return mockState.grants;
			}),
		},
	},
}));
jest.mock("@/lib/base316/plan-record", () => {
	const actual = jest.requireActual("@/lib/base316/plan-record");
	return { ...actual, resolvePlanRecord: jest.fn(async () => mockState.plan) };
});

import { activeGrants, entitlementsFor, holdsModule, resetEntitlementsCache } from "@/lib/modules/entitlements";
import { allModulesByDefault } from "@/lib/licensing/modules";

const ALL = ["developer", "observability", "finance", "compliance", "security"];
const D_AND_O = ["developer", "observability"];
const plan = (overrides: Record<string, unknown> = {}) => ({
	organisationId: "org-1",
	plan: "personal",
	status: "active",
	seats: null,
	currentPeriodEnd: null,
	trialEndsAt: null,
	cancelAtPeriodEnd: false,
	base316PlanKey: null,
	limitOverrides: null,
	addOns: null,
	...overrides,
});
// The rows written at launch, before Developer was split: no Observability row.
const STORED = ["developer", "finance", "compliance", "security"];
const grandfathered = STORED.map((module) => ({ module, source: "grandfathered", seats: null, startsAt: null, endsAt: null }));

beforeEach(() => {
	Object.assign(mockState, { usesBase316: true, licenseRequired: false, grants: [], plan: null, grantsFail: false, licenseStatus: null });
	resetEntitlementsCache();
});

describe("where modules are not sold", () => {
	it("holds every module and reads nothing", async () => {
		mockState.usesBase316 = false;
		const result = await entitlementsFor("org-1");
		expect(result).toMatchObject({ enforced: false, known: true, modules: ALL, channel: null });
		expect(await holdsModule("org-1", "finance")).toBe(true);
	});
});

describe("hosted SaaS", () => {
	it("grandfathers every organization that existed at launch into every module", async () => {
		mockState.grants = grandfathered;
		mockState.plan = plan({ plan: "team", base316PlanKey: "team_security" });
		const result = await entitlementsFor("org-1");
		expect(result.modules).toEqual(ALL);
		// Four stored rows, and the Observability Developer brings.
		expect(result.grants.filter((g) => g.source === "grandfathered")).toHaveLength(5);
	});

	it("gives a new Personal organization Developer and Observability", async () => {
		mockState.plan = plan();
		expect((await entitlementsFor("org-1")).modules).toEqual(["developer", "observability"]);
		expect(await holdsModule("org-1", "finance")).toBe(false);
		expect(await holdsModule("org-1", "developer")).toBe(true);
	});

	it("keeps every module for a Team plan bought on a key sold before modules", async () => {
		mockState.plan = plan({ plan: "team", base316PlanKey: "team_monthly" });
		expect((await entitlementsFor("org-1")).modules).toEqual(ALL);
	});

	it("reads a module-specific plan key and live add-ons, with add-on seats", async () => {
		mockState.plan = plan({
			plan: "team",
			base316PlanKey: "team_security",
			addOns: [{ key: "addon_finance", quantity: 25 }],
		});
		const result = await entitlementsFor("org-1");
		expect(result.modules).toEqual(["finance", "security"]);
		expect(result.grants.find((g) => g.module === "finance")).toMatchObject({ source: "subscription", seats: 25 });
	});

	it("falls back to Developer when the subscription is canceled, keeping add-ons", async () => {
		mockState.plan = plan({ plan: "team", base316PlanKey: "team_complete", status: "canceled", addOns: [{ key: "addon_governance" }] });
		expect((await entitlementsFor("org-1")).modules).toEqual(["developer", "observability", "compliance", "security"]);
	});

	it("counts manual grants only between their dates", async () => {
		const day = 86_400_000;
		mockState.plan = plan();
		mockState.grants = [
			{ module: "finance", source: "manual", seats: 10, startsAt: new Date(Date.now() - day), endsAt: new Date(Date.now() + day) },
			{ module: "compliance", source: "manual", seats: null, startsAt: new Date(Date.now() + day), endsAt: null },
			{ module: "security", source: "grandfathered", seats: null, startsAt: null, endsAt: new Date(Date.now() - day) },
		];
		expect((await entitlementsFor("org-1")).modules).toEqual(["developer", "observability", "finance"]);
	});

	it("ignores grant rows it does not recognize", () => {
		expect(activeGrants([{ module: "payroll", source: "manual", seats: null, startsAt: null, endsAt: null }, { module: "finance", source: "gift", seats: null, startsAt: null, endsAt: null }], new Date())).toEqual([]);
	});

	it("gives the demo organization every module", async () => {
		const result = await entitlementsFor("demo-org");
		expect(result.modules).toEqual(ALL);
		expect(result.grants[0].source).toBe("demo");
	});

	it("is unknown when nothing can be read, and each route's whenUnknown decides", async () => {
		mockState.grantsFail = true;
		const result = await entitlementsFor("org-1");
		expect(result).toMatchObject({ enforced: true, known: false, modules: [] });
		expect(await holdsModule("org-1", "finance", "allow")).toBe(true);
		expect(await holdsModule("org-1", "security", "deny")).toBe(false);
	});

	it("does not keep an unknown answer: the next request asks again", async () => {
		mockState.grantsFail = true;
		await entitlementsFor("org-1");
		await new Promise((r) => setImmediate(r));
		mockState.grantsFail = false;
		mockState.grants = grandfathered;
		expect((await entitlementsFor("org-1")).known).toBe(true);
	});
});

describe("grandfathered grants and renewal (decision 2)", () => {
	const DAY = 86_400_000;
	const env = process.env.SHIELD360_GRANDFATHER_RULE_FROM;
	afterEach(() => {
		if (env === undefined) delete process.env.SHIELD360_GRANDFATHER_RULE_FROM;
		else process.env.SHIELD360_GRANDFATHER_RULE_FROM = env;
	});
	const ruleFrom = (daysAgo: number) => (process.env.SHIELD360_GRANDFATHER_RULE_FROM = new Date(Date.now() - daysAgo * DAY).toISOString());

	it("never ends them for a paying organization", async () => {
		ruleFrom(400);
		mockState.grants = grandfathered;
		mockState.plan = plan({ plan: "team", base316PlanKey: "team_finance", currentPeriodEnd: new Date(Date.now() + 5 * DAY), createdAt: new Date(Date.now() - 500 * DAY) });
		const result = await entitlementsFor("org-1");
		expect(result.modules).toEqual(ALL);
		expect(result.grants.filter((g) => g.source === "grandfathered").every((g) => g.endsAt === null)).toBe(true);
	});

	it("keeps them for a free organization until its next renewal after the rule took effect, and says when", async () => {
		// The rule started a minute ago; the organisation renews monthly from its sign-up.
		ruleFrom(1 / 1440);
		const createdAt = new Date(Date.now() - 100 * DAY);
		mockState.grants = grandfathered;
		mockState.plan = plan({ createdAt });
		const result = await entitlementsFor("org-1");
		expect(result.modules).toEqual(ALL);
		const ends = result.grants.filter((g) => g.source === "grandfathered").map((g) => Date.parse(g.endsAt as string));
		expect(new Set(ends).size).toBe(1);
		expect(ends[0]).toBeGreaterThan(Date.now());
		expect(ends[0]).toBeLessThanOrEqual(Date.now() + 31 * DAY);
	});

	it("moves a free organization to Personal's entitlements once that renewal has passed", async () => {
		ruleFrom(70);
		mockState.grants = grandfathered;
		mockState.plan = plan({ createdAt: new Date(Date.now() - 400 * DAY) });
		const result = await entitlementsFor("org-1");
		expect(result.modules).toEqual(["developer", "observability"]);
		expect(result.discover).toEqual(["security"]);
		expect(result.grants.some((g) => g.source === "grandfathered")).toBe(false);
	});

	it("uses the billing period's end as the renewal date where there is one", async () => {
		ruleFrom(3);
		const periodEnd = new Date(Date.now() + 10 * DAY);
		mockState.grants = grandfathered;
		mockState.plan = plan({ currentPeriodEnd: periodEnd, createdAt: new Date(Date.now() - 400 * DAY) });
		const result = await entitlementsFor("org-1");
		expect(result.grants.find((g) => g.source === "grandfathered")?.endsAt).toBe(periodEnd.toISOString());
	});

	it("applies to a paid plan that was canceled (it falls back to Personal)", async () => {
		ruleFrom(70);
		mockState.grants = grandfathered;
		mockState.plan = plan({ plan: "team", status: "canceled", base316PlanKey: "team_finance", createdAt: new Date(Date.now() - 400 * DAY) });
		expect((await entitlementsFor("org-1")).modules).toEqual(["developer", "observability"]);
	});

	it("keeps an earlier end a platform administrator set", async () => {
		ruleFrom(1 / 1440);
		const adminEnd = new Date(Date.now() + DAY);
		mockState.grants = grandfathered.map((g) => ({ ...g, endsAt: adminEnd }));
		// Renewal in 20 days; the administrator's end is sooner.
		mockState.plan = plan({ currentPeriodEnd: new Date(Date.now() + 20 * DAY), createdAt: new Date(Date.now() - 100 * DAY) });
		const result = await entitlementsFor("org-1");
		expect(result.grants.find((g) => g.source === "grandfathered")?.endsAt).toBe(adminEnd.toISOString());
	});

	it("changes nothing on the day the rule starts", async () => {
		ruleFrom(1 / 1440);
		mockState.grants = grandfathered;
		mockState.plan = plan({ createdAt: new Date(Date.now() - 100 * DAY) });
		expect((await entitlementsFor("org-1")).modules).toEqual(ALL);
	});
});

describe("Security's discovery tier (decision 1)", () => {
	it("is open to a Personal organization, which holds Developer", async () => {
		mockState.plan = plan();
		const result = await entitlementsFor("org-1");
		expect(result).toMatchObject({ modules: ["developer", "observability"], discover: ["security"] });
		expect(await holdsModule("org-1", "security")).toBe(false);
		expect(await holdsModule("org-1", "security", "allow", { discover: true })).toBe(true);
		expect(await holdsModule("org-1", "finance", "allow", { discover: true })).toBe(false);
	});

	it("is empty where Security is held, self-hosted, and where modules are not sold", async () => {
		mockState.plan = plan({ plan: "team", base316PlanKey: "team_governance" });
		expect((await entitlementsFor("org-1")).discover).toEqual([]);
		resetEntitlementsCache();
		mockState.usesBase316 = false;
		expect((await entitlementsFor("org-1")).discover).toEqual([]);
		mockState.licenseRequired = true;
		mockState.licenseStatus = { modules: { granted: ["compliance"], entries: [{ id: "compliance", licenseIds: ["l"], seats: null, expiresAt: null }], allByDefault: false } };
		resetEntitlementsCache();
		expect((await entitlementsFor("org-1")).discover).toEqual([]);
	});
});

describe("self-hosted", () => {
	beforeEach(() => {
		mockState.usesBase316 = false;
		mockState.licenseRequired = true;
	});

	it("grants what the licenses grant", async () => {
		mockState.licenseStatus = {
			modules: { granted: ["compliance", "security"], entries: [{ id: "compliance", licenseIds: ["lic_1"], seats: null, expiresAt: "2027-01-01T00:00:00.000Z" }, { id: "security", licenseIds: ["lic_1"], seats: 40, expiresAt: null }], allByDefault: false },
		};
		const result = await entitlementsFor("org-1");
		expect(result).toMatchObject({ channel: "self-hosted", modules: ["compliance", "security"] });
		expect(result.grants.find((g) => g.module === "security")).toMatchObject({ source: "licence", seats: 40 });
	});

	it("grants every module under an existing license that names none", async () => {
		mockState.licenseStatus = { modules: allModulesByDefault(["lic_old"]) };
		expect((await entitlementsFor("org-1")).modules).toEqual(ALL);
	});
});

// SHIELD: product modules — Developer was split (2026-10): its app side is
// Observability. Every grant, plan, subscription and licence that held
// Developer still opens those pages; Observability alone opens none of
// Developer's (catalog.ts MODULE_IMPLIES).
describe("Developer brings Observability", () => {
	it("from a manual or grandfathered Developer grant row, with the row's dates and no seats", async () => {
		const ends = new Date(Date.now() + 86_400_000);
		mockState.plan = plan({ plan: "team", base316PlanKey: "team_finance" });
		mockState.grants = [{ module: "developer", source: "manual", seats: 7, startsAt: null, endsAt: ends }];
		const result = await entitlementsFor("org-1");
		expect(result.modules).toEqual([D_AND_O[0], D_AND_O[1], "finance"]);
		expect(result.grants.find((g) => g.module === "observability")).toEqual({ module: "observability", source: "manual", seats: null, startsAt: null, endsAt: ends.toISOString() });
		expect(await holdsModule("org-1", "observability")).toBe(true);
	});

	it("from a Developer SKU or add-on bought before the split", async () => {
		mockState.plan = plan({ plan: "team", base316PlanKey: "team_developer_monthly", addOns: [] });
		expect((await entitlementsFor("org-1")).modules).toEqual(D_AND_O);
		resetEntitlementsCache();
		mockState.plan = plan({ plan: "team", base316PlanKey: "team_finance", addOns: [{ key: "addon_developer_annual", quantity: 3 }] });
		const result = await entitlementsFor("org-1");
		expect(result.modules).toEqual([...D_AND_O, "finance"]);
		// Seats stay with Developer: the implied module counts nothing twice.
		expect(result.grants.filter((g) => g.module === "observability").every((g) => g.seats === null)).toBe(true);
	});

	it("never the other way: Observability alone does not hold Developer", async () => {
		mockState.plan = plan({ plan: "team", base316PlanKey: "team_finance" });
		mockState.grants = [{ module: "observability", source: "manual", seats: null, startsAt: null, endsAt: null }];
		const result = await entitlementsFor("org-1");
		expect(result.modules).toEqual(["observability", "finance"]);
		expect(await holdsModule("org-1", "developer")).toBe(false);
	});

	it("from a self-hosted licence that names Developer", async () => {
		mockState.usesBase316 = false;
		mockState.licenseRequired = true;
		const { licensedModules } = jest.requireActual("@/lib/licensing/modules");
		mockState.licenseStatus = {
			modules: licensedModules({ licenseId: "lic_dev", seats: 10, expiresAt: "2099-01-01T00:00:00.000Z", modules: [{ id: "developer", seats: 12 }] }, [], Date.now()),
		};
		const result = await entitlementsFor("org-1");
		expect(result.modules).toEqual(D_AND_O);
		expect(result.grants.find((g) => g.module === "observability")).toMatchObject({ source: "licence", seats: null, endsAt: "2099-01-01T00:00:00.000Z" });
		expect(result.grants.find((g) => g.module === "developer")).toMatchObject({ seats: 12 });
	});
});
