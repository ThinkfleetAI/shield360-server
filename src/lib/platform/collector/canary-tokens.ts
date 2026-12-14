import { createHmac } from "crypto";
import { canaryLocations, type CanaryLocation, type CanarySettings } from "@/lib/platform/collector/protection";

// SHIELD: collector protection — the decoy values for one device.
//
// Derived, never stored: keyed with the environment's guard fingerprint key
// (which the collector and the AI proxy already hold, so they can verify a
// value they see without a list of every device's) and the device's collector
// id. Each value carries a recognisable prefix and a MAC, so a match is never
// a coincidence, and none of them can authenticate anywhere: the AWS key id
// holds digits AWS never issues, and every host is under .invalid.
// cli/internal/coding/guard/canary.go verifies exactly this derivation.

export const CANARY_PREFIX = "s360cnry";
export const CANARY_KIND_CODES = { aws: "a", dotenv: "e", git: "g" } as const;

const hmacHex = (key: string, message: string) => createHmac("sha256", Buffer.from(key, "utf8")).update(message, "utf8").digest("hex");

/** The device's tag: the same for every decoy on it, different on every other device. */
export function canaryDeviceTag(key: string, collectorId: string): string {
	return hmacHex(key, `shield360-canary-device:v1:${collectorId}`).slice(0, 12);
}

/** One decoy value: prefix, kind code, device tag and MAC (41 characters). */
export function canaryToken(key: string, code: string, deviceTag: string): string {
	return `${CANARY_PREFIX}${code}${deviceTag}${hmacHex(key, `shield360-canary:v1:${code}:${deviceTag}`).slice(0, 20)}`;
}

export type CanaryWire =
	| { enabled: false }
	| { enabled: true; deviceTag: string; tokens: { aws: string; dotenv: string; git: string }; locations: CanaryLocation[] };

/** What the device policy sends a machine as `canaryTokens`. */
export function canaryWire(settings: CanarySettings, key: string, collectorId: string): CanaryWire {
	if (!settings.enabled) return { enabled: false };
	const deviceTag = canaryDeviceTag(key, collectorId);
	return {
		enabled: true,
		deviceTag,
		tokens: {
			aws: canaryToken(key, CANARY_KIND_CODES.aws, deviceTag),
			dotenv: canaryToken(key, CANARY_KIND_CODES.dotenv, deviceTag),
			git: canaryToken(key, CANARY_KIND_CODES.git, deviceTag),
		},
		locations: canaryLocations(settings),
	};
}
