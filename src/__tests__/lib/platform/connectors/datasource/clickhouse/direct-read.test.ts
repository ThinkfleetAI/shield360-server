jest.mock("@/lib/platform/common", () => ({ connectorReadDataCollector: jest.fn() }));
jest.mock("@/lib/db-config", () => ({ getDBConfigByIdForBackground: jest.fn() }));

import { connectorReadDataCollector } from "@/lib/platform/common";
import { queryConnectorTraces } from "@/lib/platform/connectors/datasource/clickhouse/direct-read";

const collector = connectorReadDataCollector as jest.Mock;

beforeEach(() => jest.clearAllMocks());

describe("queryConnectorTraces", () => {
	// A tenant who has never sent telemetry has no otel_traces — the exporter
	// creates it on first write. Every trace read in the adapter comes through
	// here, and twenty-one call sites each remembering that on their own is
	// twenty-one chances to forget. One did, and a signed-up tenant was shown a
	// ClickHouse error on the Telemetry page.
	it("reads a missing traces table as no traces", async () => {
		collector.mockResolvedValue({
			err: new Error(
				"Unknown table expression identifier 'shield360_t_abc.otel_traces' in scope SELECT DISTINCT TraceId ..."
			),
			data: null,
		});

		await expect(queryConnectorTraces("SELECT 1")).resolves.toEqual(
			expect.objectContaining({ err: null, data: [] })
		);
	});

	it("still reports a real failure", async () => {
		collector.mockResolvedValue({ err: new Error("Connection refused"), data: null });

		const result = await queryConnectorTraces("SELECT 1");
		expect(result.err).toBeInstanceOf(Error);
		expect(String(result.err)).toMatch(/Connection refused/);
	});

	it("passes a successful read straight through", async () => {
		collector.mockResolvedValue({ err: null, data: [{ TraceId: "t1" }] });

		await expect(queryConnectorTraces("SELECT 1")).resolves.toEqual(
			expect.objectContaining({ data: [{ TraceId: "t1" }] })
		);
	});
});
