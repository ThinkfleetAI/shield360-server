// SHIELD: data retention — the setting's shape, defaults and rules. Pure: no
// database, safe to import from client code.
//
// Nothing sensitive is stored unless an administrator opts in. The
// organisation sets what is stored; an environment may store less, never more:
//
//     effective.storeX = organisation.storeX && (override.storeX ?? true)
//     effective.maskPii = organisation.maskPii || (override.maskPii ?? false)
//
// An override that would store more than the organisation is refused when it
// is written (validateRetentionOverride) and clamped again every time it is
// read (effectiveRetention), so an organisation that turns a switch off turns
// it off everywhere at once.
//
// SHIELD: activity provenance — "Actions (tokenized)" (storeActions) is the
// one category on by default: the exact command, tool call or action an agent
// took, with credentials replaced by a type and a keyed fingerprint
// ([api_key:fp_…]), personal data masked and the length capped
// (lib/platform/provenance/tokenize.ts). It is not prompt or response content
// and never carries a credential, so storing it by default does not break the
// promise above; an organisation may still turn it off, and an environment
// may turn it off for itself.
//
// Counts and kinds of sensitive data found, guard decisions, token counts,
// models, costs and timings are always kept: none of them is content.
//
// The collection policy's contentCapture level (what coding-agent hooks send)
// is derived from this (contentCaptureCeiling), so machines stop sending
// content that would only be dropped. Ingest enforces the setting whatever a
// client sends.

import type { ContentCaptureLevel } from "@/lib/platform/collector/collection-levels";

export const RETENTION_STORE_KEYS = ["storeContent", "storeToolContent", "storeSensitiveValues", "storeFreeText", "storeActions"] as const;
export type RetentionStoreKey = (typeof RETENTION_STORE_KEYS)[number];
export const RETENTION_KEYS = [...RETENTION_STORE_KEYS, "maskPii"] as const;
export type RetentionKey = (typeof RETENTION_KEYS)[number];

export type DataRetentionSettings = {
	/** Prompts and responses (and the bodies of content log events). */
	storeContent: boolean;
	/** Tool-call arguments and results, commands, queries and code. */
	storeToolContent: boolean;
	/** Masked forms and fingerprints of the sensitive values guards find. */
	storeSensitiveValues: boolean;
	/** Free text from end users: the reason given for sending anyway. */
	storeFreeText: boolean;
	/**
	 * SHIELD: activity provenance — agents' actions (commands, tool calls,
	 * file paths, URLs) as tokenized text: credentials replaced by a type and
	 * keyed fingerprint, personal data masked, length capped. On by default.
	 */
	storeActions: boolean;
	/** Mask personal data in whatever content is stored. */
	maskPii: boolean;
	/**
	 * SHIELD: sensitive-value reveal — kinds of personal data whose original
	 * value is kept while maskPii is on, so people allowed to can reveal it
	 * (audited). Absent or empty: every kind is masked. Never widened by an
	 * environment; an environment that masks personal data masks every kind.
	 */
	keepKinds?: PersonalKind[];
};

/** SHIELD: sensitive-value reveal — the kinds of personal data an organization may choose to keep. */
export const PERSONAL_KINDS = ["email", "phone", "ssn", "iban", "payment_card"] as const;
export type PersonalKind = (typeof PERSONAL_KINDS)[number];

/** Kinds that need the stronger permission and plan feature to keep or reveal. */
export const SECRET_KINDS: readonly PersonalKind[] = ["payment_card"];

export const isPersonalKind = (kind: unknown): kind is PersonalKind => typeof kind === "string" && (PERSONAL_KINDS as readonly string[]).includes(kind);
export const isSecretKind = (kind: string): boolean => (SECRET_KINDS as readonly string[]).includes(kind);

/** The kinds kept unmasked under `settings`: every kind when personal data is not masked. */
export function keptKinds(settings: Pick<DataRetentionSettings, "maskPii" | "keepKinds">): PersonalKind[] {
	if (!settings.maskPii) return [...PERSONAL_KINDS];
	return PERSONAL_KINDS.filter((kind) => settings.keepKinds?.includes(kind));
}

/** The kinds masked under `settings`; empty when nothing is masked. */
export function maskedKinds(settings: Pick<DataRetentionSettings, "maskPii" | "keepKinds">): PersonalKind[] {
	if (!settings.maskPii) return [];
	return PERSONAL_KINDS.filter((kind) => !settings.keepKinds?.includes(kind));
}

/** A list of kinds as given: known kinds only, each once, in catalog order; null when it is not a list of known kinds. */
export function parseKeepKinds(input: unknown): PersonalKind[] | null {
	if (input === undefined || input === null) return [];
	if (!Array.isArray(input) || input.some((kind) => !isPersonalKind(kind))) return null;
	return PERSONAL_KINDS.filter((kind) => input.includes(kind));
}

/** An environment's differences: an absent key follows the organisation. */
export type DataRetentionOverride = Partial<DataRetentionSettings>;

export const DEFAULT_DATA_RETENTION: Readonly<DataRetentionSettings> = Object.freeze({
	storeContent: false,
	storeToolContent: false,
	storeSensitiveValues: false,
	storeFreeText: false,
	storeActions: true,
	maskPii: true,
	keepKinds: [],
});

/**
 * The strictest setting there is: what applies when the setting cannot be
 * read. Unlike the default it stores no tokenized actions either.
 */
export const STRICTEST_DATA_RETENTION: Readonly<DataRetentionSettings> = Object.freeze({ ...DEFAULT_DATA_RETENTION, storeActions: false });

/** Stored in place of an end user's reason when free text is not kept. */
export const FREE_TEXT_WITHHELD = "[reason given]";

/** True when `key` stores more when on (every key but maskPii). */
export const isStoreKey = (key: string): key is RetentionStoreKey => (RETENTION_STORE_KEYS as readonly string[]).includes(key);

/** Is `value` stricter than or equal to `than` for `key`? */
export function isAtLeastAsStrict(key: RetentionKey, value: boolean, than: boolean): boolean {
	return isStoreKey(key) ? !value || than : value || !than;
}

/** The organisation's setting with an environment's override applied, clamped so it can only be stricter. */
export function effectiveRetention(organisation: DataRetentionSettings, override?: DataRetentionOverride | null): DataRetentionSettings {
	const o = override || {};
	return {
		storeContent: organisation.storeContent === true && o.storeContent !== false,
		storeToolContent: organisation.storeToolContent === true && o.storeToolContent !== false,
		storeSensitiveValues: organisation.storeSensitiveValues === true && o.storeSensitiveValues !== false,
		storeFreeText: organisation.storeFreeText === true && o.storeFreeText !== false,
		storeActions: organisation.storeActions === true && o.storeActions !== false,
		maskPii: organisation.maskPii !== false || o.maskPii === true,
		// SHIELD: sensitive-value reveal — an environment that masks masks every kind.
		keepKinds: o.maskPii === true ? [] : (organisation.keepKinds ?? []).filter(isPersonalKind),
	};
}

/** Does `settings` store any content at all (prompts, tool content or free text)? */
export function storesContent(settings: DataRetentionSettings): boolean {
	return settings.storeContent || settings.storeToolContent || settings.storeFreeText;
}

/**
 * The most a coding-agent hook needs to send under `settings`: full when any
 * prompt or tool content may be kept, otherwise metadata only (per-event spans
 * without bodies). The collection policy's own level can lower it further.
 */
export function contentCaptureCeiling(settings: DataRetentionSettings): ContentCaptureLevel {
	return settings.storeContent || settings.storeToolContent ? "full" : "metadata_only";
}

/** The keys a change turns on that store more than before: the ones a person must confirm. */
export function widenedKeys(before: DataRetentionSettings, after: DataRetentionSettings): RetentionKey[] {
	return RETENTION_KEYS.filter((key) => !isAtLeastAsStrict(key, after[key], before[key]));
}

/** SHIELD: sensitive-value reveal — kinds a change starts keeping that were masked before. */
export function widenedKinds(before: DataRetentionSettings, after: DataRetentionSettings): PersonalKind[] {
	const was = keptKinds(before);
	return keptKinds(after).filter((kind) => !was.includes(kind));
}

export type RetentionParse<T> = { ok: true; value: T } | { ok: false; reason: "shape" | "widens"; key?: RetentionKey };

/** Validates a complete organisation setting. Every key is required and boolean. */
export function parseDataRetention(input: unknown): RetentionParse<DataRetentionSettings> {
	if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, reason: "shape" };
	const body = input as Record<string, unknown>;
	const out = {} as DataRetentionSettings;
	for (const key of RETENTION_KEYS) {
		if (typeof body[key] !== "boolean") return { ok: false, reason: "shape", key };
		out[key] = body[key] as boolean;
	}
	// SHIELD: sensitive-value reveal — optional, so older clients still save.
	const kinds = parseKeepKinds(body.keepKinds);
	if (!kinds) return { ok: false, reason: "shape" };
	out.keepKinds = kinds;
	return { ok: true, value: out };
}

/**
 * Validates an environment's override against the organisation's setting.
 * Each key is a boolean, or null/absent to follow the organisation. A value
 * that would store more than the organisation is refused rather than quietly
 * lowered, so whoever asked learns it cannot be done. A value equal to the
 * organisation's is dropped (it overrides nothing).
 */
export function validateRetentionOverride(input: unknown, organisation: DataRetentionSettings): RetentionParse<DataRetentionOverride> {
	if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, reason: "shape" };
	const body = input as Record<string, unknown>;
	const out: DataRetentionOverride = {};
	for (const key of RETENTION_KEYS) {
		const value = body[key];
		if (value === undefined || value === null) continue;
		if (typeof value !== "boolean") return { ok: false, reason: "shape", key };
		if (!isAtLeastAsStrict(key, value, organisation[key])) return { ok: false, reason: "widens", key };
		// SHIELD: sensitive-value reveal — masking in an environment of an organization that keeps kinds masks those too.
		if (value !== organisation[key] || (key === "maskPii" && value && keptKinds(organisation).length > 0)) out[key] = value;
	}
	return { ok: true, value: out };
}

/** A stored organisation row as a setting; anything unreadable reads as the strictest. */
export function retentionFromRow(row: (Partial<Record<RetentionKey, unknown>> & { keepKinds?: unknown }) | null | undefined): DataRetentionSettings {
	if (!row) return { ...DEFAULT_DATA_RETENTION };
	return {
		storeContent: row.storeContent === true,
		storeToolContent: row.storeToolContent === true,
		storeSensitiveValues: row.storeSensitiveValues === true,
		storeFreeText: row.storeFreeText === true,
		// SHIELD: activity provenance — a row from before the column existed has
		// no value: the organisation never chose, so the default (on) applies.
		storeActions: row.storeActions === undefined ? DEFAULT_DATA_RETENTION.storeActions : row.storeActions === true,
		maskPii: row.maskPii !== false,
		keepKinds: Array.isArray(row.keepKinds) ? PERSONAL_KINDS.filter((kind) => (row.keepKinds as unknown[]).includes(kind)) : [],
	};
}

/** A stored override row as an override: only booleans count. */
export function retentionOverrideFromRow(row: Partial<Record<RetentionKey, unknown>> | null | undefined): DataRetentionOverride {
	const out: DataRetentionOverride = {};
	if (!row) return out;
	for (const key of RETENTION_KEYS) {
		const value = row[key];
		if (typeof value === "boolean") out[key] = value;
	}
	return out;
}
