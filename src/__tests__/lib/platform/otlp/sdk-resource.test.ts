import { decodeOtlp, encodeOtlpRequest } from "@/lib/platform/otlp/decode";
import { RESERVED_SERVICE_RENAMED, stripCollectorMarkers } from "@/lib/platform/otlp/sdk-resource";

// An SDK must not be able to mark its own telemetry as a collector's: that is
// what keeps a production app out of the apps meter and the app limit.

const str = (stringValue: string) => ({ stringValue });

function traces(attributes: Array<{ key: string; value: Record<string, unknown> }>) {
	return {
		resourceSpans: [
			{
				resource: { attributes },
				scopeSpans: [{ spans: [{ traceId: "AAAAAAAAAAAAAAAAAAAAAQ==", spanId: "AAAAAAAAAAE=", name: "chat" }] }],
			},
		],
	};
}

const attrsOf = (request: Record<string, unknown>, list = "resourceSpans") =>
	((request[list] as Array<{ resource: { attributes: Array<{ key: string; value: { stringValue?: string } }> } }>)[0]
		.resource.attributes);

describe("stripCollectorMarkers", () => {
	it("takes the collector id off a resource and keeps everything else", () => {
		const request = traces([
			{ key: "service.name", value: str("checkout") },
			{ key: "shield360.collector.id", value: str("c-forged") },
			{ key: "deployment.environment", value: str("production") },
		]);
		expect(stripCollectorMarkers("traces", request)).toBe(1);
		expect(attrsOf(request)).toEqual([
			{ key: "service.name", value: str("checkout") },
			{ key: "deployment.environment", value: str("production") },
		]);
	});

	it("renames an SDK service that claims the collector's own name, whatever its case", () => {
		const request = traces([{ key: "service.name", value: str("  Shield360-Collector ") }]);
		expect(stripCollectorMarkers("traces", request)).toBe(1);
		expect(attrsOf(request)).toEqual([{ key: "service.name", value: str(RESERVED_SERVICE_RENAMED) }]);
	});

	it("covers logs and metrics resources too", () => {
		const logs = { resourceLogs: [{ resource: { attributes: [{ key: "shield360.collector.id", value: str("x") }] } }] };
		const metrics = { resourceMetrics: [{ resource: { attributes: [{ key: "shield360.collector.id", value: str("x") }] } }] };
		expect(stripCollectorMarkers("logs", logs)).toBe(1);
		expect(stripCollectorMarkers("metrics", metrics)).toBe(1);
		expect(attrsOf(logs, "resourceLogs")).toEqual([]);
		expect(attrsOf(metrics, "resourceMetrics")).toEqual([]);
	});

	it("leaves an ordinary resource untouched and tolerates odd shapes", () => {
		const request = traces([{ key: "service.name", value: str("checkout") }]);
		expect(stripCollectorMarkers("traces", request)).toBe(0);
		expect(stripCollectorMarkers("traces", {})).toBe(0);
		expect(stripCollectorMarkers("traces", { resourceSpans: [null, { resource: {} }] })).toBe(0);
	});

	it("works on a request decoded from protobuf", () => {
		const encoded = encodeOtlpRequest(
			"traces",
			traces([
				{ key: "service.name", value: str("checkout") },
				{ key: "shield360.collector.id", value: str("c-forged") },
			])
		);
		const decoded = decodeOtlp("traces", encoded, "application/x-protobuf").request;
		stripCollectorMarkers("traces", decoded);
		expect(JSON.stringify(decoded)).not.toContain("shield360.collector.id");
		expect(JSON.stringify(decoded)).toContain("checkout");
	});
});
