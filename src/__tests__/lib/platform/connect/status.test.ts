/**
 * SHIELD: Connect an app — the live check reads the app's latest trace, log,
 * heartbeat and runtime protection report in the caller's own tenant, with the
 * app bound, and treats a missing table or failed read as "not yet".
 */
const mockOwn = jest.fn();
const mockShared = jest.fn();
jest.mock("@/lib/platform/common", () => ({
	connectorDataCollector: (...a: unknown[]) => mockOwn(...a),
	intelligenceDataCollector: (...a: unknown[]) => mockShared(...a),
}));

import { connectStatusQueries, readConnectStatus } from "@/lib/platform/connect/status";

const now = new Date("2026-10-31T12:00:00Z");

beforeEach(() => {
	mockOwn.mockReset();
	mockShared.mockReset();
});

it("binds the app, scopes the collector table to the tenant and reads the last day", () => {
	const q = connectStatusQueries("cfg_1", new Date("2026-10-30T12:00:00Z"));
	expect(q.traces).toContain("ServiceName = {app:String}");
	expect(q.logs).toContain("FROM otel_logs");
	expect(q.rasp).toContain("database_config_id = 'cfg_1'");
	expect(q.rasp).toContain("app = {app:String}");
	expect(q.traces).not.toMatch(/orders/);
});

it("answers when each signal last arrived, from the caller's tenant", async () => {
	mockOwn.mockImplementation(async ({ query }: { query: string }) =>
		query.includes("otel_traces") ? { data: [{ last: "2026-10-31 11:59:00.000" }] } : { data: [{ last: "1970-01-01 00:00:00" }] }
	);
	mockShared.mockImplementation(async ({ query }: { query: string }) =>
		query.includes("guard_heartbeats") ? { data: [{ app: "orders-api", last: "2026-10-31 11:58:00" }] } : { err: "Table shield360_rasp_components doesn't exist" }
	);
	const status = await readConnectStatus("cfg_1", "orders-api", now);
	expect(status).toEqual({ traces: "2026-10-31T11:59:00.000Z", logs: null, heartbeat: "2026-10-31T11:58:00.000Z", rasp: null });
	for (const call of [...mockOwn.mock.calls, ...mockShared.mock.calls]) expect(call[2]).toBe("cfg_1");
	expect(mockOwn.mock.calls[0][0].query_params).toEqual({ app: "orders-api" });
});

it("keeps waiting, never failing, when every read fails", async () => {
	mockOwn.mockRejectedValue(new Error("boom"));
	mockShared.mockRejectedValue(new Error("boom"));
	await expect(readConnectStatus("cfg_1", "orders-api", now)).resolves.toEqual({ traces: null, logs: null, heartbeat: null, rasp: null });
});

it("refuses a name that is not an app name", async () => {
	await expect(readConnectStatus("cfg_1", "' OR 1=1 --", now)).rejects.toThrow();
	expect(mockOwn).not.toHaveBeenCalled();
});
