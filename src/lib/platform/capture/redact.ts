import { findSensitiveValues, maskValue } from "@/lib/platform/retention/sensitive";

// SHIELD: content capture — what is kept of a captured header or body. Pure.
//
// Credentials are found two ways: by the header they travel in
// (Authorization, Proxy-Authorization, Cookie, Set-Cookie and the usual API
// key headers carry nothing else), and by the same patterns every guard uses
// (retention/sensitive.ts) anywhere else: keys, tokens, passwords, private
// keys, connection strings, cloud credentials. Each is handed to the `sink`,
// which decides what takes its place (a credential store token, or the scrub
// every other store applies) and is the only code that sees the value.
// Personal data is masked by kind, as the organization's Data retention
// setting asks (maskPii and the kinds it keeps).
//
// Nothing here logs, throws on content, or keeps a value.

/** Kinds that are credentials: always taken out of contents. */
export const CREDENTIAL_KINDS = ["token", "basic_auth", "cookie", "api_key", "password", "private_key", "connection_string", "cloud_credential"] as const;
export type CredentialKind = (typeof CREDENTIAL_KINDS)[number];
export const isCredentialKind = (kind: string): kind is CredentialKind => (CREDENTIAL_KINDS as readonly string[]).includes(kind);

export type CredentialHit = { kind: CredentialKind; value: string; source: string };
/** Returns what is stored in place of the credential. Must not keep or log the value beyond its own store. */
export type CredentialSink = (hit: CredentialHit) => string;

export type RedactOptions = {
	sink: CredentialSink;
	/** Kinds of personal data masked (DataRetentionSettings maskedKinds). */
	maskKinds: readonly string[];
	/** The tenant's fingerprint key for personal-data tokens, when sensitive values are stored. */
	piiKey?: string | null;
};

/** Headers whose whole value is a credential, and its kind. */
const CREDENTIAL_HEADERS: Record<string, CredentialKind> = {
	"x-api-key": "api_key",
	"api-key": "api_key",
	"x-goog-api-key": "api_key",
	"ocp-apim-subscription-key": "api_key",
	"x-functions-key": "api_key",
	"x-auth-token": "token",
	"x-access-token": "token",
	"x-amz-security-token": "cloud_credential",
	"x-csrf-token": "token",
	"x-xsrf-token": "token",
};

const SCHEME = /^([A-Za-z][A-Za-z0-9._~+-]{0,30})\s+(\S[\s\S]*)$/;

function authorization(value: string, source: string, sink: CredentialSink): string {
	const m = SCHEME.exec(value.trim());
	if (!m) return value.trim() ? sink({ kind: "token", value: value.trim(), source }) : value;
	const scheme = m[1];
	const kind: CredentialKind = scheme.toLowerCase() === "basic" ? "basic_auth" : "token";
	return `${scheme} ${sink({ kind, value: m[2].trim(), source })}`;
}

function cookiePairs(value: string, source: string, sink: CredentialSink): string {
	return value
		.split(";")
		.map((part) => {
			const i = part.indexOf("=");
			if (i < 0) return part;
			const name = part.slice(0, i);
			const v = part.slice(i + 1).trim();
			return v ? `${name}=${sink({ kind: "cookie", value: v, source })}` : part;
		})
		.join(";");
}

function setCookie(value: string, source: string, sink: CredentialSink): string {
	const i = value.indexOf(";");
	const head = i < 0 ? value : value.slice(0, i);
	const rest = i < 0 ? "" : value.slice(i);
	return cookiePairs(head, source, sink) + rest;
}

/** The kept form of one header value. */
export function redactHeader(name: string, value: string, opts: RedactOptions): string {
	const lower = name.toLowerCase();
	const source = `header:${lower}`.slice(0, 80);
	if (lower === "authorization" || lower === "proxy-authorization") return authorization(value, source, opts.sink);
	if (lower === "cookie") return cookiePairs(value, source, opts.sink);
	if (lower === "set-cookie") return setCookie(value, source, opts.sink);
	const kind = CREDENTIAL_HEADERS[lower];
	if (kind) return value.trim() ? opts.sink({ kind, value: value.trim(), source }) : value;
	return redactText(value, opts, source);
}

/** The secret side of `name = value`, and what stands before it. */
function splitAssignment(match: string): { head: string; value: string } {
	const i = match.search(/[:=]/);
	if (i < 0) return { head: "", value: match };
	const after = match.slice(i + 1);
	const lead = /^[\s"']*/.exec(after)?.[0] ?? "";
	const value = after.slice(lead.length).replace(/[\s"']+$/, "");
	return { head: match.slice(0, i + 1) + lead, value };
}

/** Free text (a body, or a header that is not a credential header) with credentials handed to the sink and personal data masked. */
export function redactText(text: string, opts: RedactOptions, source = "body"): string {
	if (typeof text !== "string" || !text) return text;
	const matches = findSensitiveValues(text);
	if (!matches.length) return text;
	let out = "";
	let pos = 0;
	for (const m of matches) {
		let replacement = m.value;
		if (isCredentialKind(m.kind)) {
			if (m.kind === "password") {
				const { head, value } = splitAssignment(m.value);
				replacement = value ? head + opts.sink({ kind: "password", value, source }) : m.value;
			} else if (m.kind === "token" && /^(?:Bearer|Basic) /.test(m.value)) {
				replacement = authorization(m.value, source, opts.sink);
			} else {
				replacement = opts.sink({ kind: m.kind, value: m.value, source });
			}
		} else if (opts.maskKinds.includes(m.kind)) {
			replacement = maskValue(m.kind, m.value, { key: opts.piiKey });
		}
		out += text.slice(pos, m.start) + replacement;
		pos = m.end;
	}
	return out + text.slice(pos);
}

// ---------------------------------------------------------------- bodies

/** Content types whose bodies are text and may be kept. Anything else keeps its type and size only. */
const TEXT_TYPE = /^(?:text\/[a-z0-9.+-]+|application\/(?:json|[a-z0-9.+-]+\+json|xml|[a-z0-9.+-]+\+xml|x-www-form-urlencoded|javascript|ecmascript|graphql|x-ndjson|ndjson|problem\+json|soap\+xml|yaml|x-yaml|csv))$/;

/** Is a body of this content type text? An empty type is judged by the bytes (isTextLike). */
export function isTextContentType(contentType: string): boolean {
	const base = contentType.split(";")[0].trim().toLowerCase();
	return TEXT_TYPE.test(base);
}

/** A body with no type is kept only when it reads as text: no NUL and few control characters. */
export function isTextLike(text: string): boolean {
	if (text.includes("\u0000") || text.includes("�")) return false;
	let control = 0;
	for (let i = 0; i < text.length && i < 4096; i += 1) {
		const c = text.charCodeAt(i);
		if (c < 32 && c !== 9 && c !== 10 && c !== 13) control += 1;
	}
	return control <= 2;
}

/** At most `bytes` bytes of UTF-8 text, cut on a character boundary. */
export function capUtf8(text: string, bytes: number): { text: string; truncated: boolean } {
	const buf = Buffer.from(text, "utf8");
	if (buf.length <= bytes) return { text, truncated: false };
	let end = Math.max(0, bytes);
	// Back off continuation bytes so the cut is between characters.
	while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
	return { text: buf.subarray(0, end).toString("utf8"), truncated: true };
}
