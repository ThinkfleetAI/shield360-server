// SHIELD: policy targeting — the enforcement policy for one group of people,
// or one person, pure.
//
// The organisation's policy, with an environment's overrides on top, is what
// applies to everyone (enforcement-settings.ts). A target narrows or widens
// it for some people: a directory group synced over SCIM, or one person named
// by an account name (an OS account or an e-mail address). A target is stored
// like an environment's overrides — a flat map holding only the keys it sets —
// so the same keys, values and validation apply. For one person:
//
//     each group G they are in:  { ...environment, ...G, ...person }
//     effective = the strictest of those (or { ...environment, ...person }
//                 when they are in no targeted group)
//
// A person's own target is the most specific and wins over their groups. Two
// groups disagreeing resolve to the stricter: a contractor who is also in
// Engineering does not get Engineering's exception. Several people signed in
// on one machine get the strictest of all of them, as collection narrowing
// does, for what the machine cannot attribute to one of them.
//
// Only settings that mean something per person can be targeted: what each
// channel does with sensitive data, which AI tools are allowed, the warn,
// approval and upload settings. The organisation's own AI sites and the
// coding-agent edit rules stay organisation and environment settings.
//
// No database, no server-only imports: the policy screen uses this too.

import { AI_TOOLS_DEFAULT, isAiToolAction } from "@/lib/platform/collector/ai-guard";
import {
	type EnforcementSettings,
	type EnforcementValue,
	type ScalarKey,
	type SettingsError,
	ENFORCEMENT_CHANNELS,
	aiToolKey,
	channelDefault,
	keyInfo,
	parseEnforcementSettings,
	sensitiveAction,
	sensitiveKey,
	sensitiveKindsOf,
	storedEnforcementSettings,
} from "@/lib/platform/collector/enforcement-settings";
import { isAgentGuardLevel } from "@/lib/platform/collector/policy-model";

export const TARGET_KINDS = ["group", "person"] as const;
export type TargetKind = (typeof TARGET_KINDS)[number];
export const isTargetKind = (value: unknown): value is TargetKind => typeof value === "string" && (TARGET_KINDS as readonly string[]).includes(value);

/** An organisation with more targets than this is not writing policy by hand. */
export const MAX_TARGETS = 200;
/** As for collection narrowing: account names are short. */
export const MAX_TARGET_KEY = 256;

/**
 * Which way each targetable scalar is stricter. `true`: on is stricter
 * (failing closed, checking files); `false`: off is stricter (no "send
 * anyway"); `level`: off < warn < block.
 */
const SCALAR_STRICT: Partial<Record<ScalarKey, true | false | "level">> = {
	aiWarnOverride: false,
	guardFailClosed: true,
	agentGuardFiles: true,
	injectionLlmCheck: true,
	fileUploadScan: true,
	editCostPatterns: "level",
	injectionMode: "level",
	gatewayInjectionMode: "level",
	approvedModelsMode: "level",
	fileUploadUninspectable: "level",
};

/** The scalar settings a group or a person may set. */
export const TARGETABLE_SCALARS = Object.keys(SCALAR_STRICT) as ScalarKey[];

/** Whether a setting key may be set for a group or a person. */
export function isTargetableKey(key: string): boolean {
	const info = keyInfo(key);
	if (!info) return false;
	if (info.type === "scalar") return TARGETABLE_SCALARS.includes(info.key);
	return true;
}

export type TargetSettingsError = SettingsError | "not_targetable";

/** A target's settings from a request: valid overrides, every key targetable. */
export function parseTargetSettings(
	input: unknown
): { ok: true; settings: EnforcementSettings } | { ok: false; error: TargetSettingsError; key?: string } {
	const parsed = parseEnforcementSettings(input, { complete: false });
	if (!parsed.ok) return { ok: false, error: parsed.error, key: parsed.key };
	const refused = Object.keys(parsed.settings).find((key) => !isTargetableKey(key));
	if (refused) return { ok: false, error: "not_targetable", key: refused };
	return { ok: true, settings: parsed.settings };
}

/** A target's settings as stored: the stored reading, without keys a target cannot hold. */
export function storedTargetSettings(raw: string | null | undefined): EnforcementSettings {
	const stored = storedEnforcementSettings(raw);
	return Object.fromEntries(Object.entries(stored).filter(([key]) => isTargetableKey(key)));
}

/**
 * The key a person is stored and matched under: an account name without a
 * Windows domain, lower-cased (as collection narrowing keys people), or an
 * e-mail address lower-cased. Empty for anything that is not a name.
 */
export function targetPersonKey(name: unknown): string {
	if (typeof name !== "string") return "";
	const trimmed = name.trim();
	if (!trimmed || trimmed.length > MAX_TARGET_KEY || /[\s,]/.test(trimmed)) return "";
	return trimmed.slice(trimmed.lastIndexOf("\\") + 1).toLowerCase();
}

const RANK: Record<string, number> = { off: 0, allow: 0, warn: 1, mask: 2, block: 3 };
const stricterOf = (a: string, b: string) => ((RANK[b] ?? 3) > (RANK[a] ?? 3) ? b : a);
const maxOf = (values: string[]) => values.reduce(stricterOf);

/** A tool's action in one map: its own, else the map's default, else allowed. */
function toolAction(settings: EnforcementSettings, vendor: string): string {
	const own = settings[aiToolKey(vendor)];
	if (isAiToolAction(own)) return own;
	const fallback = settings[aiToolKey(AI_TOOLS_DEFAULT)];
	return isAiToolAction(fallback) ? fallback : "allow";
}

/**
 * The strictest of several effective settings maps, as one map that enforces
 * at least what each of them does everywhere. One map is returned as it is,
 * so a policy that names nobody, or one person, reads exactly as before.
 * Otherwise every channel's action for every kind, every tool's action and
 * every scalar is written out explicitly — the maps' fallbacks differ, so
 * comparing keys alone would not be enough. Lists (the organisation's AI
 * sites, edit rules) are not targetable and so are the same in every map.
 */
export function strictestSettings(maps: EnforcementSettings[]): EnforcementSettings {
	if (!maps.length) return {};
	if (maps.length === 1) return maps[0];
	const out: EnforcementSettings = { ...maps[0] };
	const allDefaults = maps.map((s) => String(s[sensitiveKey("all", "default")] ?? "off"));
	out[sensitiveKey("all", "default")] = maxOf(allDefaults);
	for (const channel of ENFORCEMENT_CHANNELS) {
		out[sensitiveKey(channel, "default")] = maxOf(maps.map((s) => channelDefault(s, channel)));
		// SHIELD: custom data kinds — the definitions are not targetable, so every map holds the same ones.
		for (const kind of sensitiveKindsOf(maps[0])) out[sensitiveKey(channel, kind)] = maxOf(maps.map((s) => sensitiveAction(s, channel, kind)));
	}
	const vendors = new Set<string>();
	for (const s of maps) {
		for (const key of Object.keys(s)) {
			const info = keyInfo(key);
			if (info?.type === "tool" && info.vendor !== AI_TOOLS_DEFAULT) vendors.add(info.vendor);
		}
	}
	out[aiToolKey(AI_TOOLS_DEFAULT)] = maxOf(maps.map((s) => toolAction(s, AI_TOOLS_DEFAULT)));
	for (const vendor of Array.from(vendors)) out[aiToolKey(vendor)] = maxOf(maps.map((s) => toolAction(s, vendor)));
	for (const key of TARGETABLE_SCALARS) {
		const strict = SCALAR_STRICT[key];
		const values = maps.map((s) => s[key]).filter((v): v is EnforcementValue => v !== undefined);
		if (!values.length) continue;
		if (strict === "level") out[key] = maxOf(values.map((v) => (isAgentGuardLevel(v) ? v : "block")));
		else if (strict === true) out[key] = values.some((v) => v === true);
		else out[key] = values.every((v) => v === true);
	}
	return out;
}

/** What applies to one person: see the top of this file. */
export function personSettings(
	environment: EnforcementSettings,
	groups: EnforcementSettings[],
	person?: EnforcementSettings | null
): EnforcementSettings {
	const own = person ?? {};
	if (!groups.length) return { ...environment, ...own };
	return strictestSettings(groups.map((group) => ({ ...environment, ...group, ...own })));
}
