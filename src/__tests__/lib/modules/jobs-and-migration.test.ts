/**
 * @jest-environment node
 */
import { readFileSync } from "fs";
import { join } from "path";

// SHIELD: product modules — scheduled jobs skip organisations without their
// module (failing open when modules cannot be read), and the migration
// grandfathers every existing organisation into every module so nothing
// changes on deploy.

const mockState = { enforced: true, held: new Map<string, string[] | "unknown">() };
jest.mock("@/lib/modules/entitlements", () => ({
	modulesEnforced: () => mockState.enforced,
	holdsModule: jest.fn(async (organisationId: string, module: string, whenUnknown: string) => {
		const held = mockState.held.get(organisationId);
		if (held === "unknown") return whenUnknown === "allow";
		return (held || []).includes(module);
	}),
}));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: {
			findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({ project: { organisationId: where.id === "cfg-a" ? "org-a" : "org-b" } })),
		},
	},
}));

import { holdsModule } from "@/lib/modules/entitlements";
import { moduleJobGate } from "@/lib/modules/jobs";

beforeEach(() => {
	mockState.enforced = true;
	mockState.held = new Map([
		["org-a", ["security"]],
		["org-b", ["developer"]],
	]);
	jest.clearAllMocks();
});

describe("moduleJobGate", () => {
	it("skips organizations without the module, by organization or by database config", async () => {
		const gate = moduleJobGate("security");
		expect(await gate.allows("org-a")).toBe(true);
		expect(await gate.allows("org-b")).toBe(false);
		expect(await gate.allowsConfig("cfg-a")).toBe(true);
		expect(await gate.allowsConfig("cfg-b")).toBe(false);
		expect(gate.skipped()).toBe(1);
	});

	it("asks once per organization per run", async () => {
		const gate = moduleJobGate("security");
		await Promise.all([gate.allows("org-a"), gate.allows("org-a"), gate.allowsConfig("cfg-a")]);
		expect(holdsModule).toHaveBeenCalledTimes(1);
	});

	it("runs for an organization whose modules cannot be read", async () => {
		mockState.held.set("org-c", "unknown");
		expect(await moduleJobGate("finance").allows("org-c")).toBe(true);
	});

	it("runs everything, reading nothing, where modules are not sold", async () => {
		mockState.enforced = false;
		expect(await moduleJobGate("finance").allows("org-b")).toBe(true);
		expect(holdsModule).not.toHaveBeenCalled();
	});
});

describe("the product modules migration", () => {
	const sql = readFileSync(join(__dirname, "../../../../prisma/migrations/20261021090000_product_modules/migration.sql"), "utf8");

	it("grandfathers every existing organization into all four modules, idempotently", () => {
		expect(sql).toMatch(/INSERT INTO "organisation_module_grants"/);
		expect(sql).toMatch(/FROM "organisations" o\s+CROSS JOIN \(VALUES \('developer'\), \('finance'\), \('compliance'\), \('security'\)\)/);
		expect(sql).toMatch(/'grandfathered'/);
		expect(sql).toMatch(/ON CONFLICT DO NOTHING/);
	});

	it("only adds: no existing table loses a column or a row", () => {
		expect(sql).not.toMatch(/\bDROP\s|\bDELETE\s+FROM\b|\bTRUNCATE\b|\bUPDATE\s+"/i);
	});
});
