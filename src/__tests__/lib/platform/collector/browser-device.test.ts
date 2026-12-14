import {
	EXTENSION_CHECK_IN_STALE_HOURS,
	browserOf,
	checkInState,
	extensionVersionOf,
	isBrowserDevice,
	isValidBrowserHost,
} from "@/lib/platform/collector/browser-device";

const NOW = new Date("2026-09-30T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);

describe("telling a browser extension from a computer", () => {
	it("recognizes the extension's browser: hostname", () => {
		expect(isBrowserDevice("browser:3f2b6c1e-8a1d-4f7e-9b2a-0c1d2e3f4a5b")).toBe(true);
		expect(isBrowserDevice("ana-macbook")).toBe(false);
		expect(isBrowserDevice("my-browser:x")).toBe(false);
		expect(isBrowserDevice("")).toBe(false);
		expect(isBrowserDevice(null)).toBe(false);
		expect(isBrowserDevice(undefined)).toBe(false);
	});

	it("accepts only a well-formed browser host in a request", () => {
		expect(isValidBrowserHost("browser:3f2b6c1e-8a1d-4f7e-9b2a-0c1d2e3f4a5b")).toBe(true);
		expect(isValidBrowserHost("browser:")).toBe(false);
		expect(isValidBrowserHost("browser:a'b")).toBe(false);
		expect(isValidBrowserHost(`browser:${"a".repeat(65)}`)).toBe(false);
		expect(isValidBrowserHost("ana-macbook")).toBe(false);
		expect(isValidBrowserHost(42)).toBe(false);
	});
});

describe("check-in state", () => {
	it("is checking in within the threshold", () => {
		expect(checkInState(hoursAgo(1), NOW)).toEqual({ state: "checking_in" });
		expect(checkInState(hoursAgo(EXTENSION_CHECK_IN_STALE_HOURS - 1), NOW)).toEqual({ state: "checking_in" });
	});

	it("is stale at and after the threshold, with the hours since", () => {
		expect(checkInState(hoursAgo(EXTENSION_CHECK_IN_STALE_HOURS), NOW)).toEqual({ state: "stale", hours: EXTENSION_CHECK_IN_STALE_HOURS });
		expect(checkInState(hoursAgo(72).toISOString(), NOW)).toEqual({ state: "stale", hours: 72 });
	});

	it("is never when there is no check-in", () => {
		expect(checkInState(null, NOW)).toEqual({ state: "never" });
		expect(checkInState("not a date", NOW)).toEqual({ state: "never" });
	});
});

describe("browser and version", () => {
	it("reads the browser from osType", () => {
		expect(browserOf("chrome")).toBe("chrome");
		expect(browserOf("Edge")).toBe("edge");
		expect(browserOf("darwin")).toBe("unknown");
		expect(browserOf(null)).toBe("unknown");
	});

	it("strips the extension/ prefix from the version", () => {
		expect(extensionVersionOf("extension/1.4.2")).toBe("1.4.2");
		expect(extensionVersionOf("0.9.0")).toBe("0.9.0");
		expect(extensionVersionOf("")).toBe("");
	});
});
