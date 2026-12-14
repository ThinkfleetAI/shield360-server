// SHIELD: change control — what changed between two configs, for people:
// the approver reading a pending change, the version history, the audit
// record. Pure; the screens may use it too.
//
// Values are compared leaf by leaf (`editRules[0].paths[1]`,
// `definition.filters[0].value`). A value under a key that names a secret
// (password, token, api_key…), or one that looks like a credential whatever
// its key, is never shown: the entry says only that a redacted value changed,
// as Checkmk's "Redacted values changed" does. The applied payload is kept
// elsewhere, exactly; this is only ever the human view.

import { CHANGE_LIMITS, type DiffEntry } from "./types";

/** Keys whose value is a secret. Anchored: `sensitive.all.api_key` (a setting about API keys) is not one. */
const SECRET_KEY = /^(password|passwd|pass|secret|client[-_]?secret|token|access[-_]?token|refresh[-_]?token|api[-_]?key|apikey|authorization|cookie|credentials?|private[-_]?key|webhook[-_]?url|signing[-_]?key)$/i;

/** Values shaped like credentials, whatever key they sit under. */
const SECRET_VALUES: RegExp[] = [
	/-----BEGIN [A-Z ]*PRIVATE KEY-----/,
	/\b(?:sk|pk|rk)[-_](?:live|test|proj|ant)?[-_]?[A-Za-z0-9_-]{16,}/,
	/\bAKIA[0-9A-Z]{16}\b/,
	/\bgh[pousr]_[A-Za-z0-9]{30,}/,
	/\bxox[abprs]-[A-Za-z0-9-]{10,}/,
	/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
	/\bBearer\s+[A-Za-z0-9._~+/-]{16,}/i,
];

/** A single unbroken run of 32+ token characters mixing letters and digits: a key, not a word. */
function looksLikeToken(value: string): boolean {
	for (const word of value.split(/[\s"',;]+/)) {
		if (word.length >= 32 && /^[A-Za-z0-9+/_=.-]+$/.test(word) && /[A-Za-z]/.test(word) && /\d/.test(word) && !/[*?]/.test(word)) return true;
	}
	return false;
}

export function looksSecret(value: unknown): boolean {
	if (typeof value !== "string" || value.length < 16) return false;
	return SECRET_VALUES.some((re) => re.test(value)) || looksLikeToken(value);
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

type Leaf = { value: unknown; secretKey: boolean };

/** Every leaf of a value by its path. Empty objects and arrays are leaves, so adding or removing one shows. */
export function flatten(value: unknown, path = "", out = new Map<string, Leaf>(), secretKey = false): Map<string, Leaf> {
	if (Array.isArray(value)) {
		if (!value.length) out.set(path, { value: [], secretKey });
		value.forEach((item, i) => flatten(item, `${path}[${i}]`, out, secretKey));
		return out;
	}
	if (isRecord(value)) {
		const keys = Object.keys(value).sort();
		if (!keys.length) out.set(path, { value: {}, secretKey });
		for (const key of keys) flatten(value[key], path ? `${path}.${key}` : key, out, secretKey || SECRET_KEY.test(key));
		return out;
	}
	out.set(path, { value, secretKey });
	return out;
}

function shown(value: unknown): string | null {
	if (value === undefined || value === null) return null;
	const text = typeof value === "string" ? value : JSON.stringify(value);
	return text.length > CHANGE_LIMITS.maxDiffValue ? `${text.slice(0, CHANGE_LIMITS.maxDiffValue - 1)}…` : text;
}

/**
 * The differences between `before` and `after`, leaf by leaf, sorted by path,
 * with secrets masked. Null for a side means it did not exist (a rule being
 * created or deleted).
 */
export function diffValues(before: unknown, after: unknown): DiffEntry[] {
	const a = before === null || before === undefined ? new Map<string, Leaf>() : flatten(before);
	const b = after === null || after === undefined ? new Map<string, Leaf>() : flatten(after);
	const paths = Array.from(new Set([...Array.from(a.keys()), ...Array.from(b.keys())])).sort();
	const out: DiffEntry[] = [];
	for (const path of paths) {
		const x = a.get(path);
		const y = b.get(path);
		if (JSON.stringify(x?.value) === JSON.stringify(y?.value)) continue;
		// An empty root ({} or []) beside a filled one is not a change of its own:
		// the filled side's leaves already show it ("value {} → (not set)" was noise).
		if (path === "" && ((x && !y && b.size) || (y && !x && a.size))) continue;
		const redacted = !!(x?.secretKey || y?.secretKey || looksSecret(x?.value) || looksSecret(y?.value));
		out.push(redacted ? { path: path || "value", before: null, after: null, redacted: true } : { path: path || "value", before: shown(x?.value), after: shown(y?.value) });
		if (out.length >= CHANGE_LIMITS.maxDiffEntries) break;
	}
	return out;
}

/** The changed paths, for an audit record: names only, never values. */
export function changedPaths(diff: DiffEntry[], max = 20): string {
	const names = diff.map((d) => d.path);
	return names.length > max ? `${names.slice(0, max).join(", ")} (+${names.length - max})` : names.join(", ");
}

/** A diff read back from storage; anything malformed is dropped. */
export function storedDiff(raw: unknown): DiffEntry[] {
	if (!Array.isArray(raw)) return [];
	const str = (v: unknown) => (typeof v === "string" ? v : null);
	return raw
		.filter(isRecord)
		.filter((d) => typeof d.path === "string")
		.slice(0, CHANGE_LIMITS.maxDiffEntries)
		.map((d) => (d.redacted === true ? { path: String(d.path), before: null, after: null, redacted: true } : { path: String(d.path), before: str(d.before), after: str(d.after) }));
}
