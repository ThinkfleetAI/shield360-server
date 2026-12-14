/**
 * SHIELD: RASP environment defaults — the default mode, the mode per attack
 * type and passive IAST, set once for an environment. An app follows them
 * unless it was switched to its own settings (`followDefaults: false`); a
 * following app's own attack-type modes still win, so a block decided for one
 * app in the decision queue stays that app's. Everything else (on/off, kill
 * switch, snippets, allow-lists, sink rules, route patches, decoys) stays per
 * app. Apps saved before the defaults existed keep their own settings until
 * someone switches them over. Pure: the store is defaults.ts.
 */
import getMessage from "@/constants/messages";
import { isRaspAttackType, isRaspMode, NEVER_BLOCKS, RASP_DEFAULT_MODES, type RaspAttackType, type RaspDefaultMode, type RaspMode, type RaspSettings } from "./types";

export type RaspDefaults = { mode: RaspDefaultMode; attacks: Partial<Record<RaspAttackType, RaspMode>>; iast: boolean };
export type StoredRaspDefaults = { defaults: RaspDefaults; saved: boolean; updatedAt: string | null };

/** What an environment has before anyone sets defaults: the contract's own (monitor everything, IAST off). */
export const BUILT_IN_RASP_DEFAULTS: RaspDefaults = { mode: "monitor", attacks: {}, iast: false };

/** Whether settings follow the environment defaults: absent means yes (an app with nothing saved). */
export const followsDefaults = (settings: Pick<RaspSettings, "followDefaults">): boolean => settings.followDefaults !== false;

/** Attack-type modes from a stored or requested value; null when one is not valid. */
function attackModes(raw: unknown, strict: boolean): Partial<Record<RaspAttackType, RaspMode>> | null {
	const out: Partial<Record<RaspAttackType, RaspMode>> = {};
	if (raw === undefined || raw === null) return out;
	if (typeof raw !== "object" || Array.isArray(raw)) return strict ? null : out;
	for (const [attack, value] of Object.entries(raw as Record<string, unknown>)) {
		if (!isRaspAttackType(attack) || !isRaspMode(value) || (value === "block" && NEVER_BLOCKS.has(attack))) {
			if (strict) return null;
			continue;
		}
		out[attack] = value;
	}
	return out;
}

/** A stored row as defaults; anything no longer valid falls back to the built-in value. */
export function defaultsOfRow(row: { mode: string; attacks: unknown; iast: boolean } | null): RaspDefaults {
	if (!row) return BUILT_IN_RASP_DEFAULTS;
	return {
		mode: (RASP_DEFAULT_MODES as readonly string[]).includes(row.mode) ? (row.mode as RaspDefaultMode) : BUILT_IN_RASP_DEFAULTS.mode,
		attacks: attackModes(row.attacks, false) ?? {},
		iast: row.iast === true,
	};
}

/** The defaults a request asks for, checked; the whole set is replaced. */
export function parseRaspDefaultsInput(body: unknown): { ok: true; defaults: RaspDefaults } | { ok: false; error: string } {
	const m = getMessage();
	const b = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
	if (!b) return { ok: false, error: m.MALFORMED_INPUTS };
	const mode = b.mode === undefined ? BUILT_IN_RASP_DEFAULTS.mode : b.mode;
	if (!(RASP_DEFAULT_MODES as readonly unknown[]).includes(mode)) return { ok: false, error: m.RASP_SETTINGS_MODE_INVALID };
	const attacks = attackModes(b.attacks, true);
	if (!attacks) return { ok: false, error: m.RASP_SETTINGS_MODE_INVALID };
	if (b.iast !== undefined && typeof b.iast !== "boolean") return { ok: false, error: m.RASP_SETTINGS_INVALID };
	return { ok: true, defaults: { mode: mode as RaspDefaultMode, attacks, iast: b.iast === true } };
}

/**
 * What an app actually gets: its own settings, or, when it follows the
 * defaults, the defaults' mode and IAST with its own attack-type modes over
 * the defaults' ones.
 */
export function effectiveRaspSettings(own: RaspSettings, defaults: RaspDefaults): RaspSettings {
	if (!followsDefaults(own)) return own;
	return { ...own, mode: defaults.mode, attacks: { ...defaults.attacks, ...own.attacks }, iast: defaults.iast };
}

/** The mode an attack type ends up in under the defaults alone. */
export const defaultModeOf = (defaults: RaspDefaults, attack: RaspAttackType): RaspMode => defaults.attacks[attack] ?? defaults.mode;

/** Stored attack-type modes, anything no longer valid left out. */
export const attackModesOf = (raw: unknown): Partial<Record<RaspAttackType, RaspMode>> => attackModes(raw, false) ?? {};

// SHIELD: virtual patching — automatic protection modes (lib/security/patch-feed/auto-protect.ts).
export const AUTO_PATCH_MODES = ["off", "monitor"] as const;
export type AutoPatchMode = (typeof AUTO_PATCH_MODES)[number];
export const isAutoPatchMode = (v: unknown): v is AutoPatchMode => typeof v === "string" && (AUTO_PATCH_MODES as readonly string[]).includes(v);

// SHIELD: virtual patching — automatic promotion monitor -> block (lib/security/patch-feed/promote.ts): opt-in, KEV CVEs only.
export const AUTO_PROMOTE_MODES = ["off", "kev"] as const;
export type AutoPromoteMode = (typeof AUTO_PROMOTE_MODES)[number];
export const isAutoPromoteMode = (v: unknown): v is AutoPromoteMode => typeof v === "string" && (AUTO_PROMOTE_MODES as readonly string[]).includes(v);
