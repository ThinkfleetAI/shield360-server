import { clickhouseRequestTimeoutMs } from "@/lib/platform/clickhouse/clickhouse-client";

describe("clickhouseRequestTimeoutMs", () => {
	it("outlasts the longest server-side limit a read is given, and is configurable", () => {
		// The library's 30-second default cut reads off before their own
		// max_execution_time (widgets 60 s, Cost of code 120 s).
		expect(clickhouseRequestTimeoutMs({})).toBeGreaterThan(120_000);
		expect(clickhouseRequestTimeoutMs({ CLICKHOUSE_REQUEST_TIMEOUT_MS: "45000" })).toBe(45_000);
		expect(clickhouseRequestTimeoutMs({ CLICKHOUSE_REQUEST_TIMEOUT_MS: "nope" })).toBe(150_000);
	});
});

// SHIELD: a read the client stops waiting for is stopped on the server too.
jest.mock("@clickhouse/client", () => ({ createClient: jest.fn(() => ({ close: jest.fn(), ping: jest.fn() })) }));
jest.mock("@/lib/tenancy/db-config-password", () => ({ openDatabaseConfigPassword: () => "pw" }));

describe("the ClickHouse client", () => {
	it("asks the server to cancel a read once the client has gone", async () => {
		const { createClient } = jest.requireMock("@clickhouse/client") as { createClient: jest.Mock };
		const { default: createClickhousePool } = await import("@/lib/platform/clickhouse/clickhouse-client");
		const pool = createClickhousePool({ id: "cfg_cancel", host: "http://localhost", port: "8123", database: "db", username: "u", password: "x", query: "", updatedAt: new Date(0) } as never);
		const client = await pool.acquire();
		await pool.release(client);
		expect(createClient).toHaveBeenCalledWith(expect.objectContaining({ clickhouse_settings: { cancel_http_readonly_queries_on_client_close: 1 } }));
	});
});
