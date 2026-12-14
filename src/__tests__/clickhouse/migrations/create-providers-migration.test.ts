/**
 * @jest-environment node
 */

// The providers migration copies from the legacy openground tables only when
// they exist. A fresh install has neither, and must not send ClickHouse a
// SELECT from a missing table (which it logs as an error on every first start).

jest.mock("@/lib/platform/common", () => ({
	dataCollector: jest.fn(),
}));
jest.mock("@/lib/db-config", () => ({
	getDBConfigByIdInternal: jest.fn(),
	getDBConfigByUser: jest.fn(),
}));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		clickhouseMigrations: {
			findFirst: jest.fn(),
			create: jest.fn(),
		},
	},
}));
jest.mock("@/utils/log", () => ({
	consoleLog: jest.fn(),
}));

import CreateProvidersMigration, {
	existingLegacyTables,
} from "@/clickhouse/migrations/create-providers-migration";
import { dataCollector } from "@/lib/platform/common";
import { getDBConfigByIdInternal } from "@/lib/db-config";
import prisma from "@/lib/prisma";
import {
	SHIELD360_OPENGROUND_CONFIG_TABLE_NAME,
	SHIELD360_OPENGROUND_CUSTOM_MODELS_TABLE_NAME,
} from "@/lib/platform/openground/table-details";

/** Answers the system.tables lookup with `legacy`, and everything else with success. */
function clickhouseWith(legacy: string[]) {
	(dataCollector as jest.Mock).mockImplementation(async ({ query }: { query?: string }) => {
		if (query?.includes("system.tables")) {
			return { data: legacy.map((name) => ({ name })), err: null };
		}
		return { data: [], err: null };
	});
}

const queries = () =>
	(dataCollector as jest.Mock).mock.calls.map(([arg]) => (arg as { query?: string }).query ?? "");

const readsFrom = (table: string) =>
	queries().some((q) => new RegExp(`FROM\\s+${table}\\b`).test(q));

beforeEach(() => {
	jest.clearAllMocks();
	(getDBConfigByIdInternal as jest.Mock).mockResolvedValue({ id: "db-1" });
	(prisma.clickhouseMigrations.findFirst as jest.Mock).mockResolvedValue(null);
});

describe("CreateProvidersMigration", () => {
	it("does not read the legacy tables on a fresh install", async () => {
		clickhouseWith([]);

		const result = await CreateProvidersMigration("db-1");

		expect(result).toEqual({ data: "Providers migration successful" });
		expect(readsFrom(SHIELD360_OPENGROUND_CONFIG_TABLE_NAME)).toBe(false);
		expect(readsFrom(SHIELD360_OPENGROUND_CUSTOM_MODELS_TABLE_NAME)).toBe(false);
	});

	it("copies from each legacy table that exists", async () => {
		clickhouseWith([SHIELD360_OPENGROUND_CUSTOM_MODELS_TABLE_NAME]);

		await CreateProvidersMigration("db-1");

		expect(readsFrom(SHIELD360_OPENGROUND_CUSTOM_MODELS_TABLE_NAME)).toBe(true);
		expect(readsFrom(SHIELD360_OPENGROUND_CONFIG_TABLE_NAME)).toBe(false);
	});
});

describe("existingLegacyTables", () => {
	it("reports none when the lookup fails, so the copy is skipped", async () => {
		(dataCollector as jest.Mock).mockResolvedValue({ data: null, err: "unreachable" });
		await expect(existingLegacyTables("db-1")).resolves.toEqual(new Set());
	});
});
