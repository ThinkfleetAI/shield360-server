// AI enforcement in managed browsers (the Shield360 browser extension): which
// AI tools people may use, and what happens when a prompt holds sensitive data.
//
// The vocabulary lives here, once, for the policy parser, the policy screen and
// the device policy the extension reads. See extension/DESIGN.md ("Shared
// contract"). Pure data and validators: safe to import from client code.

import { AI_WEB_SERVICES } from "@/lib/platform/collector/ai-catalog";

/** What happens when a prompt holds sensitive data, least first. */
export const AI_GUARD_ACTIONS = ["off", "warn", "mask", "block"] as const;
export type AiGuardAction = (typeof AI_GUARD_ACTIONS)[number];

/**
 * The kinds of sensitive data a per-kind override may name. The canonical kinds
 * guard-core and the CLI guard report; nothing else is accepted.
 */
export const AI_GUARD_KINDS = [
	"api_key",
	"private_key",
	"password",
	"connection_string",
	"ssn",
	"payment_card",
	"token",
	"cloud_credential",
	"email",
	"phone",
	"iban",
	"ip_address",
] as const;
export type AiGuardKind = (typeof AI_GUARD_KINDS)[number];
export type AiGuardKinds = Partial<Record<AiGuardKind, AiGuardAction>>;

/** What happens when someone opens an AI tool. */
export const AI_TOOL_ACTIONS = ["allow", "warn", "block"] as const;
export type AiToolAction = (typeof AI_TOOL_ACTIONS)[number];

/** The `aiTools` key for every AI tool the map does not name. */
export const AI_TOOLS_DEFAULT = "default";

/** `{ [vendorId]: action }`, plus optionally `default`. */
export type AiTools = Record<string, AiToolAction>;

/** Vendor ids as ai-catalog.ts reduces them: lowercase slugs. */
export const AI_VENDOR_ID = /^[a-z0-9-]{1,40}$/;

/** More entries than this is not a policy anyone wrote by hand. */
export const MAX_AI_TOOLS = 100;

/**
 * AI chat sites by vendor, for the extension to apply `aiTools` to. Vendor ids
 * are the ones ai-catalog.ts resolves the same products to (and the collector's
 * cli/internal/collector/activity/sites.go names), so a vendor allowed here is
 * the vendor a subscription is filed under.
 */
export const AI_WEB_HOSTS: Readonly<Record<string, readonly string[]>> = (() => {
	// SHIELD: derived from the AI catalog's chat sites (ai-catalog.ts), in its order.
	const out: Record<string, string[]> = {};
	for (const service of AI_WEB_SERVICES) {
		if (!service.chat) continue;
		(out[service.vendor] ??= []).push(...service.domains);
	}
	return out;
})();

/** The vendors the policy screen lists, in the map's order. */
export const AI_WEB_VENDORS = Object.keys(AI_WEB_HOSTS);

export const DEFAULT_AI_GUARD: AiGuardAction = "off";
export const DEFAULT_AI_WARN_OVERRIDE = true;

export const isAiGuardAction = (value: unknown): value is AiGuardAction =>
	typeof value === "string" && (AI_GUARD_ACTIONS as readonly string[]).includes(value);

export const isAiGuardKind = (value: unknown): value is AiGuardKind =>
	typeof value === "string" && (AI_GUARD_KINDS as readonly string[]).includes(value);

export const isAiToolAction = (value: unknown): value is AiToolAction =>
	typeof value === "string" && (AI_TOOL_ACTIONS as readonly string[]).includes(value);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);

/**
 * Per-kind overrides from a request. Accepts the object, or the JSON text of
 * one. Null when anything in it is not a known kind with a known action.
 */
export function parseAiGuardKinds(input: unknown): AiGuardKinds | null {
	let value = input;
	if (typeof value === "string") {
		try {
			value = JSON.parse(value);
		} catch {
			return null;
		}
	}
	if (!isPlainObject(value)) return null;
	const out: AiGuardKinds = {};
	for (const [kind, action] of Object.entries(value)) {
		if (!isAiGuardKind(kind) || !isAiGuardAction(action)) return null;
		out[kind] = action;
	}
	return out;
}

/**
 * Per-vendor tool actions from a request. Accepts the object, or the JSON text
 * of one. Null when a key is not a vendor slug (or `default`), an action is
 * unknown, or there are too many entries.
 */
export function parseAiTools(input: unknown): AiTools | null {
	let value = input;
	if (typeof value === "string") {
		try {
			value = JSON.parse(value);
		} catch {
			return null;
		}
	}
	if (!isPlainObject(value)) return null;
	const entries = Object.entries(value);
	if (entries.length > MAX_AI_TOOLS) return null;
	const out: AiTools = {};
	for (const [vendor, action] of entries) {
		if (vendor !== AI_TOOLS_DEFAULT && !AI_VENDOR_ID.test(vendor)) return null;
		if (!isAiToolAction(action)) return null;
		out[vendor] = action;
	}
	return out;
}

function storedObject(raw: string | null | undefined): Record<string, unknown> {
	if (!raw) return {};
	try {
		const value = JSON.parse(raw);
		return isPlainObject(value) ? value : {};
	} catch {
		return {};
	}
}

/**
 * A stored action this does not recognise is read as the strictest: a damaged
 * row blocks, it never loosens.
 */
export function aiGuardOf(raw: string | null | undefined): AiGuardAction {
	if (raw === undefined || raw === null) return DEFAULT_AI_GUARD;
	return isAiGuardAction(raw) ? raw : "block";
}

/** Stored per-kind overrides. Unknown kinds are dropped; an unknown action for a known kind reads as block. */
export function aiGuardKindsOf(raw: string | null | undefined): AiGuardKinds {
	const out: AiGuardKinds = {};
	for (const [kind, action] of Object.entries(storedObject(raw))) {
		if (!isAiGuardKind(kind)) continue;
		out[kind] = isAiGuardAction(action) ? action : "block";
	}
	return out;
}

/** Stored per-vendor actions. Malformed keys are dropped; an unknown action reads as block. */
export function aiToolsOf(raw: string | null | undefined): AiTools {
	const out: AiTools = {};
	for (const [vendor, action] of Object.entries(storedObject(raw)).slice(0, MAX_AI_TOOLS)) {
		if (vendor !== AI_TOOLS_DEFAULT && !AI_VENDOR_ID.test(vendor)) continue;
		out[vendor] = isAiToolAction(action) ? action : "block";
	}
	return out;
}

/** Same content, same text: object keys sorted, so an unchanged map compares equal. */
export function stableJson(value: Readonly<Record<string, string | undefined>>): string {
	return JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))));
}
