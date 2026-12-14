import { firstAppName } from "@/lib/security/app-identity";

// SHIELD: guard heartbeats — what an SDK's periodic "my guards are on" record
// may carry, checked before it is stored (POST /api/guard/events).
//
// The app (service.name), the environment, each guard kind's mode (off,
// warn or block), whether prompt-injection checks are on, and the SDK's name
// and version. Nothing else is kept: no content, no host, no user. Whether
// the app is enforcing is worked out here from the modes, not taken from the
// SDK. A record that does not parse is dropped.

export const GUARD_MODES = ["off", "warn", "block"] as const;
export type GuardMode = (typeof GUARD_MODES)[number];

const KIND = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9 ._:/@+-]{0,63}$/;
const MAX_KINDS = 32;

export const heartbeatLabel = (value: unknown) => (typeof value === "string" && LABEL.test(value.trim()) ? value.trim() : "");

/** The modes a heartbeat reports, as { kind: mode }, or null when malformed. */
export function parseGuardModes(value: unknown): Record<string, GuardMode> | null {
	let raw: unknown = value;
	if (typeof value === "string") {
		if (value.length > 4096) return null;
		try {
			raw = JSON.parse(value);
		} catch {
			return null;
		}
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const entries = Object.entries(raw as Record<string, unknown>);
	if (entries.length > MAX_KINDS) return null;
	const out: Record<string, GuardMode> = {};
	for (const [kind, mode] of entries) {
		if (!KIND.test(kind) || !(GUARD_MODES as readonly string[]).includes(mode as string)) return null;
		out[kind] = mode as GuardMode;
	}
	return out;
}

const flag = (value: unknown) => value === true || value === "true" || value === 1 || value === "1";

/** The only resource attributes a heartbeat keeps: the environment (no host, no user). */
export function heartbeatResource(resource: Record<string, unknown>): Record<string, string> {
	const environment = heartbeatLabel(resource["deployment.environment"]);
	return environment ? { "deployment.environment": environment } : {};
}

/** The attributes stored for one heartbeat, or null to drop it. */
export function heartbeatAttrs(attrs: Record<string, unknown>, resource: Record<string, unknown>): Record<string, string> | null {
	const app = firstAppName(attrs["shield360.guard.app"], resource["service.name"]);
	const modes = parseGuardModes(attrs["shield360.guard.modes"]);
	if (!app || !modes) return null;
	const enforcing = Object.values(modes).some((m) => m === "warn" || m === "block");
	const injectionMode = modes.prompt_injection;
	const injection = injectionMode ? injectionMode !== "off" : flag(attrs["shield360.guard.injection"]);
	const sorted = Object.fromEntries(Object.entries(modes).sort(([a], [b]) => (a < b ? -1 : 1)));
	return {
		"shield360.guard.app": app,
		"shield360.guard.modes": JSON.stringify(sorted),
		"shield360.guard.enforcing": enforcing ? "true" : "false",
		"shield360.guard.injection": injection ? "true" : "false",
		"shield360.sdk.name": heartbeatLabel(attrs["shield360.sdk.name"]),
		"shield360.sdk.version": heartbeatLabel(attrs["shield360.sdk.version"]),
	};
}
