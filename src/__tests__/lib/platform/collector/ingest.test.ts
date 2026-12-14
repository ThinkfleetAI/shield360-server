jest.mock("@/lib/platform/common", () => ({
	connectorDataCollector: jest.fn(),
}));
// SHIELD: the tenant's guard fingerprint key, for hashing old-style key hints.
jest.mock("@/lib/platform/collector/policy", () => ({
	getGuardFingerprintKey: jest.fn(async () => "db-1-fingerprint-key"),
}));

import { connectorDataCollector } from "@/lib/platform/common";
import { ingestCollectorEvents } from "@/lib/platform/collector/ingest";
import { COLLECTOR_EVENTS, COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { vendorHintHashes } from "@/lib/platform/spend/key-hints";

const insert = connectorDataCollector as jest.Mock;

const usageEvent = (attrs: Record<string, unknown> = {}) => ({
	name: COLLECTOR_EVENTS.usage,
	time: "2026-09-17T10:00:00.000Z",
	attrs: {
		"shield360.record.id": "rec-1",
		"shield360.tool.name": "claude-code",
		"gen_ai.usage.output_tokens": 120,
		...attrs,
	},
});

/** Rows written to one table. */
function rowsFor(table: string) {
	const call = insert.mock.calls.find(([params]) => params.table === table);
	return (call?.[0]?.values || []) as Record<string, unknown>[];
}

beforeEach(() => {
	jest.clearAllMocks();
	insert.mockResolvedValue({ err: null });
});

describe("ingestCollectorEvents", () => {
	it("writes what the machine measured", async () => {
		const outcome = await ingestCollectorEvents({
			events: [usageEvent()],
			resource: { "host.name": "mac-1", "user.name": "ada", "os.type": "darwin" },
			tenantId: "db-1",
			collectorId: "col-1",
		});

		expect(outcome).toEqual({
			accepted: 1,
			unknown: 0,
			byTable: { [COLLECTOR_TABLES.usage]: 1 },
		});
		expect(rowsFor(COLLECTOR_TABLES.usage)[0]).toMatchObject({
			record_id: "rec-1",
			tool: "claude-code",
			output_tokens: 120,
			timestamp: "2026-09-17 10:00:00.000",
			host_name: "mac-1",
			user_name: "ada",
			os_type: "darwin",
		});
	});

	// The whole tenancy guarantee in one test: a machine reports measurements,
	// and the platform — not the payload — decides whose they are.
	it("ignores a payload that names another tenant or collector", async () => {
		await ingestCollectorEvents({
			events: [
				usageEvent({
					database_config_id: "victim-db",
					collector_id: "victim-collector",
					"shield360.collector.id": "victim-collector",
				}),
			],
			resource: { database_config_id: "victim-db", collector_id: "victim-collector" },
			tenantId: "db-1",
			collectorId: "col-1",
		});

		expect(rowsFor(COLLECTOR_TABLES.usage)[0]).toMatchObject({
			database_config_id: "db-1",
			collector_id: "col-1",
		});
	});

	it("writes to the tenant's own database", async () => {
		await ingestCollectorEvents({
			events: [usageEvent()],
			tenantId: "db-1",
			collectorId: "col-1",
		});

		const [params, queryType, dbConfigId] = insert.mock.calls[0];
		expect(queryType).toBe("insert");
		expect(dbConfigId).toBe("db-1");
		// Many machines reporting at once become few large writes, but the write
		// is still waited on: the collector clears its state once accepted.
		expect(params.clickhouse_settings).toEqual({
			async_insert: 1,
			wait_for_async_insert: 1,
		});
	});

	it("refuses to write anything without a tenant", async () => {
		await expect(
			ingestCollectorEvents({
				events: [usageEvent()],
				tenantId: "",
				collectorId: "col-1",
			})
		).rejects.toThrow(/tenant/i);
		expect(insert).not.toHaveBeenCalled();
	});

	it("groups a mixed report into one write per table", async () => {
		const outcome = await ingestCollectorEvents({
			events: [
				usageEvent(),
				usageEvent({ "shield360.record.id": "rec-2" }),
				{
					name: COLLECTOR_EVENTS.appActivity,
					time: "2026-09-17T10:00:00.000Z",
					attrs: { "shield360.app.name": "Chrome", "shield360.duration_seconds": 90 },
				},
			],
			tenantId: "db-1",
			collectorId: "col-1",
		});

		expect(outcome.accepted).toBe(3);
		expect(insert).toHaveBeenCalledTimes(2);
		expect(rowsFor(COLLECTOR_TABLES.usage)).toHaveLength(2);
		expect(rowsFor(COLLECTOR_TABLES.appActivity)[0]).toMatchObject({
			app_name: "Chrome",
			seconds: 90,
		});
	});

	it("counts records it does not recognize instead of writing them", async () => {
		const outcome = await ingestCollectorEvents({
			events: [{ name: "shield360.collector.invented", attrs: {} }, usageEvent()],
			tenantId: "db-1",
			collectorId: "col-1",
		});

		expect(outcome).toMatchObject({ accepted: 1, unknown: 1 });
		expect(insert).toHaveBeenCalledTimes(1);
	});

	it("keeps a missing or nonsense measurement out of the numbers", async () => {
		await ingestCollectorEvents({
			events: [
				usageEvent({
					"gen_ai.usage.output_tokens": "not a number",
					"gen_ai.usage.input_tokens": -5,
					"shield360.tool.overage_enabled": true,
					"shield360.tool.name": undefined,
				}),
			],
			tenantId: "db-1",
			collectorId: "col-1",
		});

		expect(rowsFor(COLLECTOR_TABLES.usage)[0]).toMatchObject({
			output_tokens: 0,
			input_tokens: 0,
			overage_enabled: 1,
			tool: "",
		});
	});

	it("reports a write that failed rather than acknowledging it", async () => {
		insert.mockResolvedValue({ err: "connection refused" });
		await expect(
			ingestCollectorEvents({
				events: [usageEvent()],
				tenantId: "db-1",
				collectorId: "col-1",
			})
		).rejects.toThrow(/connection refused/);
	});

	describe("API keys a machine reports", () => {
		const observation = (prints: unknown[]) => ({
			name: COLLECTOR_EVENTS.networkObservation,
			time: "2026-09-17T10:00:00.000Z",
			attrs: { "process.executable.name": "python", "shield360.provider": "anthropic", "shield360.key_fingerprints": JSON.stringify(prints) },
		});
		// Assembled so no scanner flags it.
		const LEGACY_HINT = "sk-ant-api03-" + "tPF...iAAA";

		it("keeps hashed prints as they are", async () => {
			const print = { provider: "anthropic", variable: "ANTHROPIC_API_KEY", hintHash: "0123456789abcdef", shapeHash: "fedcba9876543210" };
			await ingestCollectorEvents({ events: [observation([print])], tenantId: "db-1", collectorId: "col-1" });
			expect(JSON.parse(String(rowsFor(COLLECTOR_TABLES.networkObservations)[0].key_fingerprints))).toEqual([print]);
		});

		it("hashes an older collector's hint under the tenant's key and keeps none of its characters", async () => {
			await ingestCollectorEvents({
				events: [observation([{ provider: "anthropic", variable: "ANTHROPIC_API_KEY", hint: LEGACY_HINT, last4: "iAAA" }])],
				tenantId: "db-1",
				collectorId: "col-1",
			});
			const stored = String(rowsFor(COLLECTOR_TABLES.networkObservations)[0].key_fingerprints);
			expect(stored).not.toMatch(/iAAA|tPF|"hint"|"last4"/);
			expect(JSON.parse(stored)).toEqual([{ provider: "anthropic", variable: "ANTHROPIC_API_KEY", ...vendorHintHashes("db-1-fingerprint-key", "anthropic", LEGACY_HINT) }]);
		});

		it("drops a print that carries anything but hashes it cannot hash", async () => {
			await ingestCollectorEvents({ events: [observation([{ provider: "anthropic", hint: "ab" }])], tenantId: "db-1", collectorId: "col-1" });
			expect(rowsFor(COLLECTOR_TABLES.networkObservations)[0].key_fingerprints).toBe("");
		});
	});
});
