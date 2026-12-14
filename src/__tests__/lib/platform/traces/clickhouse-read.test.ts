import {
	scopeLegacyOtelTracesSql,
	type LegacyTraceSqlScope,
} from "@/lib/platform/traces/sql-scope";

describe("scopeLegacyOtelTracesSql", () => {
	const hostedScope: LegacyTraceSqlScope = {
		table: "shield360.otel_traces",
		where: "ResourceAttributes['shield360.collector.id'] IN ('collector-1')",
	};

	it("qualifies and scopes a trace query with an existing WHERE", () => {
		const sql = scopeLegacyOtelTracesSql(
			"SELECT * FROM otel_traces WHERE Timestamp >= now() - INTERVAL 1 DAY",
			hostedScope
		);

		expect(sql).toBe(
			"SELECT * FROM shield360.otel_traces WHERE (ResourceAttributes['shield360.collector.id'] IN ('collector-1')) AND Timestamp >= now() - INTERVAL 1 DAY"
		);
	});

	it("adds the hosted collector scope when the legacy query has no WHERE", () => {
		const sql = scopeLegacyOtelTracesSql(
			"SELECT count() FROM otel_traces GROUP BY ServiceName",
			hostedScope
		);

		expect(sql).toBe(
			"SELECT count() FROM shield360.otel_traces WHERE (ResourceAttributes['shield360.collector.id'] IN ('collector-1')) GROUP BY ServiceName"
		);
	});

	it("leaves bundled/self-hosted reads unfiltered", () => {
		const sql = scopeLegacyOtelTracesSql("SELECT count() FROM otel_traces", {
			table: "default.otel_traces",
			where: "1 = 1",
		});

		expect(sql).toBe("SELECT count() FROM default.otel_traces ");
	});
});
