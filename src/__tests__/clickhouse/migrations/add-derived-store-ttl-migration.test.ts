jest.mock("@/clickhouse/migrations/migration-helper", () => ({
	__esModule: true,
	default: jest.fn(),
}));

import AddDerivedStoreTTLMigration, { DERIVED_STORE_TTL_QUERIES } from "@/clickhouse/migrations/add-derived-store-ttl-migration";
import migrationHelper from "@/clickhouse/migrations/migration-helper";
import {
	CHAT_RETENTION_DAYS,
	OPENGROUND_RETENTION_DAYS,
	TRACE_ANALYSIS_RETENTION_DAYS,
} from "@/lib/platform/retention/periods";

describe("AddDerivedStoreTTLMigration", () => {
	beforeEach(() => jest.clearAllMocks());

	it("gives every derived store a TTL, at the periods in one place", () => {
		expect(DERIVED_STORE_TTL_QUERIES).toEqual([
			`ALTER TABLE shield360_chat_message MODIFY TTL created_at + INTERVAL ${CHAT_RETENTION_DAYS} DAY`,
			`ALTER TABLE shield360_chat_conversation MODIFY TTL updated_at + INTERVAL ${CHAT_RETENTION_DAYS} DAY`,
			`ALTER TABLE shield360_trace_analysis MODIFY TTL created_at + INTERVAL ${TRACE_ANALYSIS_RETENTION_DAYS} DAY`,
			`ALTER TABLE shield360_openground MODIFY TTL created_at + INTERVAL ${OPENGROUND_RETENTION_DAYS} DAY`,
			`ALTER TABLE shield360_openground_providers MODIFY TTL created_at + INTERVAL ${OPENGROUND_RETENTION_DAYS} DAY`,
		]);
		expect([CHAT_RETENTION_DAYS, TRACE_ANALYSIS_RETENTION_DAYS, OPENGROUND_RETENTION_DAYS]).toEqual([90, 30, 90]);
	});

	it("is idempotent: only MODIFY TTL statements, run once per database under one id", async () => {
		// MODIFY TTL replaces a table's TTL, so re-running a statement changes nothing.
		for (const query of DERIVED_STORE_TTL_QUERIES) {
			expect(query).toMatch(/^ALTER TABLE \w+ MODIFY TTL \w+ \+ INTERVAL \d+ DAY$/);
			expect(query).not.toMatch(/DROP|DELETE|TRUNCATE/i);
		}
		(migrationHelper as jest.Mock).mockResolvedValueOnce({ migrationExist: false, queriesRun: true });
		(migrationHelper as jest.Mock).mockResolvedValueOnce({ migrationExist: true, queriesRun: false });
		expect(await AddDerivedStoreTTLMigration("db-1")).toEqual({ migrationExist: false, queriesRun: true });
		expect(await AddDerivedStoreTTLMigration("db-1")).toEqual({ migrationExist: true, queriesRun: false });
		const ids = (migrationHelper as jest.Mock).mock.calls.map(([args]) => args.clickhouseMigrationId);
		expect(new Set(ids).size).toBe(1);
		expect((migrationHelper as jest.Mock).mock.calls[0][0]).toMatchObject({ databaseConfigId: "db-1", queries: DERIVED_STORE_TTL_QUERIES });
	});

	it("does not touch legal-hold copies, which must outlive their source while a hold is active", () => {
		expect(DERIVED_STORE_TTL_QUERIES.join("\n")).not.toContain("legal_hold");
	});
});
