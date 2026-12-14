import type { DeviceKind } from "@/lib/platform/collector/enrollment";
import type { ReportedEvent } from "@/lib/platform/collector/ingest";
import { COLLECTOR_EVENTS } from "@/lib/platform/collector/tables";

// SHIELD: where a guard decision came from is evidence a reviewer filters on,
// so a device cannot choose it freely. Apps using the SDK report over an API
// key and are stamped "sdk" by their own route; a device token may only report
// the sources its kind produces. Anything else it sends, from the event or
// from the report's resource, is replaced by its kind's own source.

export const GUARD_SOURCE_ATTRIBUTE = "shield360.guard.source";

/**
 * The sources each kind of device may report, the first being what it gets
 * when it names another. The CLI's guard reports "coding_agent"
 * (cli/internal/coding/guardreport/report.go); the browser extension reports
 * "extension"; the AI proxy (`shield360 proxy serve`, cli/internal/proxy)
 * reports "proxy". A machine may report "proxy" too, because the proxy reuses
 * the machine's collector enrolment when it runs on one. A proxy enrolled on
 * its own reports only "proxy", and a browser only "extension". The VS Code
 * extension (an ide device) reports what it enforces in the editor as
 * "coding_agent", the channel IDE AI tools belong to. A Shield360 Edge
 * instance reports "proxy": its AI routes are the AI proxy's core.
 */
export const DEVICE_GUARD_SOURCES: Record<DeviceKind, readonly string[]> = {
	machine: ["coding_agent", "proxy"],
	browser: ["extension"],
	proxy: ["proxy"],
	ide: ["coding_agent"],
	// SHIELD: Shield360 Edge's AI routes run the AI proxy's enforcement core.
	edge: ["proxy"],
	// SHIELD: host agent — it reports host detections, never guard decisions.
	host: [],
};

export function guardSourceFor(kind: DeviceKind, claimed: unknown): string {
	const allowed = DEVICE_GUARD_SOURCES[kind] ?? DEVICE_GUARD_SOURCES.machine;
	return typeof claimed === "string" && allowed.includes(claimed) ? claimed : allowed[0];
}

/**
 * The events with every guard decision's source set from the device's kind.
 * Other events are returned as they came. Returns a new array; events it
 * changes are copied.
 */
export function stampGuardSources(
	events: ReportedEvent[],
	resource: Record<string, unknown>,
	kind: DeviceKind
): ReportedEvent[] {
	return events.map((event) => {
		if (event?.name !== COLLECTOR_EVENTS.guardDecision) return event;
		const attrs =
			event.attrs && typeof event.attrs === "object" && !Array.isArray(event.attrs)
				? (event.attrs as Record<string, unknown>)
				: {};
		// The record's own attribute wins over the resource at ingest, so the
		// resolved source is written onto the record.
		const claimed = attrs[GUARD_SOURCE_ATTRIBUTE] ?? resource[GUARD_SOURCE_ATTRIBUTE];
		return { ...event, attrs: { ...attrs, [GUARD_SOURCE_ATTRIBUTE]: guardSourceFor(kind, claimed) } };
	});
}
