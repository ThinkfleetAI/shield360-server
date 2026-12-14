import { createHmac } from "crypto";
import { isIssuableSSN, isRoutableIPv4, passesLuhn } from "@/lib/platform/connectors/inspection/builtin/adapter";

// SHIELD: data retention — masking sensitive values on the server.
//
// Guards on machines, in the browser extension, in the AI proxy and in SDK
// apps report what they found as a kind, a token and a keyed fingerprint.
// Ingest does not take the token on trust: it is rebuilt here from the kind
// and the fingerprint (`tokenFor`), so whatever an older or hostile client put
// in its place — a raw value, a prefix and last four — is never kept.
//
// `maskText` finds sensitive values in free text (a stopped command, a file
// path, a reason someone typed) and replaces each with its token, and turns
// partial masks from older clients into the kind alone.
// `maskPersonalData` does the same for personal data only — e-mail
// addresses, phone numbers, payment cards, IBANs and US social security
// numbers — and is what "mask personal data in stored content" applies.
//
// Every pattern scans linearly (no nested quantifiers): the input is
// arbitrary text from the outside.

export type SensitiveKind =
	| "api_key"
	| "private_key"
	| "password"
	| "connection_string"
	| "ssn"
	| "payment_card"
	| "token"
	| "cloud_credential"
	| "email"
	| "phone"
	| "iban"
	| "ip_address";

/** Longest masked form kept. A token is short; anything longer is cut. */
export const MAX_MASKED_LENGTH = 64;

/** Hex characters of the fingerprint a token shows. */
export const TOKEN_PRINT_LENGTH = 8;

const digitsOf = (s: string) => s.replace(/\D/g, "");
const HEX = /^[0-9a-f]+$/;
const TOKEN_KIND = /^[a-z0-9][a-z0-9_]{0,40}$/;

/**
 * What is kept of a sensitive value: `[kind:fp_<first 8 hex of the keyed
 * fingerprint>]`, or `[kind]` when there is no fingerprint. No character of
 * the value is ever part of it — a key's prefix and last four, a card's last
 * four or an e-mail's first letter all narrow an attacker's guess. The same
 * as guard-core's token() and the Go guard's Token()
 * (sdk/guard-core/testdata/tokens.json pins all three).
 */
export function tokenFor(kind: string, fingerprint?: string | null): string {
	const k = TOKEN_KIND.test(kind) ? kind : "unknown";
	const fp = typeof fingerprint === "string" ? fingerprint : "";
	return fp.length >= TOKEN_PRINT_LENGTH && HEX.test(fp) ? `[${k}:fp_${fp.slice(0, TOKEN_PRINT_LENGTH)}]` : `[${k}]`;
}

/** The secret side of `name = value`, as guard-core's assignedValue(). */
function assignedValue(match: string): string {
	const i = match.search(/[:=]/);
	if (i < 0) return match;
	return match.slice(i + 1).replace(/^[\s"']+|[\s"']+$/g, "");
}

/** The form of a value that is fingerprinted: guard-core's normalise(). */
export function normaliseValue(kind: string, value: string): string {
	if (kind === "ssn" || kind === "payment_card") return digitsOf(value);
	if (kind === "password") return assignedValue(value);
	return value.trim();
}

/**
 * The keyed fingerprint of a value, exactly as every guard makes it:
 * HMAC-SHA256(key, `${kind}:${normalise(kind, value)}`) as hex, first 16
 * characters. Without a key there is none — an unkeyed hash of a short or
 * guessable secret could be reversed by hashing candidates.
 */
export function fingerprintValue(key: string | undefined | null, kind: string, value: string): string {
	if (!key) return "";
	return createHmac("sha256", key).update(`${kind}:${normaliseValue(kind, value)}`, "utf8").digest("hex").slice(0, 16);
}

/**
 * The token for a value: kind and keyed fingerprint when `key` is given (or
 * a fingerprint already made), the kind alone otherwise. The value itself
 * is used only to fingerprint it; nothing of it is returned.
 */
export function maskValue(kind: string, value: string, opts: { key?: string | null; fingerprint?: string | null } = {}): string {
	const fp = opts.fingerprint || (opts.key ? fingerprintValue(opts.key, kind, String(value ?? "")) : "");
	return tokenFor(kind, fp).slice(0, MAX_MASKED_LENGTH);
}

/** What older masks put where a secret was: bullets, asterisks, an ellipsis. */
const MASK_ONLY = /^[•*.…]+$/;

type Rule = { kind: SensitiveKind; re: RegExp; group?: number; validate?: (value: string) => boolean; pii?: boolean };

const ibanValid = (value: string): boolean => {
	const v = value.replace(/\s+/g, "").toUpperCase();
	if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(v)) return false;
	const moved = v.slice(4) + v.slice(0, 4);
	let rem = 0;
	for (const ch of moved) {
		const code = ch.charCodeAt(0);
		const part = code >= 65 ? String(code - 55) : ch;
		for (const d of part) rem = (rem * 10 + (d.charCodeAt(0) - 48)) % 97;
	}
	return rem === 1;
};

const phoneValid = (value: string): boolean => {
	const digits = digitsOf(value);
	if (digits.length < 10 || digits.length > 15) return false;
	// A run of digits with no separator and no country code is far more often
	// an id, a timestamp or an amount than a phone number.
	return value.startsWith("+") || /[\s().-]/.test(value);
};

// Order matters: earlier rules win where matches overlap.
const RULES: Rule[] = [
	{ kind: "private_key", re: /-----BEGIN (?:RSA |EC |OPENSSH |PGP |DSA |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----[\s\S]{0,8192}?(?:-----END [A-Z ]{0,40}-----|$)/g },
	{ kind: "connection_string", re: /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@]{1,256}:[^\s@]{1,256}@[^\s/"'<>]{1,256}/gi, validate: (v) => !MASK_ONLY.test(v.replace(/^[^:]*:\/\/[^:]*:/, "").split("@")[0]) },
	{ kind: "token", re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
	{ kind: "token", re: /\b(?:Bearer|Basic) [A-Za-z0-9._~+/=-]{16,}/g },
	{ kind: "cloud_credential", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
	{
		kind: "api_key",
		re: /\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|(?:sk|rk|pk)_live_[A-Za-z0-9]{16,}|glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{36})/g,
	},
	{
		kind: "password",
		re: /\b(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|token)["'\s]{0,3}[:=]["'\s]{0,3}[^\s"',;)]{4,}/gi,
		// An older client's mask (`password = ••••••••`) is not a password.
		validate: (v) => !MASK_ONLY.test(assignedValue(v)),
	},
	{ kind: "email", re: /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,24}\b/g, pii: true },
	{ kind: "ssn", re: /\b\d{3}-\d{2}-\d{4}\b/g, validate: isIssuableSSN, pii: true },
	// Grouped as cards are written (4-4-4-4…, Amex 4-6-5) or one run of digits,
	// so digits from neighbouring numbers are not read as one card.
	{ kind: "payment_card", re: /\b(?:\d{4}([ -])\d{4}\1\d{4}\1\d{1,7}|\d{4}[ -]\d{6}[ -]\d{5}|\d{13,19})\b/g, validate: passesLuhn, pii: true },
	{ kind: "iban", re: /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/g, validate: ibanValid, pii: true },
	{ kind: "phone", re: /(?:\+\d{1,3}[\s.-]?)?\(?\d{2,4}\)?[\s.-]?\d{3,4}[\s.-]?\d{3,5}\b/g, validate: phoneValid, pii: true },
	{ kind: "ip_address", re: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g, validate: isRoutableIPv4 },
];

const PII_RULES = RULES.filter((rule) => rule.pii);

/** Longest text scanned; the rest is cut rather than scanned slowly. */
export const MAX_SCAN_LENGTH = 256 * 1024;

type Match = { kind: SensitiveKind; start: number; end: number; value: string };

function findAll(text: string, rules: Rule[]): Match[] {
	const found: Match[] = [];
	for (const rule of rules) {
		rule.re.lastIndex = 0;
		let m: RegExpExecArray | null;
		while ((m = rule.re.exec(text)) !== null) {
			if (m[0].length === 0) {
				rule.re.lastIndex += 1;
				continue;
			}
			const value = m[0];
			if (rule.validate && !rule.validate(value)) {
				// A longer run that fails (digits around a card number) may hold
				// one that passes: look again one character on.
				rule.re.lastIndex = m.index + 1;
				continue;
			}
			found.push({ kind: rule.kind, start: m.index, end: m.index + value.length, value });
		}
	}
	// Where two overlap the earlier rule wins (a card over the phone number
	// its digits also look like), wherever each starts; then left to right.
	const kept: Match[] = [];
	for (const m of found) {
		if (kept.some((k) => m.start < k.end && k.start < m.end)) continue;
		kept.push(m);
	}
	kept.sort((a, b) => a.start - b.start);
	return kept;
}

function replaceMatches(text: string, matches: Match[], key?: string | null): string {
	if (!matches.length) return text;
	let out = "";
	let pos = 0;
	for (const m of matches) {
		out += text.slice(pos, m.start) + maskValue(m.kind, m.value, { key });
		pos = m.end;
	}
	return out + text.slice(pos);
}

// Partial masks older clients made — a key's prefix and last four
// (`sk-proj-…Xy4z`, `AKIA…T3V6`), a card's or SSN's last four, an e-mail's
// first letter — are recognised and replaced by the kind alone, so a client
// that predates tokens cannot store part of a credential. These shapes are
// unambiguous; the generic ones are in dropPartialSecrets.
const ELLIPSIS = "(?:…|\\.\\.\\.)";
const PARTIALS: { kind: SensitiveKind; re: RegExp }[] = [
	{ kind: "cloud_credential", re: new RegExp(`\\b(?:AKIA|ASIA)[0-9A-Z]{0,16}${ELLIPSIS}[0-9A-Za-z]{0,8}`, "g") },
	{
		kind: "api_key",
		re: new RegExp(
			`\\b(?:sk-(?:proj-|ant-(?:api\\d\\d-)?)?|gh[pousr]_|github_pat_|xox[baprs]-?|AIza|(?:sk|rk|pk)_(?:live|test)_|glpat-|npm_)[A-Za-z0-9_-]{0,16}${ELLIPSIS}[A-Za-z0-9_-]{0,8}`,
			"g"
		),
	},
	{ kind: "token", re: new RegExp(`\\beyJ[A-Za-z0-9_-]{0,16}${ELLIPSIS}[A-Za-z0-9_-]{0,8}`, "g") },
	{ kind: "token", re: new RegExp(`\\b(?:Bearer|Basic) ${ELLIPSIS}[A-Za-z0-9+/=_-]{0,8}`, "gi") },
	{ kind: "connection_string", re: /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@]{1,256}:\*{3,}@[^\s/"'<>]{0,256}/gi },
	{ kind: "password", re: /\b[A-Za-z_][A-Za-z0-9_.-]{0,64} = •{4,}/g },
	{ kind: "password", re: /•{8}/g },
	{ kind: "payment_card", re: /•{4} \d{4}\b/g },
	{ kind: "ssn", re: /\*\*\*-\*\*-\d{4}\b/g },
	{ kind: "phone", re: /\*\*\*-\*\*\*-\d{4}\b/g },
	{ kind: "email", re: /\b[A-Za-z0-9]\*\*\*@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,24}\b/g },
	{ kind: "ip_address", re: /\b\d{1,3}\.\d{1,3}\.x\.x\b/g },
];

function replacePartials(text: string): string {
	let out = text;
	for (const { kind, re } of PARTIALS) {
		re.lastIndex = 0;
		out = out.replace(re, tokenFor(kind));
	}
	return out;
}

// Generic partials: what older snippets and summaries kept of any long
// token (its first four characters and an ellipsis) and what older masks
// kept of an unrecognised key or IBAN (a prefix, an ellipsis and a last
// four). Applied to machine-made text only — a subject, a snippet, a summary —
// where an ellipsis after a short run is one of these, not prose.
const PREFIX_AND_TAIL = /(?<![A-Za-z0-9_+/=-])[A-Za-z0-9_+/=-]{2,16}…[A-Za-z0-9_+/=-]{1,8}(?![A-Za-z0-9_+/=-])/g;
const FIRST_FOUR = /(?<![A-Za-z0-9_+/=-])([A-Za-z0-9_+/=-]{4})…/g;
// A word cut short ("instructions" → "inst…") is truncation, not a secret:
// four letters, lowercase after an optional capital.
const WORD = /^(?:[A-Z][a-z]{3}|[a-z]{4})$/;

/** Every partial mask an older client could have made, replaced: the recognised shapes by their kind, the generic ones whole. */
export function dropPartialMasks(text: string): string {
	if (typeof text !== "string" || !text) return text;
	return dropPartialSecrets(replacePartials(text));
}

/** Partial secrets an older client left in machine-made text, replaced whole. */
export function dropPartialSecrets(text: string): string {
	if (typeof text !== "string" || !text.includes("…")) return text;
	return text.replace(PREFIX_AND_TAIL, "[redacted]").replace(FIRST_FOUR, (match, head: string) => (WORD.test(head) ? match : "[redacted]"));
}

function bounded(text: string): string {
	return text.length > MAX_SCAN_LENGTH ? text.slice(0, MAX_SCAN_LENGTH) : text;
}

/**
 * Every sensitive value in `text` replaced with its token — fingerprinted
 * when the tenant's `key` is given — and any partial mask an older client
 * left replaced with the kind alone.
 */
export function maskText(text: string, key?: string | null): string {
	if (typeof text !== "string" || !text) return text;
	const scanned = bounded(text);
	return replacePartials(replaceMatches(scanned, findAll(scanned, RULES), key));
}

/**
 * Personal data in `text` (e-mail, phone, payment card, IBAN, SSN) replaced
 * with tokens. SHIELD: sensitive-value reveal — `kinds`, when given, masks
 * only those kinds; the rest is left as found. Every kind is still matched,
 * so a kept value cannot be read as part of a masked one.
 */
export function maskPersonalData(text: string, key?: string | null, kinds?: readonly string[]): string {
	if (typeof text !== "string" || text.length < 6) return text;
	if (kinds && !kinds.length) return text;
	const scanned = bounded(text);
	const matches = findAll(scanned, PII_RULES);
	return replaceMatches(scanned, kinds ? matches.filter((m) => kinds.includes(m.kind)) : matches, key);
}

/**
 * SHIELD: guard check API — every sensitive value in `text` with where it is
 * (UTF-16 offsets, earlier rules winning overlaps, left to right). The value
 * is returned for the caller to mask; it must never be kept or logged.
 */
export function findSensitiveValues(text: string): { kind: SensitiveKind; start: number; end: number; value: string }[] {
	if (typeof text !== "string" || !text) return [];
	return findAll(bounded(text), RULES);
}

/** The kinds of sensitive value found in `text`, for tests and diagnostics. */
export function sensitiveKindsIn(text: string): SensitiveKind[] {
	return Array.from(new Set(findAll(bounded(text), RULES).map((m) => m.kind)));
}

/**
 * Stored text as it may be shown: any secret tokenised and any partial mask an
 * older client stored replaced whole. Records kept before tokens age out
 * under the retention period; until then this keeps their partials off screen
 * and out of exports.
 */
export function safeForDisplay(text: string): string {
	if (typeof text !== "string" || !text) return text;
	return dropPartialSecrets(maskText(text));
}
