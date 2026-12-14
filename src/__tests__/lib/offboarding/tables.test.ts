/**
 * @jest-environment node
 */
jest.mock("server-only", () => ({}));
const chRows = jest.fn();
jest.mock("@/lib/offboarding/clickhouse", () => ({ chRows: (...a: unknown[]) => chRows(...a) }));

import { exportColumns, ident, isSecretColumn, listShield360Tables } from "@/lib/offboarding/tables";

describe("secret columns", () => {
	it("drops secret values but keeps names and metadata", () => {
		const vault = { name: "shield360_vault", columns: ["id", "key", "value", "created_by", "tags"], hasTenantColumn: false };
		expect(exportColumns(vault)).toEqual(["id", "key", "created_by", "tags"]);
		for (const column of ["password", "api_key", "refresh_token", "private_key_encrypted", "client_secret", "credentials"]) {
			expect([column, isSecretColumn("anything", column)]).toEqual([column, true]);
		}
	});

	it("keeps ordinary data that merely looks like a secret's name", () => {
		expect(isSecretColumn("otel_metrics_sum", "Value")).toBe(false);
		expect(isSecretColumn("otel_traces", "total_tokens")).toBe(false);
		expect(isSecretColumn("shield360_providers", "vault_id")).toBe(false);
		expect(isSecretColumn("shield360_vendor_keys", "key_id")).toBe(false);
	});
});

describe("listShield360Tables", () => {
	it("lists only Shield360's base tables, never views or a customer's own tables", async () => {
		chRows
			.mockResolvedValueOnce([
				{ name: "otel_traces", engine: "MergeTree" },
				{ name: "otel_traces_trace_id_ts_mv", engine: "MaterializedView" },
				{ name: "customer_table", engine: "MergeTree" },
				{ name: "shield360_collector_usage", engine: "ReplacingMergeTree" },
			])
			.mockResolvedValueOnce([
				{ table: "otel_traces", name: "TraceId" },
				{ table: "shield360_collector_usage", name: "database_config_id" },
				{ table: "shield360_collector_usage", name: "user_name" },
			]);
		const tables = await listShield360Tables({ host: "h", port: "1", database: "d", username: "u" });
		expect(tables).toEqual([
			{ name: "otel_traces", columns: ["TraceId"], hasTenantColumn: false },
			{ name: "shield360_collector_usage", columns: ["database_config_id", "user_name"], hasTenantColumn: true },
		]);
	});

	it("refuses to quote anything but a plain identifier", () => {
		expect(ident("otel_traces")).toBe("`otel_traces`");
		expect(() => ident("a`b")).toThrow();
		expect(() => ident("a b")).toThrow();
	});
});
