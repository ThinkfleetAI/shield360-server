import { maskPersonalData, maskValue, TOKEN_PRINT_LENGTH } from "@/lib/platform/retention/sensitive";

// SHIELD: activity provenance — an agent's action as text that can be kept.
//
// The exact command, tool call or path an agent used is evidence; the
// credentials inside it are not. Every credential is replaced by a token
// naming its type and a fingerprint keyed with the organisation's secret:
//
//     curl -H "Authorization: Bearer [token:fp_3f9a0c51]" https://api.example.com
//
// A token holds no character of the credential, so nothing of it can be read
// back or guessed from it, while the same credential used twice gives the
// same token (a reviewer can see one key reused across actions). Personal
// data is masked, and the result is capped.
//
// The token is the one every guard writes (retention/sensitive.ts tokenFor,
// the Go guard's Token, guard-core's token()); the CLI hooks
// (cli/internal/coding/provenance) use the Go guard's. Here it is produced in
// one place: credentialToken. Tokenizing tokenized text changes nothing, so the
// platform re-tokenizes whatever a client sends without trusting it.

/** Longest action text kept, after tokenization. */
export const MAX_ACTION_LENGTH = 1024;
/** Longest text scanned; the rest is cut before scanning. */
export const MAX_ACTION_SCAN = 64 * 1024;
export type CredentialKind = "private_key" | "password" | "token" | "cloud_credential" | "api_key" | "secret";

const TOKEN_SOURCE = `\\[[a-z_]{2,32}(?::fp_[0-9a-f]{${TOKEN_PRINT_LENGTH}})?\\]`;
/** A token as written: `[kind:fp_<8 hex>]`, or `[kind]` without a key. */
export const CREDENTIAL_TOKEN = new RegExp(TOKEN_SOURCE);
/** CREDENTIAL_TOKEN as a capturing split pattern: tokens at the odd indexes. */
export const CREDENTIAL_TOKEN_SPLIT = new RegExp(`(${TOKEN_SOURCE})`);
const TOKEN_ONLY = new RegExp(`^${TOKEN_SOURCE}$`);

/**
 * The one place a credential becomes a token: the shared token of
 * sensitive.ts (maskValue — the guards' keyed fingerprint, its first
 * TOKEN_PRINT_LENGTH hex), so an action and a guard finding give the same
 * token for the same value under the same key.
 */
export function credentialToken(kind: CredentialKind, value: string, key?: string | null): string {
	return maskValue(kind, value, { key });
}

type Rule = (text: string, key?: string | null) => string;

const isTokenOnly = (s: string) => TOKEN_ONLY.test(s);

/** Applies `rule` to the text between tokens only, so a token is never matched again. */
function outsideTokens(text: string, rule: Rule, key?: string | null): string {
	if (!CREDENTIAL_TOKEN.test(text)) return rule(text, key);
	return text
		.split(CREDENTIAL_TOKEN_SPLIT)
		.map((piece, i) => (i % 2 === 1 ? piece : rule(piece, key)))
		.join("");
}

const PRIVATE_KEY = /-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]{0,8192}?(?:-----END [A-Z ]{0,40}-----|$)/g;
const URL_PASSWORD = /\b([a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@]{1,256}:)([^\s@/]{1,256})(@)/gi;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
const AUTH_SCHEME = /\b(Bearer|Basic)(\s+)([A-Za-z0-9._~+/=-]{3,})/gi;
const CLOUD_KEY = /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g;
const API_KEY =
	/\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|(?:sk|rk|pk)_live_[A-Za-z0-9]{16,}|glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{30,}|hf_[A-Za-z0-9]{20,})/g;
const NAMED_POSITIONAL = /\b(aws_secret_access_key|aws_session_token|aws_access_key_id)(\s+)(["']?)([^\s"']+)/gi;
const ASSIGNMENT =
	/([A-Za-z0-9_.-]{0,64}?(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential|authorization)[A-Za-z0-9_.-]{0,64}["']?\s{0,3}[=:]\s{0,3}["']?)([^\s"'&;,)]+)/gi;
const FLAG_VALUE =
	/(--(?:password|passwd|token|secret|api-?key|client-secret|access-key|secret-key|auth-token))(\s+)(["']?)([^\s"']+)/gi;
const MYSQL = /\bmysql(?:dump|admin)?\b/;
const MYSQL_PASSWORD = /(\s-p)([^\s]+)/g;
const HIGH_ENTROPY = /[A-Za-z0-9+=_-]{32,}/g;

const rules: Rule[] = [
	(t, k) => t.replace(PRIVATE_KEY, (v) => credentialToken("private_key", v, k)),
	(t, k) => t.replace(URL_PASSWORD, (_m, head: string, v: string, at: string) => `${head}${credentialToken("password", v, k)}${at}`),
	(t, k) => t.replace(JWT, (v) => credentialToken("token", v, k)),
	(t, k) => t.replace(AUTH_SCHEME, (_m, scheme: string, gap: string, v: string) => `${scheme}${gap}${credentialToken("token", v, k)}`),
	(t, k) => t.replace(CLOUD_KEY, (v) => credentialToken("cloud_credential", v, k)),
	(t, k) => t.replace(API_KEY, (v) => credentialToken("api_key", v, k)),
	(t, k) => t.replace(NAMED_POSITIONAL, (_m, name: string, gap: string, q: string, v: string) => `${name}${gap}${q}${credentialToken("password", v, k)}`),
	(t, k) =>
		t.replace(ASSIGNMENT, (whole, head: string, v: string) =>
			/^(?:bearer|basic)$/i.test(v) || isTokenOnly(v) ? whole : `${head}${credentialToken("password", v, k)}`
		),
	(t, k) => t.replace(FLAG_VALUE, (_m, flag: string, gap: string, q: string, v: string) => `${flag}${gap}${q}${credentialToken("password", v, k)}`),
	(t, k) => (MYSQL.test(t) ? t.replace(MYSQL_PASSWORD, (_m, flag: string, v: string) => `${flag}${credentialToken("password", v, k)}`) : t),
	(t, k) =>
		t.replace(HIGH_ENTROPY, (v) => (/[A-Z]/.test(v) && /[a-z]/.test(v) && /\d/.test(v) ? credentialToken("secret", v, k) : v)),
];

/** Every credential in `text` replaced by its token. Personal data is left alone. */
export function tokenizeCredentials(text: string, key?: string | null): string {
	if (typeof text !== "string" || !text) return "";
	let out = text.length > MAX_ACTION_SCAN ? text.slice(0, MAX_ACTION_SCAN) : text;
	for (const rule of rules) out = outsideTokens(out, rule, key);
	return out;
}

/** Cuts at `max` characters without leaving half a token behind. */
function cap(text: string, max: number): string {
	if (text.length <= max) return text;
	let cut = text.slice(0, max);
	const open = cut.lastIndexOf("[");
	if (open >= 0 && cut.indexOf("]", open) < 0 && /^\[[a-z_:0-9]*$/.test(cut.slice(open))) cut = cut.slice(0, open);
	return `${cut}…`;
}

/**
 * An action as it may be kept: credentials as tokens, personal data masked,
 * at most MAX_ACTION_LENGTH characters. Tokenized first and cut after, so a
 * cut can never leave part of a credential behind.
 */
export function tokenizeAction(text: unknown, key?: string | null): string {
	if (typeof text !== "string" || !text.trim()) return "";
	const tokens = tokenizeCredentials(text.trim(), key);
	return cap(outsideTokens(tokens, (t) => maskPersonalData(t, key)), MAX_ACTION_LENGTH);
}
