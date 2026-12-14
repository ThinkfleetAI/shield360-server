// SHIELD: content capture — "Request and response contents" in Settings →
// Data retention: whether Shield360 keeps the method, full path, headers and
// bodies of requests (and their responses) that pass Shield360 Edge, and
// whether the credentials in them are kept in Shield360's credential store.
// Pure: no database, safe to import from client code.
//
// Off by default, and nothing changes for an organization that leaves it off:
// Edge then sends no contents and ingest drops any that arrive. Modes, each a
// superset of the one before it:
//
//   off              nothing (the default)
//   security_events  requests that hit a WAF, RASP or Edge rule, or came from
//                    a flagged client
//   sampled          those, plus `samplePercent` percent of the rest
//   all              every request
//
// The organization sets it; an environment may only capture less, as with
// every other retention category:
//
//   mode            the lower of the two (in the order above)
//   samplePercent   the lower, while sampled
//   bodyBytes       the lower
//   storeCredentials  both on (an environment may turn it off, never on)
//   credentialDays  the lower
//
// Credentials (Authorization, Cookie and Set-Cookie values, API keys,
// passwords and tokens in headers or bodies) never stay in telemetry. With
// storeCredentials on, each goes to the credential store, encrypted and keyed
// by its fingerprint, and the stored contents keep only `[kind:fp_xxxxxxxx]`
// with a reference to the store entry. With it off they are scrubbed exactly
// as everywhere else.

export const CAPTURE_MODES = ["off", "security_events", "sampled", "all"] as const;
export type CaptureMode = (typeof CAPTURE_MODES)[number];
export const isCaptureMode = (v: unknown): v is CaptureMode => typeof v === "string" && (CAPTURE_MODES as readonly string[]).includes(v);
const rank = (mode: CaptureMode) => CAPTURE_MODES.indexOf(mode);

/** The default body cap: 16 KB per body. */
export const DEFAULT_CAPTURE_BODY_BYTES = 16 * 1024;
/**
 * The hard maximum: 64 KB per body. Edge sends captures in batches of
 * EDGE_CAPTURE_BATCH; at this cap a batch stays well inside the device
 * ingest route's 8 MB request limit, headers included.
 */
export const MAX_CAPTURE_BODY_BYTES = 64 * 1024;
/** Zero keeps headers only. */
export const MIN_CAPTURE_BODY_BYTES = 0;
export const DEFAULT_SAMPLE_PERCENT = 10;
/** Days a captured credential is kept after it was last seen. */
export const DEFAULT_CREDENTIAL_DAYS = 7;
/**
 * The hard maximum for captured credentials: 30 days. A month covers an
 * incident review that starts after a weekend or a holiday, and it is short
 * enough that Shield360 is not a long-term store of live secrets: a
 * credential still valid after a month is the kind that does the most harm
 * if it leaks, and rotation policies rarely allow longer.
 */
export const MAX_CREDENTIAL_DAYS = 30;

export type ContentCaptureSettings = {
	mode: CaptureMode;
	/** Percent of requests without a rule match captured in sampled mode (1-100). */
	samplePercent: number;
	/** Longest body kept, per body, in bytes. */
	bodyBytes: number;
	/** Keep captured credentials in the encrypted credential store (otherwise they are scrubbed). */
	storeCredentials: boolean;
	/** Days a stored credential is kept after it was last seen. */
	credentialDays: number;
};

/** An environment's differences; an absent key follows the organization. */
export type ContentCaptureOverride = Partial<ContentCaptureSettings>;

export const DEFAULT_CONTENT_CAPTURE: Readonly<ContentCaptureSettings> = Object.freeze({
	mode: "off",
	samplePercent: DEFAULT_SAMPLE_PERCENT,
	bodyBytes: DEFAULT_CAPTURE_BODY_BYTES,
	storeCredentials: false,
	credentialDays: DEFAULT_CREDENTIAL_DAYS,
});

export const CAPTURE_KEYS = ["mode", "samplePercent", "bodyBytes", "storeCredentials", "credentialDays"] as const;
export type CaptureKey = (typeof CAPTURE_KEYS)[number];

const isInt = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
export const isSamplePercent = (v: unknown): v is number => isInt(v, 1, 100);
export const isBodyBytes = (v: unknown): v is number => isInt(v, MIN_CAPTURE_BODY_BYTES, MAX_CAPTURE_BODY_BYTES);
export const isCredentialDays = (v: unknown): v is number => isInt(v, 1, MAX_CREDENTIAL_DAYS);

/** Does `settings` capture anything at all? */
export const capturesContent = (settings: Pick<ContentCaptureSettings, "mode">): boolean => settings.mode !== "off";

/** Are credentials kept in the store under `settings`? Never while nothing is captured. */
export const storesCredentials = (settings: Pick<ContentCaptureSettings, "mode" | "storeCredentials">): boolean => settings.mode !== "off" && settings.storeCredentials === true;

/** The organization's setting with an environment's override applied, clamped so it can only capture less. */
export function effectiveCapture(organisation: ContentCaptureSettings, override?: ContentCaptureOverride | null): ContentCaptureSettings {
	const o = override || {};
	const mode = isCaptureMode(o.mode) && rank(o.mode) < rank(organisation.mode) ? o.mode : organisation.mode;
	const orgPercent = organisation.mode === "sampled" ? organisation.samplePercent : 100;
	const samplePercent = Math.min(orgPercent, isSamplePercent(o.samplePercent) ? o.samplePercent : organisation.samplePercent);
	return {
		mode,
		samplePercent,
		bodyBytes: Math.min(organisation.bodyBytes, isBodyBytes(o.bodyBytes) ? o.bodyBytes : organisation.bodyBytes),
		storeCredentials: mode !== "off" && organisation.storeCredentials === true && o.storeCredentials !== false,
		credentialDays: Math.min(organisation.credentialDays, isCredentialDays(o.credentialDays) ? o.credentialDays : organisation.credentialDays),
	};
}

/** The share of all requests a setting may capture, for comparing two settings. */
function reach(s: ContentCaptureSettings): number {
	if (s.mode === "off") return 0;
	if (s.mode === "security_events") return 1;
	if (s.mode === "sampled") return 1 + s.samplePercent;
	return 1000;
}

/** The keys a change widens (captures or keeps more): the ones a person must confirm. */
export function widenedCaptureKeys(before: ContentCaptureSettings, after: ContentCaptureSettings): CaptureKey[] {
	const out: CaptureKey[] = [];
	if (reach(after) > reach(before)) out.push(after.mode === before.mode ? "samplePercent" : "mode");
	if (after.mode !== "off" && after.bodyBytes > before.bodyBytes) out.push("bodyBytes");
	if (storesCredentials(after) && !storesCredentials(before)) out.push("storeCredentials");
	if (storesCredentials(after) && storesCredentials(before) && after.credentialDays > before.credentialDays) out.push("credentialDays");
	return out;
}

/**
 * Does a change start keeping credentials, or keep them from more requests or
 * for longer? That needs the owner-level permission ("Store captured
 * credentials"), not only the one to change what is stored.
 */
export function widensCredentials(before: ContentCaptureSettings, after: ContentCaptureSettings): boolean {
	if (!storesCredentials(after)) return false;
	if (!storesCredentials(before)) return true;
	return after.credentialDays > before.credentialDays || reach(after) > reach(before);
}

export type CaptureParse<T> = { ok: true; value: T } | { ok: false; reason: "shape" | "widens"; key?: CaptureKey };

/** Validates an organization setting. Keys left out keep `current`. */
export function parseContentCapture(input: unknown, current: ContentCaptureSettings = DEFAULT_CONTENT_CAPTURE): CaptureParse<ContentCaptureSettings> {
	if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, reason: "shape" };
	const body = input as Record<string, unknown>;
	const out: ContentCaptureSettings = { ...current };
	const checks: Record<CaptureKey, (v: unknown) => boolean> = {
		mode: isCaptureMode,
		samplePercent: isSamplePercent,
		bodyBytes: isBodyBytes,
		storeCredentials: (v) => typeof v === "boolean",
		credentialDays: isCredentialDays,
	};
	for (const key of CAPTURE_KEYS) {
		const value = body[key];
		if (value === undefined) continue;
		if (!checks[key](value)) return { ok: false, reason: "shape", key };
		(out as Record<CaptureKey, unknown>)[key] = value;
	}
	return { ok: true, value: out };
}

/**
 * Validates an environment's override against the organization's setting.
 * Each key is a value, or null/absent to follow the organization. A value
 * that would capture or keep more than the organization is refused rather
 * than quietly lowered. A value equal to the organization's is dropped.
 */
export function validateCaptureOverride(input: unknown, organisation: ContentCaptureSettings): CaptureParse<ContentCaptureOverride> {
	if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, reason: "shape" };
	const body = input as Record<string, unknown>;
	const out: ContentCaptureOverride = {};
	const has = (key: CaptureKey) => body[key] !== undefined && body[key] !== null;
	if (has("mode")) {
		if (!isCaptureMode(body.mode)) return { ok: false, reason: "shape", key: "mode" };
		if (rank(body.mode) > rank(organisation.mode)) return { ok: false, reason: "widens", key: "mode" };
		if (body.mode !== organisation.mode) out.mode = body.mode;
	}
	if (has("samplePercent")) {
		if (!isSamplePercent(body.samplePercent)) return { ok: false, reason: "shape", key: "samplePercent" };
		if (organisation.mode === "sampled" && body.samplePercent > organisation.samplePercent) return { ok: false, reason: "widens", key: "samplePercent" };
		if (body.samplePercent !== organisation.samplePercent || organisation.mode !== "sampled") out.samplePercent = body.samplePercent;
	}
	if (has("bodyBytes")) {
		if (!isBodyBytes(body.bodyBytes)) return { ok: false, reason: "shape", key: "bodyBytes" };
		if (body.bodyBytes > organisation.bodyBytes) return { ok: false, reason: "widens", key: "bodyBytes" };
		if (body.bodyBytes !== organisation.bodyBytes) out.bodyBytes = body.bodyBytes;
	}
	if (has("storeCredentials")) {
		if (typeof body.storeCredentials !== "boolean") return { ok: false, reason: "shape", key: "storeCredentials" };
		if (body.storeCredentials && !organisation.storeCredentials) return { ok: false, reason: "widens", key: "storeCredentials" };
		if (body.storeCredentials !== organisation.storeCredentials) out.storeCredentials = body.storeCredentials;
	}
	if (has("credentialDays")) {
		if (!isCredentialDays(body.credentialDays)) return { ok: false, reason: "shape", key: "credentialDays" };
		if (body.credentialDays > organisation.credentialDays) return { ok: false, reason: "widens", key: "credentialDays" };
		if (body.credentialDays !== organisation.credentialDays) out.credentialDays = body.credentialDays;
	}
	return { ok: true, value: out };
}

type CaptureRow = {
	captureMode?: unknown;
	captureSamplePercent?: unknown;
	captureBodyBytes?: unknown;
	storeCredentials?: unknown;
	credentialRetentionDays?: unknown;
};

/** A stored organization row as a setting; anything unreadable reads as the default (nothing captured). */
export function captureFromRow(row: CaptureRow | null | undefined): ContentCaptureSettings {
	if (!row) return { ...DEFAULT_CONTENT_CAPTURE };
	return {
		mode: isCaptureMode(row.captureMode) ? row.captureMode : "off",
		samplePercent: isSamplePercent(row.captureSamplePercent) ? row.captureSamplePercent : DEFAULT_SAMPLE_PERCENT,
		bodyBytes: isBodyBytes(row.captureBodyBytes) ? row.captureBodyBytes : DEFAULT_CAPTURE_BODY_BYTES,
		storeCredentials: row.storeCredentials === true,
		credentialDays: isCredentialDays(row.credentialRetentionDays) ? row.credentialRetentionDays : DEFAULT_CREDENTIAL_DAYS,
	};
}

/** A stored override row as an override: only valid values count. */
export function captureOverrideFromRow(row: CaptureRow | null | undefined): ContentCaptureOverride {
	const out: ContentCaptureOverride = {};
	if (!row) return out;
	if (isCaptureMode(row.captureMode)) out.mode = row.captureMode;
	if (isSamplePercent(row.captureSamplePercent)) out.samplePercent = row.captureSamplePercent;
	if (isBodyBytes(row.captureBodyBytes)) out.bodyBytes = row.captureBodyBytes;
	if (typeof row.storeCredentials === "boolean") out.storeCredentials = row.storeCredentials;
	if (isCredentialDays(row.credentialRetentionDays)) out.credentialDays = row.credentialRetentionDays;
	return out;
}

/** The organization's setting as its row's columns. */
export function captureColumns(s: ContentCaptureSettings) {
	return {
		captureMode: s.mode,
		captureSamplePercent: s.samplePercent,
		captureBodyBytes: s.bodyBytes,
		storeCredentials: s.storeCredentials,
		credentialRetentionDays: s.credentialDays,
	};
}

/** An override as its row's columns: null follows the organization. */
export function captureOverrideColumns(o: ContentCaptureOverride) {
	return {
		captureMode: o.mode ?? null,
		captureSamplePercent: o.samplePercent ?? null,
		captureBodyBytes: o.bodyBytes ?? null,
		storeCredentials: typeof o.storeCredentials === "boolean" ? o.storeCredentials : null,
		credentialRetentionDays: o.credentialDays ?? null,
	};
}

/**
 * Whether one request is in the sample: FNV-1a (32-bit) of its request id,
 * modulo 100, below the percentage. Edge decides with the same function
 * (cli/internal/edge/platform_capture.go sampleHit) so it sends only what
 * ingest keeps, and ingest decides again whatever Edge sent.
 */
export function sampleHit(requestId: string, percent: number): boolean {
	if (percent >= 100) return true;
	if (percent <= 0 || !requestId) return false;
	let h = 0x811c9dc5;
	const bytes = new TextEncoder().encode(requestId);
	for (const b of Array.from(bytes)) {
		h ^= b;
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	return h % 100 < percent;
}

/** Whether a request is captured under `settings`: a rule match or flagged client, or a sample, or every request. */
export function shouldCapture(settings: Pick<ContentCaptureSettings, "mode" | "samplePercent">, request: { flagged: boolean; requestId: string }): boolean {
	switch (settings.mode) {
		case "security_events":
			return request.flagged;
		case "sampled":
			return request.flagged || sampleHit(request.requestId, settings.samplePercent);
		case "all":
			return true;
		default:
			return false;
	}
}
