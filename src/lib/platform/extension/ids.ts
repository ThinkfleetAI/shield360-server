// Validation shared by the server (dist.ts) and the admin screen
// (mdm-config.ts). No Node imports, so the browser bundle can use it.

/** A Chrome extension ID: 32 characters from a to p (a hash of its signing key). */
export const EXTENSION_ID_PATTERN = /^[a-p]{32}$/;

export function isExtensionId(value: unknown): value is string {
	return typeof value === "string" && EXTENSION_ID_PATTERN.test(value);
}

/**
 * A version Chrome accepts: one to four dot-separated integers, each at most
 * 65535, without leading zeros.
 */
export function isExtensionVersion(value: unknown): value is string {
	if (typeof value !== "string" || !/^\d+(\.\d+){0,3}$/.test(value)) return false;
	return value.split(".").every((part) => (part === "0" || !part.startsWith("0")) && Number(part) <= 65535);
}
