/**
 * @jest-environment node
 */
const mockHelper = jest.fn(async (args: unknown) => args);
jest.mock("@/clickhouse/migrations/migration-helper", () => ({ __esModule: true, default: (args: unknown) => mockHelper(args) }));
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn() }));

import AddSecurityAppIdentityMigration from "@/clickhouse/migrations/add-security-app-identity-migration";

// SHIELD: security per app — the app columns are added, nothing backfilled.
it("adds the app columns without backfilling, and makes the findings table if missing", async () => {
	await AddSecurityAppIdentityMigration("cfg-1");
	const { queries, databaseConfigId, clickhouseMigrationId } = mockHelper.mock.calls[0][0] as { queries: string[]; databaseConfigId: string; clickhouseMigrationId: string };
	expect(clickhouseMigrationId).toBe("add-security-app-identity");
	expect(databaseConfigId).toBe("cfg-1");
	expect(queries.join("\n")).toContain("shield360_guard_events ADD COLUMN IF NOT EXISTS app LowCardinality(String) DEFAULT ''");
	expect(queries.join("\n")).toContain("ADD COLUMN IF NOT EXISTS service_name LowCardinality(String) DEFAULT ''");
	expect(queries[2]).toContain("CREATE TABLE IF NOT EXISTS shield360_inspection_findings");
	expect(queries.join("\n")).not.toMatch(/UPDATE|INSERT/);
});
