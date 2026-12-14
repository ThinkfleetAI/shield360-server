import { dropPartialMasks } from "@/lib/platform/retention/sensitive";

// What the AI analyst lets a model see.
//
// The analyst builds its model context from aggregates and metadata only:
// counts, kinds, severities, times, tool and model names. Content never goes
// in — prompts, responses, the values a guard found, secrets, tokens — and
// neither, by default, do people's names: each person (and each machine,
// whose names are usually people's) is given an alias for the run, "person-1",
// "machine-2", stable within it. The aliases are recorded with the finding so
// the app can show the names again to a viewer allowed to see people; the
// model and the stored text only ever hold the aliases.
//
// Turning pseudonymisation off (a per-organisation setting) sends the names
// as they are. Content is dropped either way.

export type SubjectType = "person" | "machine";

export type Subject = { alias: string; type: SubjectType; key: string };

/** Keys whose values are a person. */
export const PERSON_KEY =
	/^(user|users|user_?name|username|user_?id|user_?email|email|emails|person|people|owner|owners|business_?owner|actor|member|upn|display_?name|login|account(_?name)?|author|assignee|created_?by|updated_?by|acknowledged_?by(_?email)?|requested_?by|reporter|employee|identity|principal)$/i;
/** Keys whose values are a machine. */
export const MACHINE_KEY = /^(host|hosts|host_?name|hostname|machine|machine_?name|computer|computer_?name|device|device_?name)$/i;
/** Keys that hold content or credentials: dropped whatever their value, numbers excepted. */
const CONTENT_KEY =
	/^(prompt|prompts|system_?prompt|response|responses|completion|completions|content|contents|message|messages|input|inputs|output|outputs|text|body|snippet|snippets|excerpt|excerpts|match|matches|matched|matched_?text|sample|samples|value|values|raw|payload|query|sql|args|arguments|headers|request|transcript|details|note|notes|description|preview|redacted|original|masked)$/i;
/** SHIELD: detections from logs — keys whose values are a client's network address: dropped, never aliased or sent. */
const ADDRESS_KEY = /^(address|client_?address|ip|ip_?address|remote_?addr(ess)?)$/i;
/**
 * SHIELD: detections from logs — a detection alert names what it is about as
 * `subject`, with its kind beside it in `subjectType`: a person or machine is
 * aliased like any other, and any other personal kind (a client address, a
 * session, a repeated call, a vendor key) is dropped.
 */
const DROPPED_SUBJECT_TYPES = new Set(["address", "session", "call", "key"]);
const SECRET_KEY = /pass(word|wd)?|secret|token|api[-_]?key|authori[sz]ation|cookie|credential|private[-_]?key|session|signature|bearer/i;

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const SECRET_SHAPES: RegExp[] = [
	/\b(?:sk|pk|rk|ak)[-_][A-Za-z0-9_-]{8,}/g,
	/\bxox[abposr]-[A-Za-z0-9-]{8,}/g,
	/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
	/\bBearer\s+[^\s"']+/gi,
	/\bAKIA[0-9A-Z]{16}\b/g,
	/\b[A-Za-z0-9_\-+/=]{32,}\b/g,
];

const MAX_STRING = 240;
const MAX_ARRAY = 50;
const MAX_KEYS = 40;
const MAX_DEPTH = 6;

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Credential-shaped substrings replaced; anything long and opaque goes too.
 * SHIELD: so do partial masks older guards stored (`sk-proj-…Xy4z`, `•••• 1234`).
 */
export function redactSecrets(text: string): string {
	let out = dropPartialMasks(text);
	for (const shape of SECRET_SHAPES) out = out.replace(shape, "[redacted]");
	return out;
}

const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

/**
 * The ways text may name a person known by a handle or an email:
 * "ana.lima@acme.test" is also "ana.lima", "ana lima", "Ana", "Lima". Parts
 * shorter than three letters are left alone, so initials do not match
 * everything. Matching too much only hides more; it never reveals.
 */
export function nameVariants(key: string): string[] {
	const local = key.includes("@") ? key.slice(0, key.indexOf("@")) : key;
	const parts = local.split(/[._\-+\s]+/).filter((part) => part.length >= 3 && !/^\d+$/.test(part));
	const variants = new Set<string>([local, parts.join(" "), ...parts]);
	variants.delete(key);
	return Array.from(variants).filter((v) => v.length >= 3).map((v) => v.toLowerCase());
}

/**
 * The spellings a roster entry is matched under: the name itself and, for a
 * person known by a handle or email, the handle and the name it spells
 * ("ana.lima@acme.test" → "ana.lima", "ana lima"). Single first or last
 * names are not taken from the roster: across a whole organisation they
 * would hide ordinary words ("Mark", "Will"). They are still hidden for the
 * people an alert or tool result names directly (nameVariants).
 */
export function rosterSpellings(type: SubjectType, key: string): string[] {
	const out = new Set<string>([key.toLowerCase()]);
	if (type === "person") {
		const local = key.includes("@") ? key.slice(0, key.indexOf("@")) : key;
		const parts = local.split(/[._\-+\s]+/).filter((part) => part.length >= 2 && !/^\d+$/.test(part));
		out.add(local.toLowerCase());
		if (parts.length >= 2) out.add(parts.join(" ").toLowerCase());
	}
	return Array.from(out).filter((v) => v.length >= 3);
}

/** At most this many spellings are learned from the tenant's roster in one run. */
export const MAX_ROSTER_SPELLINGS = 8_000;

/**
 * One run's aliases. Stable within the run: the same person is the same
 * alias every time they appear, in alert attributes, tool results and text.
 */
export class Pseudonymiser {
	private readonly byKey = new Map<string, Subject>();
	private readonly aliases = new Set<string>();
	/** Other spellings of a person's name, from their handle or email, that text may use instead. */
	private readonly variants = new Map<string, string>();
	private readonly counters: Record<SubjectType, number> = { person: 0, machine: 0 };
	/** People and machines the tenant is known to have, by lower-cased spelling; aliased only when they appear. */
	private readonly roster = new Map<string, { type: SubjectType; key: string }>();
	/** The pattern text() matches names with; cleared whenever the run learns a name. */
	private pattern: RegExp | null = null;
	/** Fields dropped because they held content or credentials: for the run's input summary. */
	dropped = 0;

	constructor(readonly enabled: boolean = true) {}

	/** The alias for a person or machine (the value itself when pseudonymisation is off). */
	alias(type: SubjectType, raw: string): string {
		const key = raw.trim();
		if (!key) return key;
		// Already an alias (a value scrubbed twice): keep it, never alias the alias.
		if (this.aliases.has(key)) return key;
		const id = `${type}\u0000${key.toLowerCase()}`;
		const known = this.byKey.get(id);
		if (known) return known.alias;
		// The same person under another spelling (their email, after their
		// handle, or the other way round) keeps one alias.
		const local = type === "person" && key.includes("@") ? key.slice(0, key.indexOf("@")).toLowerCase() : null;
		// Only handles and emails are joined this way, never a bare first name.
		const same =
			this.enabled && type === "person"
				? local
					? this.byKey.get(`person\u0000${local}`)?.alias ?? this.variants.get(local)
					: /[._]/.test(key)
						? this.variants.get(key.toLowerCase())
						: undefined
				: undefined;
		const alias = same ?? (this.enabled ? `${type}-${++this.counters[type]}` : key);
		this.byKey.set(id, { alias, type, key });
		this.pattern = null;
		if (this.enabled) {
			this.aliases.add(alias);
			if (type === "person") for (const variant of nameVariants(key)) if (!this.variants.has(variant)) this.variants.set(variant, alias);
		}
		return alias;
	}

	/**
	 * Teaches the run who the tenant's people and machines are, so a name in
	 * free text (an alert title, a body, a tool result) is aliased even when
	 * nothing else in the run names that person. Nobody is given an alias
	 * until they appear. Bounded by MAX_ROSTER_SPELLINGS.
	 */
	learn(type: SubjectType, raw: string, otherSpellings: string[] = []): void {
		const key = raw.trim();
		if (!this.enabled || key.length < 3) return;
		for (const spelling of [...rosterSpellings(type, key), ...otherSpellings.map((s) => s.trim().toLowerCase()).filter((s) => s.length >= 3)]) {
			if (this.roster.size >= MAX_ROSTER_SPELLINGS) return;
			if (!this.roster.has(spelling)) {
				this.roster.set(spelling, { type, key });
				this.pattern = null;
			}
		}
	}

	/** Every spelling text may name someone by, longest first, in one pattern; rebuilt when the run learns more. */
	private namePattern(): RegExp | null {
		if (this.pattern) return this.pattern;
		const names = new Set<string>();
		for (const s of Array.from(this.byKey.values())) if (s.key.length >= 3 && s.key !== s.alias) names.add(s.key.toLowerCase());
		for (const v of Array.from(this.variants.keys())) names.add(v);
		for (const r of Array.from(this.roster.keys())) names.add(r);
		if (!names.size) return null;
		const sorted = Array.from(names).sort((a, b) => b.length - a.length).map(escapeRegExp);
		this.pattern = new RegExp(`(^|[^\\p{L}\\p{N}])(${sorted.join("|")})(?=$|[^\\p{L}\\p{N}])`, "giu");
		return this.pattern;
	}

	/** The alias a spelling stands for: a subject of this run first, then its other spellings, then the roster. */
	private aliasOf(spelling: string): string | null {
		const lower = spelling.toLowerCase();
		for (const s of Array.from(this.byKey.values())) if (s.key !== s.alias && s.key.toLowerCase() === lower) return s.alias;
		const variant = this.variants.get(lower);
		if (variant) return variant;
		const entry = this.roster.get(lower);
		return entry ? this.alias(entry.type, entry.key) : null;
	}

	/**
	 * Free text with every known person and machine, and every email address,
	 * replaced by its alias: this run's subjects, the other spellings of their
	 * names, and the tenant's roster, in one pass, longest first, so "Bo Chen"
	 * goes before "Chen"; whole words only, case-insensitive.
	 */
	text(raw: string): string {
		if (!raw) return raw;
		const out = raw.replace(EMAIL, (email) => this.alias("person", email));
		if (!this.enabled) return out;
		const pattern = this.namePattern();
		if (!pattern) return out;
		return out.replace(pattern, (match, before: string, name: string) => {
			const alias = this.aliasOf(name);
			return alias ? `${before}${alias}` : match;
		});
	}

	subjects(): Subject[] {
		return Array.from(this.byKey.values());
	}
}

export type ScrubOptions = {
	/** What a "label" field is when the caller knows (a spend breakdown by user or machine). */
	labelType?: SubjectType;
};

/**
 * A value made safe for the model: content and credentials dropped, people
 * and machines aliased, strings clipped and credential shapes redacted,
 * arrays and objects bounded.
 */
export function scrub(value: unknown, p: Pseudonymiser, options: ScrubOptions = {}, depth = 0): unknown {
	if (value === null || value === undefined) return value ?? null;
	if (typeof value === "number") return Number.isFinite(value) ? value : null;
	if (typeof value === "boolean") return value;
	if (value instanceof Date) return value.toISOString();
	if (typeof value === "string") return redactSecrets(clip(p.text(value), MAX_STRING));
	if (depth >= MAX_DEPTH) return "[…]";
	if (Array.isArray(value)) return value.slice(0, MAX_ARRAY).map((item) => scrub(item, p, options, depth + 1));
	if (typeof value === "object") {
		const out: Record<string, unknown> = {};
		const record = value as Record<string, unknown>;
		const subjectKind = typeof record.subjectType === "string" ? record.subjectType : undefined;
		for (const [key, raw] of Object.entries(record)) {
			if (Object.keys(out).length >= MAX_KEYS) break;
			if (ADDRESS_KEY.test(key) || (key === "subject" && subjectKind && DROPPED_SUBJECT_TYPES.has(subjectKind))) {
				p.dropped += 1;
				continue;
			}
			if (key === "subject" && (subjectKind === "person" || subjectKind === "machine") && typeof raw === "string") {
				out[p.text(key)] = p.alias(subjectKind, raw);
				continue;
			}
			if (SECRET_KEY.test(key)) {
				p.dropped += 1;
				continue;
			}
			if (CONTENT_KEY.test(key) && typeof raw !== "number") {
				p.dropped += 1;
				continue;
			}
			// A key can be a name too (a breakdown keyed by person).
			const outKey = p.text(key);
			const subjectType: SubjectType | undefined = PERSON_KEY.test(key)
				? "person"
				: MACHINE_KEY.test(key)
					? "machine"
					: key === "label" && options.labelType
						? options.labelType
						: undefined;
			if (subjectType && typeof raw === "string") {
				out[outKey] = p.alias(subjectType, raw);
			} else if (subjectType && Array.isArray(raw)) {
				out[outKey] = raw.slice(0, MAX_ARRAY).map((v) => (typeof v === "string" ? p.alias(subjectType, v) : scrub(v, p, options, depth + 1)));
			} else {
				out[outKey] = scrub(raw, p, options, depth + 1);
			}
		}
		return out;
	}
	return null;
}

/**
 * Text the model wrote, with aliases turned back into names: for a viewer
 * allowed to see people, at render time. The stored text is never changed.
 */
export function revealText(text: string, subjects: Subject[]): string {
	if (!text) return text;
	const aliased = subjects.filter((s) => s.alias !== s.key).sort((a, b) => b.alias.length - a.alias.length);
	let out = text;
	for (const subject of aliased) {
		out = out.replace(new RegExp(`\\b${escapeRegExp(subject.alias)}\\b`, "g"), subject.key);
	}
	return out;
}

/** Subjects as stored: only well-formed entries survive a read. */
export function parseSubjects(raw: unknown): Subject[] {
	if (!Array.isArray(raw)) return [];
	return raw.flatMap((entry) => {
		const s = entry as Partial<Subject>;
		if (!s || typeof s.alias !== "string" || typeof s.key !== "string") return [];
		if (s.type !== "person" && s.type !== "machine") return [];
		return [{ alias: s.alias, type: s.type, key: s.key }];
	});
}
