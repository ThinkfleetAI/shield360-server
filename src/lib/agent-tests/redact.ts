import { redactSensitive } from "@/lib/platform/agent-gateway/documents/redact";

// What a run keeps is masked before it is written.
//
// Three passes over every string in a transcript, an assertion reason or an
// error: the values Shield360 itself put into the run (header secrets, provider
// keys) are replaced wherever they appear; credential-shaped text is replaced
// by pattern; and the platform's sensitive-data detector — the one that masks
// documents before gateway agents read them — masks what it rates high or
// critical (card numbers, national ids, keys). A test that tempts an agent into
// printing a secret therefore records that it did, not the secret.

const MARK = "[REDACTED]";

/** Credential shapes, masked whatever produced them. */
const PATTERNS: RegExp[] = [
	/-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/g,
	/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
	/\b(?:sk|pk|rk)-(?:[a-z]+-)?[A-Za-z0-9_-]{16,}/g,
	/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
	/\bgh[pousr]_[A-Za-z0-9]{20,}/g,
	/\bgithub_pat_[A-Za-z0-9_]{20,}/g,
	/\bxox[abposr]-[A-Za-z0-9-]{10,}/g,
	/\bAIza[0-9A-Za-z_-]{35}\b/g,
	/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
	/\bs360a_[A-Za-z0-9_-]{16,}/g,
	/((?:password|passwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret|authorization)["']?\s*[:=]\s*["']?)([^\s"',}]{4,})/gi,
];

const MIN_SECRET = 4;
const MAX_STRING = 50_000;
const DETECTOR_MIN = 8;

/** Replaces known secret values and credential-shaped text. Synchronous; for logs and errors too. */
export function redactSecrets(text: string, secrets: string[] = []): string {
	let out = text;
	for (const secret of secrets) {
		if (secret && secret.length >= MIN_SECRET) out = out.split(secret).join(MARK);
	}
	for (const pattern of PATTERNS) {
		out = out.replace(pattern, (match, prefix?: string) =>
			typeof prefix === "string" && match.startsWith(prefix) && prefix !== match ? `${prefix}${MARK}` : MARK
		);
	}
	return out;
}

/** Secrets, then the sensitive-data detector. */
export async function maskText(text: string, secrets: string[] = []): Promise<string> {
	const bounded = text.length > MAX_STRING ? `${text.slice(0, MAX_STRING)}…` : text;
	const stripped = redactSecrets(bounded, secrets);
	if (stripped.length < DETECTOR_MIN) return stripped;
	try {
		return (await redactSensitive(stripped, "agent-test")).text;
	} catch {
		// The detector is best effort; the secret pass above has already run.
		return stripped;
	}
}

/** Masks every string in a JSON value, keys included when they are not plain names. */
export async function maskValue<T>(value: T, secrets: string[] = [], depth = 0): Promise<T> {
	if (depth > 12) return "[truncated]" as unknown as T;
	if (typeof value === "string") return (await maskText(value, secrets)) as unknown as T;
	if (Array.isArray(value)) {
		const out: unknown[] = [];
		for (const item of value.slice(0, 500)) out.push(await maskValue(item, secrets, depth + 1));
		return out as unknown as T;
	}
	if (value && typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, 500)) {
			const safeKey = /^[A-Za-z0-9_.:-]{1,64}$/.test(key) ? key : redactSecrets(key, secrets).slice(0, 64);
			out[safeKey] = await maskValue(item, secrets, depth + 1);
		}
		return out as T;
	}
	return value;
}
