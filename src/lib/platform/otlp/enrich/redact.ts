import patterns from "./rules/redaction-patterns.json";
// SHIELD: activity provenance — credential tokens pass through scrubbing whole.
import { CREDENTIAL_TOKEN, CREDENTIAL_TOKEN_SPLIT } from "@/lib/platform/provenance/tokenize";

// Secrets scrubbed from string values at ingest.
//
// The patterns are the shield360 CLI's tier-1 list, shared through
// assets/ingest/redaction-patterns.json so the collector, the CLI and this
// module agree on what a secret looks like. They are written for RE2 (Go);
// this module translates the two things JavaScript's engine spells
// differently — leading inline flags and ${n} group references — and refuses
// anything RE2 could not compile, so a pattern accepted here is one the
// collector will accept too.

export type RedactionPattern = {
	name: string;
	regex: string;
	/** A template keeping part of the match, with ${n} group references. */
	replace?: string;
};

type PatternsFile = { replacement: string; patterns: RedactionPattern[] };

const FILE = patterns as PatternsFile;

export const DEFAULT_REPLACEMENT = FILE.replacement || "[REDACTED]";
export const BUILTIN_PATTERNS: RedactionPattern[] = FILE.patterns;

/** Strings shorter than this cannot hold any shipped pattern; skipped for speed. */
const MIN_REDACTABLE_LENGTH = 16;

const LEADING_FLAGS = /^\(\?([a-z]+)\)/;

/** RE2 syntax JavaScript does not have, or JavaScript syntax RE2 does not have. */
const NOT_RE2 = [
	/\(\?=/, // lookahead
	/\(\?!/, // negative lookahead
	/\(\?<=/, // lookbehind
	/\(\?<!/, // negative lookbehind
	/\\[1-9]/, // backreference
];

export type CompiledPattern = { name: string; re: RegExp; replace: string };

/**
 * Compiles one RE2 pattern for JavaScript. Throws with a readable message when
 * the pattern is not one both engines accept.
 */
export function compilePattern(pattern: RedactionPattern, replacement: string = DEFAULT_REPLACEMENT): CompiledPattern {
	let source = pattern.regex;
	if (!source) throw new Error(`Pattern ${pattern.name || "?"}: regex is required`);
	for (const bad of NOT_RE2) {
		if (bad.test(source)) {
			throw new Error(`Pattern ${pattern.name || "?"}: lookaround and backreferences are not supported`);
		}
	}
	let flags = "g";
	const m = LEADING_FLAGS.exec(source);
	if (m) {
		for (const flag of m[1]) {
			if (flag === "i" || flag === "s" || flag === "m") {
				if (!flags.includes(flag)) flags += flag;
			} else {
				throw new Error(`Pattern ${pattern.name || "?"}: unsupported flag (?${flag})`);
			}
		}
		source = source.slice(m[0].length);
	}
	if (/\(\?[a-z]+\)/.test(source)) {
		throw new Error(`Pattern ${pattern.name || "?"}: inline flags are only supported at the start`);
	}
	let re: RegExp;
	try {
		re = new RegExp(source, flags);
	} catch (err) {
		throw new Error(`Pattern ${pattern.name || "?"}: ${err instanceof Error ? err.message : String(err)}`);
	}
	// Go's ${1} is JavaScript's $1. A literal "$" elsewhere is kept as-is.
	const replace = pattern.replace ? pattern.replace.replace(/\$\{(\d+)\}/g, "$$$1") : replacement;
	return { name: pattern.name, re, replace };
}

export type Redactor = (value: string) => string;

/**
 * A function scrubbing a string with the built-in patterns followed by
 * `extra`. Compiles once; call it per value.
 */
export function createRedactor(
	extra: RedactionPattern[] = [],
	options: { replacement?: string; builtin?: boolean } = {}
): Redactor {
	const replacement = options.replacement || DEFAULT_REPLACEMENT;
	const compiled = [
		...(options.builtin === false ? [] : BUILTIN_PATTERNS),
		...extra,
	].map((pattern) => compilePattern(pattern, replacement));
	const scrub = (value: string) => {
		let out = value;
		for (const { re, replace } of compiled) {
			re.lastIndex = 0;
			out = out.replace(re, replace);
		}
		return out;
	};
	return (value: string) => {
		if (typeof value !== "string" || value.length < MIN_REDACTABLE_LENGTH) return value;
		// SHIELD: activity provenance — a credential token ([api_key:fp_…])
		// already stands in for a secret and holds none of it. The text between
		// tokens is scrubbed piece by piece, so a pattern spanning a token
		// (user:[password:fp_…]@host) cannot swallow it and its fingerprint.
		if (!CREDENTIAL_TOKEN.test(value)) return scrub(value);
		return value
			.split(CREDENTIAL_TOKEN_SPLIT)
			.map((piece, i) => (i % 2 === 1 ? piece : scrub(piece)))
			.join("");
	};
}


/** Scrubs every string value of an attribute map in place. Returns how many changed. */
export function redactMap(attrs: Record<string, string> | undefined, redact: Redactor): number {
	if (!attrs) return 0;
	let changed = 0;
	for (const key of Object.keys(attrs)) {
		const value = attrs[key];
		if (typeof value !== "string") continue;
		const out = redact(value);
		if (out !== value) {
			attrs[key] = out;
			changed += 1;
		}
	}
	return changed;
}
