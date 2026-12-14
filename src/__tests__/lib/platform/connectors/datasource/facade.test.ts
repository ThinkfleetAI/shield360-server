/**
 * resolveSignalReadContext takes the signal it was called for. The read facades pass the request's
 * MetricParams, which carry an AbortSignal named `signal` for cancellation; that must never become
 * the telemetry signal (it reached Prisma: "We could not serialize [object Function] value").
 */
const resolveTelemetrySourceDescriptor = jest.fn();
const getTelemetryAdapter = jest.fn();

jest.mock("@/lib/telemetry-source", () => ({
	resolveTelemetrySourceDescriptor: (...args: unknown[]) => resolveTelemetrySourceDescriptor(...args),
	getTelemetryAdapter: (...args: unknown[]) => getTelemetryAdapter(...args),
}));

import { resolveSignalReadContext } from "@/lib/platform/connectors/datasource/facade";

describe("resolveSignalReadContext", () => {
	beforeEach(() => {
		resolveTelemetrySourceDescriptor.mockReset().mockResolvedValue({ id: "builtin:c1", type: "clickhouse", isBuiltIn: true, name: "c1" });
		getTelemetryAdapter.mockReset().mockResolvedValue({});
	});

	it("resolves the signal it was called for, not the request's abort signal", async () => {
		const params = { environment: "production", sourceId: "s1", signal: new AbortController().signal, timeLimit: { type: "24H" } };
		await resolveSignalReadContext("logs", params as never);
		for (const mock of [resolveTelemetrySourceDescriptor, getTelemetryAdapter]) {
			const options = mock.mock.calls[0][0];
			expect(options.signal).toBe("logs");
			expect(options).toMatchObject({ environment: "production", sourceId: "s1" });
			expect(options).not.toHaveProperty("timeLimit");
		}
	});
});
