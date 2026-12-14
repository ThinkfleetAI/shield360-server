import { COLLECTOR_SERVICE_NAME } from "@/lib/platform/collector/tables";
import type { OtlpSignal } from "./decode";

// SHIELD: collector-only resource markers, taken off what an SDK sends.
//
// Telemetry that names a Shield360 collector — its id on the resource, or the
// collector's own service name — is treated as people's own tools: it is not a
// production application, so it is never counted against the plan's apps and
// never refused for the app limit. Only an enrolled machine may say that, and
// it says it through the device route (/api/collector/device/otlp), which is
// authenticated by the machine's enrollment, not an API key.
//
// The SDK route (/api/ingest/otlp, API-key auth) is the only other way spans
// reach a tenant's database, so taking the markers off there is enough for the
// usage meter to rely on them: no sender holding only an API key can make its
// spans look like a collector's. The marker is removed (not just ignored) so
// every reader — usage, traffic, provenance — sees the same thing.

/** Resource attributes only an enrolled collector may set. */
export const COLLECTOR_ONLY_RESOURCE_ATTRIBUTES: readonly string[] = Object.freeze(["shield360.collector.id"]);

/** What an SDK resource that claims the collector's own service name is renamed to. */
export const RESERVED_SERVICE_RENAMED = `${COLLECTOR_SERVICE_NAME}-sdk`;

type KeyValue = { key?: unknown; value?: { stringValue?: unknown } & Record<string, unknown> };

const LIST_KEYS: Record<OtlpSignal, string> = {
	traces: "resourceSpans",
	logs: "resourceLogs",
	metrics: "resourceMetrics",
};

const isReservedServiceName = (value: unknown) =>
	typeof value === "string" && value.trim().toLowerCase() === COLLECTOR_SERVICE_NAME;

/**
 * Removes collector-only markers from every resource of a decoded export
 * request, in place. Returns how many resources were changed.
 */
export function stripCollectorMarkers(signal: OtlpSignal, request: Record<string, unknown>): number {
	const entries = request?.[LIST_KEYS[signal]];
	if (!Array.isArray(entries)) return 0;
	let changed = 0;
	for (const entry of entries as Record<string, unknown>[]) {
		const resource = entry?.resource as Record<string, unknown> | undefined;
		if (!resource || !Array.isArray(resource.attributes)) continue;
		const before = resource.attributes as KeyValue[];
		let touched = false;
		const after: KeyValue[] = [];
		for (const kv of before) {
			if (typeof kv?.key === "string" && COLLECTOR_ONLY_RESOURCE_ATTRIBUTES.includes(kv.key)) {
				touched = true;
				continue;
			}
			if (kv?.key === "service.name" && isReservedServiceName(kv.value?.stringValue)) {
				touched = true;
				after.push({ ...kv, value: { stringValue: RESERVED_SERVICE_RENAMED } });
				continue;
			}
			after.push(kv);
		}
		if (touched) {
			resource.attributes = after;
			changed += 1;
		}
	}
	return changed;
}
