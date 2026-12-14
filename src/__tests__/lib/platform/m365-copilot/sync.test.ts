/**
 * @jest-environment node
 *
 * SHIELD: the Microsoft 365 Copilot connector on the spend sync framework:
 * its settings decide which parts run (interaction content only with
 * interaction history, both off by default), a part that failed fails the
 * run on the connector card while what synced is kept, and the form's
 * validation refuses a connector without its ids.
 */
const fetchM365Copilot = jest.fn();
jest.mock("@/lib/platform/m365-copilot/source", () => ({ fetchM365Copilot: (...args: unknown[]) => fetchM365Copilot(...args) }));
const writeM365Tenant = jest.fn(async () => undefined);
const saveWatermarks = jest.fn(async () => undefined);
jest.mock("@/lib/platform/m365-copilot/write", () => ({
	watermarksOf: jest.requireActual("@/lib/platform/m365-copilot/write").watermarksOf,
	identityContext: jest.fn(async () => ({})),
	writeM365Tenant: (...args: unknown[]) => writeM365Tenant(...(args as [])),
	saveWatermarks: (...args: unknown[]) => saveWatermarks(...(args as [])),
	deleteM365Data: jest.fn(),
}));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: { findMany: jest.fn(async () => [{ id: "cfg_a" }]) },
		project: { findUnique: jest.fn(async () => ({ organisationId: "org_a" })) },
		connectorInstance: {
			findUnique: jest.fn(),
			update: jest.fn(),
			findFirst: jest.fn(async () => null),
			create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...data, createdAt: new Date(), updatedAt: new Date() })),
		},
	},
}));
jest.mock("@/lib/organisation", () => ({
	getCurrentOrganisation: jest.fn(async () => ({ id: "org_a" })),
	getCurrentProjectForOrganisation: jest.fn(async () => ({ id: "proj_a" })),
}));
jest.mock("@/lib/project-environment", () => ({ createProjectEnvironment: jest.fn(async () => undefined) }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(async () => ({ data: [], err: null })) }));
jest.mock("@/lib/platform/agent-gateway/vault", () => ({ readVaultKey: jest.fn() }));
jest.mock("@/lib/platform/spend/mirror-seats", () => ({
	mirrorVendorSeats: jest.fn(async () => ({ subscriptions: 1, assigned: 2, released: 0, guessed: 0 })),
	describeMirror: () => "1 subscription kept in step",
}));
jest.mock("@/utils/crypto", () => ({ encryptValue: (v: string) => `enc:${v}`, decryptValue: (v: string) => v.replace(/^enc:/, "") }));

import { syncSpendConnector } from "@/lib/platform/spend/sync";
import { spendConnectors } from "@/lib/platform/connectors/spend/crud";
import prisma from "@/lib/prisma";

const mockDb = prisma as unknown as { connectorInstance: { create: jest.Mock } };

const row = (settings: Record<string, unknown>, metadata = "{}") => ({
	id: "spend:abc",
	type: "m365_copilot",
	name: "Copilot",
	projectId: "proj_a",
	environment: "production",
	settings: JSON.stringify({ tenantId: "contoso.example", clientId: "00000000-0000-4000-8000-0000000000aa", ...settings }),
	secretRef: `enc:${JSON.stringify({ clientSecret: "s" })}`,
	metadata,
	status: "active",
});

const m365 = (patch: Record<string, unknown> = {}) => ({
	licences: [{ skuId: "x", partNumber: "Microsoft_365_Copilot", name: "Microsoft 365 Copilot", purchased: 5, assigned: 2 }],
	users: [],
	seats: [
		{ product: "Microsoft 365 Copilot", user: "ada@contoso.example", displayName: "Ada", plan: "Microsoft_365_Copilot", monthlyCost: 30, currency: "USD", assignedAt: null, lastActiveAt: null },
		{ product: "Microsoft 365 Copilot", user: "grace@contoso.example", displayName: "Grace", plan: "Microsoft_365_Copilot", monthlyCost: 30, currency: "USD", assignedAt: null, lastActiveAt: null },
	],
	costs: [],
	activity: [{ upn: "ada@contoso.example", displayName: "Ada", app: "word", lastActivity: "2026-10-10", reportDate: "2026-10-12", concealed: false }],
	interactions: [],
	watermarks: { auditUntil: "2026-10-14T12:00:00.000Z" },
	activityRead: true,
	concealed: false,
	notes: [],
	failures: [],
	...patch,
});

beforeEach(() => {
	fetchM365Copilot.mockReset();
	writeM365Tenant.mockClear();
	saveWatermarks.mockClear();
});

describe("which parts run", () => {
	it("reads usage by default and nothing else", async () => {
		fetchM365Copilot.mockResolvedValue(m365());
		await syncSpendConnector(row({}));
		expect(fetchM365Copilot.mock.calls[0][1]).toEqual({ usageReports: true, auditEvents: false, interactionHistory: false, interactionContent: false });
		expect(fetchM365Copilot.mock.calls[0][0]).toEqual({ tenantId: "contoso.example", clientId: "00000000-0000-4000-8000-0000000000aa", clientSecret: "s" });
	});

	it("keeps content only when interaction history is on too, and passes the stored watermarks", async () => {
		fetchM365Copilot.mockResolvedValue(m365());
		await syncSpendConnector(row({ interactionContent: true }, JSON.stringify({ m365: { auditUntil: "2026-10-13T00:00:00.000Z" } })));
		expect(fetchM365Copilot.mock.calls[0][1].interactionContent).toBe(false);
		expect(fetchM365Copilot.mock.calls[0][3].watermarks).toEqual({ auditUntil: "2026-10-13T00:00:00.000Z", exportUntil: undefined });
		await syncSpendConnector(row({ auditEvents: true, interactionHistory: true, interactionContent: true }));
		expect(fetchM365Copilot.mock.calls[1][1]).toEqual({ usageReports: true, auditEvents: true, interactionHistory: true, interactionContent: true });
	});
});

describe("the outcome on the connector card", () => {
	it("says what it read, and moves the watermarks after the tenants are written", async () => {
		fetchM365Copilot.mockResolvedValue(m365({ notes: ["audit subscription started; the first records can take up to 12 hours"] }));
		const outcome = await syncSpendConnector(row({}));
		expect(outcome.ok).toBe(true);
		expect(outcome.message).toContain("2 seats");
		expect(outcome.message).toContain("5 Copilot licenses (3 unassigned)");
		expect(outcome.message).toContain("activity for 1 person");
		expect(outcome.message).toContain("12 hours");
		expect(writeM365Tenant).toHaveBeenCalledTimes(1);
		expect(writeM365Tenant.mock.calls[0]).toEqual(expect.arrayContaining(["cfg_a", "spend:abc"]));
		expect(saveWatermarks).toHaveBeenCalledWith("spend:abc", { auditUntil: "2026-10-14T12:00:00.000Z" });
	});

	it("fails the run, naming the part, when an optional part failed", async () => {
		fetchM365Copilot.mockResolvedValue(m365({ failures: ["audit records: Reading the audit log failed (HTTP 401): ActivityFeed.Read"] }));
		const outcome = await syncSpendConnector(row({ auditEvents: true }));
		expect(outcome.ok).toBe(false);
		expect(outcome.message).toMatch(/^Synced .*2 seats.*; not read: audit records: .*ActivityFeed\.Read/);
		expect(writeM365Tenant).toHaveBeenCalled();
	});
});

describe("the connector form", () => {
	const create = (settings: Record<string, unknown>) => spendConnectors.create({ name: "Copilot", type: "m365_copilot", settings, credentials: { clientSecret: "s" } });
	const ids = { tenantId: "contoso.example", clientId: "00000000-0000-4000-8000-0000000000aa" };

	it("is refused without the tenant and client ids", async () => {
		await expect(create({})).rejects.toThrow("Set the directory (tenant) id and the application (client) id.");
		await expect(create({ tenantId: "contoso.example", clientId: "not-a-guid" })).rejects.toThrow(/application \(client\) id/);
	});

	it("refuses keeping text without interaction history", async () => {
		await expect(create({ ...ids, interactionContent: true })).rejects.toThrow(/needs interaction history/);
	});

	it("saves in the current project, the secret encrypted, interaction parts off by default", async () => {
		const saved = await create(ids);
		const data = mockDb.connectorInstance.create.mock.calls[0][0].data;
		expect(data).toMatchObject({ category: "spend", type: "m365_copilot", projectId: "proj_a", organisationId: "org_a" });
		expect(data.secretRef).toBe(`enc:${JSON.stringify({ clientSecret: "s" })}`);
		const settings = JSON.parse(data.settings);
		expect(settings.auditEvents).toBeUndefined();
		expect(settings.interactionContent).toBeUndefined();
		expect(JSON.stringify(saved)).not.toContain('"s"');
	});
});
