// SHIELD: the browser extension as a collector device.
//
// The extension enrols with the hostname `browser:<uuid>`, osType `chrome` or
// `edge` and collectorVersion `extension/<version>` (extension/src/background).
// It sends no desktop telemetry — only guard decisions and policy check-ins —
// so the Computer page shows it as an extension, not as an idle computer.
// Pure functions: safe to import from client code.

export const BROWSER_HOST_PREFIX = "browser:";

/** A browser device's hostname: the prefix and the extension's random device id. */
const BROWSER_HOST = /^browser:[A-Za-z0-9-]{1,64}$/;

/** Longest a host name may be in a request; anything longer is not a device. */
export const MAX_HOST_LENGTH = 256;

/** Whether a host name is the browser extension's (`browser:<id>`). */
export function isBrowserDevice(hostName: string | null | undefined): boolean {
	return typeof hostName === "string" && hostName.startsWith(BROWSER_HOST_PREFIX);
}

/** Whether a host name is a well-formed browser device name, for a route to accept. */
export function isValidBrowserHost(hostName: unknown): hostName is string {
	return typeof hostName === "string" && BROWSER_HOST.test(hostName);
}

/**
 * The extension checks in (reads its policy) every few minutes while the
 * browser is open. No check-in for this long reads as "not checking in": the
 * browser has been closed for a day, or the extension was removed.
 */
export const EXTENSION_CHECK_IN_STALE_HOURS = 24;

export type CheckIn = { state: "checking_in" } | { state: "stale"; hours: number } | { state: "never" };

/** Whether the extension has checked in recently, from its device's lastSeenAt. */
export function checkInState(lastSeenAt: Date | string | null | undefined, now: Date = new Date()): CheckIn {
	if (!lastSeenAt) return { state: "never" };
	const seen = new Date(lastSeenAt).getTime();
	if (Number.isNaN(seen)) return { state: "never" };
	const hours = Math.floor((now.getTime() - seen) / 3_600_000);
	return hours >= EXTENSION_CHECK_IN_STALE_HOURS ? { state: "stale", hours } : { state: "checking_in" };
}

export type BrowserName = "chrome" | "edge" | "unknown";

/** The browser the extension runs in, from the device's osType. */
export function browserOf(osType: string | null | undefined): BrowserName {
	const value = (osType || "").trim().toLowerCase();
	if (value === "chrome") return "chrome";
	if (value === "edge") return "edge";
	return "unknown";
}

/** The extension's version, from collectorVersion `extension/<version>`. */
export function extensionVersionOf(collectorVersion: string | null | undefined): string {
	const value = (collectorVersion || "").trim();
	return value.startsWith("extension/") ? value.slice("extension/".length) : value;
}
