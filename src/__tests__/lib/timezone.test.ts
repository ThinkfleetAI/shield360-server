jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn() }));

import {
	allTimeZones,
	effectiveTimeZone,
	isValidTimeZone,
	timeZoneOf,
	zoneOffsetLabel,
} from "@/lib/timezone";
import { bucketExpression } from "@/lib/platform/collector/queries";

describe("timezones", () => {
	it("accepts real IANA zones", () => {
		expect(isValidTimeZone("America/New_York")).toBe(true);
		expect(isValidTimeZone("UTC")).toBe(true);
		expect(isValidTimeZone("America/Argentina/Buenos_Aires")).toBe(true);
	});

	it("refuses anything else, including things shaped to escape a query", () => {
		expect(isValidTimeZone("Mars/Olympus_Mons")).toBe(false);
		expect(isValidTimeZone("UTC') OR 1=1 --")).toBe(false);
		expect(isValidTimeZone("")).toBe(false);
		expect(isValidTimeZone(42)).toBe(false);
		expect(isValidTimeZone("A".repeat(80))).toBe(false);
	});

	it("reads a request's zone, falling back to UTC", () => {
		expect(timeZoneOf({ timezone: "Europe/London" })).toBe("Europe/London");
		expect(timeZoneOf({ timezone: "nope/nope" })).toBe("UTC");
		expect(timeZoneOf(undefined)).toBe("UTC");
	});

	it("uses the chosen zone, or the local one when none is chosen", () => {
		expect(effectiveTimeZone("Asia/Tokyo")).toBe("Asia/Tokyo");
		expect(isValidTimeZone(effectiveTimeZone(null))).toBe(true);
	});

	it("lists zones for the picker, UTC among them", () => {
		const zones = allTimeZones();
		expect(zones).toContain("UTC");
		expect(zones.length).toBeGreaterThan(5);
	});

	it("labels offsets", () => {
		expect(zoneOffsetLabel("UTC")).toBe("UTC");
		expect(zoneOffsetLabel("Asia/Kolkata")).toBe("UTC+05:30");
	});
});

describe("bucketing in a zone", () => {
	it("groups and labels in the zone", () => {
		expect(bucketExpression("timestamp", "1 day", "%Y/%m/%d", "America/New_York")).toBe(
			"formatDateTime(toStartOfInterval(timestamp, INTERVAL 1 day, 'America/New_York'), '%Y/%m/%d', 'America/New_York')"
		);
	});

	it("will not write an unknown zone into a query", () => {
		expect(() => bucketExpression("timestamp", "1 day", "%Y", "x') --")).toThrow();
	});
});
