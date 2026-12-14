import { createHash } from "crypto";

// SHIELD: what the device policy route adds for the browser extension.
//
// The extension stamps `version` on every guard event it reports
// (`shield360.guard.policy_version`), so a reviewer can tell which policy
// produced a decision. It is a hash of the policy a device was handed, not a
// counter: the same policy always has the same version, and any change to it
// gives a new one.

/** JSON with object keys sorted at every depth, so equal values give equal text. */
export function canonicalJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(",")}]`;
	if (value && typeof value === "object") {
		const entries = Object.entries(value as Record<string, unknown>)
			.filter(([, v]) => v !== undefined)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
	}
	return JSON.stringify(value ?? null);
}

/**
 * The version of a device policy view: the first 16 hex characters of the
 * SHA-256 of its canonical JSON. The caller leaves secrets (the fingerprint
 * key) out of what it hashes.
 */
export function devicePolicyVersion(view: Record<string, unknown>): string {
	return createHash("sha256").update(canonicalJson(view)).digest("hex").slice(0, 16);
}

/** SHIELD: Shield Protect — how long a fail-closed guard policy stays valid on a machine the collector has not refreshed. */
export const GUARD_POLICY_MAX_AGE_HOURS = 72;
