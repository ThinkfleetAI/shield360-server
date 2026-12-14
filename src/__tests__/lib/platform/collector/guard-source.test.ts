// SHIELD: a device may report guard decisions only as the sources its kind produces.
import { DEVICE_GUARD_SOURCES, GUARD_SOURCE_ATTRIBUTE, guardSourceFor, stampGuardSources } from "@/lib/platform/collector/guard-source";
import type { ReportedEvent } from "@/lib/platform/collector/ingest";
import { COLLECTOR_EVENTS } from "@/lib/platform/collector/tables";

const guard = (source?: unknown): ReportedEvent =>
	({
		name: COLLECTOR_EVENTS.guardDecision,
		attrs: source === undefined ? { "shield360.guard.event_id": "e1" } : { "shield360.guard.event_id": "e1", [GUARD_SOURCE_ATTRIBUTE]: source },
	}) as ReportedEvent;
const sources = (events: ReportedEvent[]) => events.map((e) => (e.attrs as Record<string, unknown>)[GUARD_SOURCE_ATTRIBUTE]);

describe("guardSourceFor", () => {
	it.each(["proxy", "sdk", "extension", "coding_agent", undefined, "garbage", 7, null, {}])(
		"gives a proxy device %p as proxy",
		(claimed) => {
			expect(guardSourceFor("proxy", claimed)).toBe("proxy");
		}
	);

	it("lets a machine report the proxy, and defaults it to a coding agent", () => {
		expect(guardSourceFor("machine", "proxy")).toBe("proxy");
		expect(guardSourceFor("machine", "coding_agent")).toBe("coding_agent");
		for (const claimed of ["sdk", "extension", undefined, "garbage"]) {
			expect(guardSourceFor("machine", claimed)).toBe("coding_agent");
		}
		expect(DEVICE_GUARD_SOURCES.machine[0]).toBe("coding_agent");
	});

	it("keeps the VS Code extension to the coding-agent channel", () => {
		for (const claimed of ["proxy", "sdk", "extension", "coding_agent", undefined]) {
			expect(guardSourceFor("ide", claimed)).toBe("coding_agent");
		}
	});

	it("keeps a browser to the extension", () => {
		for (const claimed of ["proxy", "sdk", "coding_agent", undefined]) {
			expect(guardSourceFor("browser", claimed)).toBe("extension");
		}
	});
});

describe("stampGuardSources", () => {
	it("overrides whatever a proxy device claims, from the event or the resource", () => {
		const events = [guard("coding_agent"), guard("extension"), guard("sdk"), guard()];
		expect(sources(stampGuardSources(events, { [GUARD_SOURCE_ATTRIBUTE]: "sdk" }, "proxy"))).toEqual(["proxy", "proxy", "proxy", "proxy"]);
	});

	it("keeps a machine's proxy source and leaves other events alone", () => {
		const usage = { name: "shield360.collector.usage", attrs: { [GUARD_SOURCE_ATTRIBUTE]: "sdk" } } as ReportedEvent;
		const out = stampGuardSources([guard("proxy"), usage], {}, "machine");
		expect(sources(out)).toEqual(["proxy", "sdk"]);
		expect(out[1]).toBe(usage);
	});

	it("does not let a browser report the proxy", () => {
		expect(sources(stampGuardSources([guard("proxy")], {}, "browser"))).toEqual(["extension"]);
	});
});
