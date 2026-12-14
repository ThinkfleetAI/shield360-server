// SHIELD: custom data kinds — kinds of sensitive data an organisation defines
// itself, beside the built-in ones (AI_GUARD_KINDS): an internal codename, an
// employee or customer ID format, a list of client names. Each is a name and
// one way to recognise it:
//
//   keywords  whole words or phrases, matched without regard to case
//             ("Project Falcon", "Acme Holdings")
//   masks     fixed formats, one character per position:
//               #  a digit            @  a letter
//               *  a letter or digit  \x the character x itself
//               anything else          that character, without regard to case
//             ("EMP-######" matches EMP-004211, "ACCT-@@####" matches acct-QX0042)
//
// A kind is stored in the policy as one entry of the `customDataKinds` list,
// and what each channel does with it is a sensitive-data cell like any
// built-in kind's: `sensitive.<layer>.custom_<id>`.
//
// No free-form regular expressions. The browser extension matches with
// JavaScript's backtracking engine on whatever a person pastes, and a pattern
// that backtracks is a way to freeze their tab. Keywords become a plain
// alternation of literals and masks a fixed-length run of character classes;
// neither has a quantifier, so every engine scans them in linear time, and the
// Go guard, the extension and the server compile the same definition to the
// same matches (docs: enforcement-policy, "Your own kinds of data").
//
// A match must not start or end inside a longer word: "EMP-0042117" is not
// EMP-###### and "falconry" is not "Falcon". The boundary is a letter, digit
// or underscore on the outside of the match, checked only where the match's
// own first or last character is one.
//
// Pure: no database, no Node-only imports; the policy screen validates and
// tests with it, and the server validates again on every write.

export type CustomKindMatch = { type: "keywords"; keywords: string[] } | { type: "masks"; masks: string[] };
export type CustomDataKind = { id: string; name: string; match: CustomKindMatch };

/** The cell a custom kind takes in the sensitive-data table: `custom_<id>`. */
export const CUSTOM_KIND_PREFIX = "custom_";
export type CustomKindCell = `custom_${string}`;

/** More kinds than this is not a list anyone reviews, and each one runs on every prompt. */
export const MAX_CUSTOM_DATA_KINDS = 50;
export const MAX_KEYWORDS = 200;
export const MAX_MASKS = 20;
export const MAX_NAME_LENGTH = 60;
export const MIN_KEYWORD_LENGTH = 2;
export const MAX_KEYWORD_LENGTH = 80;
export const MIN_MASK_LENGTH = 3;
export const MAX_MASK_LENGTH = 64;
/** A mask needs this many placeholders, or it is a keyword. */
export const MIN_MASK_PLACEHOLDERS = 3;
/** A mask of placeholders only needs at least this many, or it matches every short number. */
export const MIN_BARE_MASK_PLACEHOLDERS = 6;

const ID = /^[a-z0-9](?:[a-z0-9_]{0,30}[a-z0-9])?$/;
// Control characters and line breaks: a definition is typed on one line.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

export type CustomKindReason =
	| "not_list"
	| "too_many"
	| "invalid_entry"
	| "invalid_id"
	| "duplicate_id"
	| "invalid_name"
	| "duplicate_name"
	| "invalid_match"
	| "no_values"
	| "too_many_values"
	| "keyword_too_short"
	| "keyword_too_long"
	| "keyword_characters"
	| "mask_length"
	| "mask_characters"
	| "mask_escape"
	| "mask_too_few_placeholders"
	| "mask_too_broad";

export type CustomKindsResult =
	| { ok: true; kinds: CustomDataKind[] }
	| { ok: false; reason: CustomKindReason; index?: number; name?: string; value?: string };

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);

/** Whether a sensitive-data cell names a custom kind (by form; the kind may not be defined). */
export function isCustomKindCell(cell: unknown): cell is CustomKindCell {
	return typeof cell === "string" && cell.startsWith(CUSTOM_KIND_PREFIX) && ID.test(cell.slice(CUSTOM_KIND_PREFIX.length));
}

export const customKindCell = (id: string): CustomKindCell => `${CUSTOM_KIND_PREFIX}${id}`;

/** An id from a name: lower-case letters, digits and underscores, at most 32. */
export function customKindIdFrom(name: string, taken: Iterable<string> = []): string {
	const used = new Set(taken);
	const base =
		name
			.toLowerCase()
			.normalize("NFKD")
			// Accents come apart as combining marks: drop them, so "Ü" is "u", not a break.
			.replace(/\p{M}+/gu, "")
			.replace(/[^a-z0-9]+/g, "_")
			.replace(/^_+|_+$/g, "")
			.slice(0, 28)
			.replace(/_+$/g, "") || "kind";
	if (!used.has(base)) return base;
	for (let n = 2; n < 1000; n++) {
		const candidate = `${base}_${n}`;
		if (!used.has(candidate)) return candidate;
	}
	return `${base}_${Date.now().toString(36)}`.slice(0, 32);
}

type MaskToken = { kind: "digit" } | { kind: "letter" } | { kind: "alnum" } | { kind: "literal"; char: string };

/** A mask's positions, or why it is not one. */
export function parseMask(mask: string): { ok: true; tokens: MaskToken[] } | { ok: false; reason: CustomKindReason } {
	const chars = Array.from(mask);
	const tokens: MaskToken[] = [];
	for (let i = 0; i < chars.length; i++) {
		const c = chars[i];
		if (c === "\\") {
			const next = chars[++i];
			if (next === undefined) return { ok: false, reason: "mask_escape" };
			tokens.push({ kind: "literal", char: next });
		} else if (c === "#") tokens.push({ kind: "digit" });
		else if (c === "@") tokens.push({ kind: "letter" });
		else if (c === "*") tokens.push({ kind: "alnum" });
		else tokens.push({ kind: "literal", char: c });
	}
	if (tokens.length < MIN_MASK_LENGTH || tokens.length > MAX_MASK_LENGTH) return { ok: false, reason: "mask_length" };
	if (tokens.some((t) => t.kind === "literal" && (CONTROL.test(t.char) || /\s/.test(t.char) && t.char !== " "))) {
		return { ok: false, reason: "mask_characters" };
	}
	if (tokens[0].kind === "literal" && tokens[0].char === " ") return { ok: false, reason: "mask_characters" };
	if (tokens[tokens.length - 1].kind === "literal" && (tokens[tokens.length - 1] as { char: string }).char === " ") {
		return { ok: false, reason: "mask_characters" };
	}
	const placeholders = tokens.filter((t) => t.kind !== "literal").length;
	if (placeholders < MIN_MASK_PLACEHOLDERS) return { ok: false, reason: "mask_too_few_placeholders" };
	if (placeholders === tokens.length && placeholders < MIN_BARE_MASK_PLACEHOLDERS) return { ok: false, reason: "mask_too_broad" };
	return { ok: true, tokens };
}

function checkKeyword(keyword: string): CustomKindReason | null {
	if (Array.from(keyword).length < MIN_KEYWORD_LENGTH) return "keyword_too_short";
	if (Array.from(keyword).length > MAX_KEYWORD_LENGTH) return "keyword_too_long";
	if (CONTROL.test(keyword)) return "keyword_characters";
	// A keyword with no letter or digit (",,", "--") matches punctuation everywhere.
	if (!/[\p{L}\p{N}]/u.test(keyword)) return "keyword_characters";
	return null;
}

const collapse = (value: string) => value.trim().replace(/\s+/g, " ");

/** One kind's match, normalised: trimmed values, duplicates (ignoring case) dropped. */
function parseMatch(input: unknown): { ok: true; match: CustomKindMatch } | { ok: false; reason: CustomKindReason; value?: string } {
	if (!isPlainObject(input)) return { ok: false, reason: "invalid_match" };
	const field = input.type === "keywords" ? "keywords" : input.type === "masks" ? "masks" : null;
	if (!field) return { ok: false, reason: "invalid_match" };
	const raw = input[field];
	if (!Array.isArray(raw)) return { ok: false, reason: "invalid_match" };
	const limit = field === "keywords" ? MAX_KEYWORDS : MAX_MASKS;
	if (raw.length > limit) return { ok: false, reason: "too_many_values" };
	const values: string[] = [];
	const seen = new Set<string>();
	for (const item of raw) {
		if (typeof item !== "string") return { ok: false, reason: "invalid_match" };
		const value = field === "keywords" ? collapse(item) : item.trim();
		if (!value) continue;
		if (field === "keywords") {
			const reason = checkKeyword(value);
			if (reason) return { ok: false, reason, value };
		} else {
			const parsed = parseMask(value);
			if (!parsed.ok) return { ok: false, reason: parsed.reason, value };
		}
		const dedupe = value.toLowerCase();
		if (seen.has(dedupe)) continue;
		seen.add(dedupe);
		values.push(value);
	}
	if (!values.length) return { ok: false, reason: "no_values" };
	return { ok: true, match: field === "keywords" ? { type: "keywords", keywords: values } : { type: "masks", masks: values } };
}

/**
 * The list from a request. Refuses with the first problem, naming the entry
 * and, for a value, the value: the policy screen shows it, and the server
 * answers 400 with it.
 */
export function parseCustomDataKinds(input: unknown): CustomKindsResult {
	if (!Array.isArray(input)) return { ok: false, reason: "not_list" };
	if (input.length > MAX_CUSTOM_DATA_KINDS) return { ok: false, reason: "too_many" };
	const kinds: CustomDataKind[] = [];
	const ids = new Set<string>();
	const names = new Set<string>();
	for (let index = 0; index < input.length; index++) {
		const entry = input[index];
		if (!isPlainObject(entry)) return { ok: false, reason: "invalid_entry", index };
		const name = typeof entry.name === "string" ? collapse(entry.name) : "";
		if (!name || Array.from(name).length > MAX_NAME_LENGTH || CONTROL.test(name)) return { ok: false, reason: "invalid_name", index, name };
		const id = typeof entry.id === "string" ? entry.id : "";
		if (!ID.test(id)) return { ok: false, reason: "invalid_id", index, name };
		if (ids.has(id)) return { ok: false, reason: "duplicate_id", index, name };
		if (names.has(name.toLowerCase())) return { ok: false, reason: "duplicate_name", index, name };
		const match = parseMatch(entry.match);
		if (!match.ok) return { ok: false, reason: match.reason, index, name, ...(match.value ? { value: match.value } : {}) };
		ids.add(id);
		names.add(name.toLowerCase());
		kinds.push({ id, name, match: match.match });
	}
	return { ok: true, kinds };
}

/**
 * The list as stored. Never refuses: an entry that no longer validates is
 * dropped and the rest still apply. A dropped kind can only have found more,
 * never let something through, and its table cells stay but match nothing.
 */
export function storedCustomDataKinds(value: unknown): CustomDataKind[] {
	if (!Array.isArray(value)) return [];
	const out: CustomDataKind[] = [];
	for (const entry of value.slice(0, MAX_CUSTOM_DATA_KINDS)) {
		const one = parseCustomDataKinds([entry]);
		if (!one.ok) continue;
		const kind = one.kinds[0];
		if (out.some((k) => k.id === kind.id || k.name.toLowerCase() === kind.name.toLowerCase())) continue;
		out.push(kind);
	}
	return out;
}

// ---- Matching -------------------------------------------------------------
//
// The reference the other engines are held to (cli/internal/coding/guard and
// sdk/guard-core implement the same rules). The server uses it to test a
// definition in the policy editor and on its own guarded paths.

const WORD = /[\p{L}\p{N}_]/u;
// Only the syntax characters: under the `u` flag escaping anything else (`\-`) is a syntax error.
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

function maskSource(tokens: MaskToken[]): string {
	return tokens
		.map((t) => {
			if (t.kind === "digit") return "[0-9]";
			if (t.kind === "letter") return "[A-Za-z]";
			if (t.kind === "alnum") return "[A-Za-z0-9]";
			return escapeRegExp(t.char);
		})
		.join("");
}

/** The character before an index, and the one at it, whole even when outside the BMP. */
const charBefore = (text: string, index: number) => (index > 0 ? String.fromCodePoint(text.codePointAt(index - 1 - (/[\udc00-\udfff]/.test(text[index - 1]) && index > 1 ? 1 : 0))!) : "");
const charAt = (text: string, index: number) => (index < text.length ? String.fromCodePoint(text.codePointAt(index)!) : "");

/** Whether a span sits on word boundaries: nothing word-like continues it on either side. */
function onBoundaries(text: string, start: number, end: number): boolean {
	if (WORD.test(charAt(text, start)) && WORD.test(charBefore(text, start))) return false;
	if (WORD.test(charBefore(text, end)) && WORD.test(charAt(text, end))) return false;
	return true;
}

/** The compiled pattern of one kind: every keyword or mask as one alternation, case-insensitive. */
export function customKindPattern(kind: CustomDataKind): RegExp {
	const parts =
		kind.match.type === "keywords"
			? // Longest first, so "Acme Holdings" wins over "Acme" at the same start.
				[...kind.match.keywords].sort((a, b) => b.length - a.length).map((k) => escapeRegExp(k).replace(/ /g, "\\s+"))
			: kind.match.masks.map((mask) => {
					const parsed = parseMask(mask);
					return parsed.ok ? maskSource(parsed.tokens) : null;
				}).filter((p): p is string => !!p);
	return new RegExp(parts.length ? parts.join("|") : "(?!)", "giu");
}

export type CustomKindFinding = { id: string; start: number; end: number };

/** Every custom kind found in text, by span. Linear in the text for each kind. */
export function findCustomKinds(text: string, kinds: readonly CustomDataKind[]): CustomKindFinding[] {
	const out: CustomKindFinding[] = [];
	if (!text) return out;
	for (const kind of kinds) {
		const re = customKindPattern(kind);
		let m: RegExpExecArray | null;
		while ((m = re.exec(text))) {
			if (m[0].length === 0) {
				re.lastIndex++;
				continue;
			}
			const start = m.index;
			const end = start + m[0].length;
			if (onBoundaries(text, start, end)) out.push({ id: kind.id, start, end });
			else re.lastIndex = start + 1;
		}
	}
	return out.sort((a, b) => a.start - b.start || b.end - a.end);
}

/** The ids of the custom kinds found in text. */
export function customKindsIn(text: string, kinds: readonly CustomDataKind[]): string[] {
	return Array.from(new Set(findCustomKinds(text, kinds).map((f) => f.id)));
}
