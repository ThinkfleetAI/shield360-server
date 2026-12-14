import { createHash } from "crypto";

// SHIELD: AI Defense — log patterns in real time: template mining.
//
// The bounded read (read.ts) already groups the window's lines by a masked
// pattern (numbers, ids, emails, quoted text and query strings replaced in
// ClickHouse, observability.ts LOG_PATTERN_SQL). That leaves lines that differ
// only in a word, a name or a path segment as separate patterns. This merges
// them the way Drain does (He et al., 2017): patterns of the same length whose
// first tokens agree join the closest template when enough of their tokens
// match, and the tokens that differ become <*>.
//
// Pure: no reads. At most a few hundred patterns go in per run, so the
// quadratic step inside a group is cheap.

export const WILDCARD = "<*>";
export const DEFAULT_SIMILARITY = 0.5;
/** Leading tokens that must agree before two patterns are compared (Drain's tree depth). */
export const PREFIX_TOKENS = 1;
export const MAX_TEMPLATE_CHARS = 500;
export const MAX_TOKENS = 80;

export type PatternRow = {
	pattern: string;
	count: number;
	levels: string[];
	services: string[];
	firstSeen: Date;
	lastSeen: Date;
};

export type MinedTemplate = {
	hash: string;
	template: string;
	count: number;
	levels: string[];
	services: string[];
	firstSeen: Date;
	lastSeen: Date;
	/** How many masked patterns were merged into it. */
	members: number;
};

const PLACEHOLDER = /^(<n>|<uuid>|<email>|<hex>|"…"|\?…|<\*>|<num>|<id>)$/;
const HAS_DIGIT = /\d/;

/** A token that varies between lines: a placeholder, or anything with a digit in it. */
export const isVariable = (token: string) => PLACEHOLDER.test(token) || HAS_DIGIT.test(token);

export function tokenize(pattern: string): string[] {
	return pattern
		.slice(0, MAX_TEMPLATE_CHARS)
		.trim()
		.split(/\s+/)
		.filter(Boolean)
		.slice(0, MAX_TOKENS)
		.map((t) => (isVariable(t) ? WILDCARD : t));
}

/** The share of positions where the tokens agree; a wildcard in the template agrees with anything. */
export function similarity(template: string[], tokens: string[]): number {
	if (template.length !== tokens.length || !tokens.length) return 0;
	let same = 0;
	for (let i = 0; i < tokens.length; i++) if (template[i] === tokens[i] || template[i] === WILDCARD) same++;
	return same / tokens.length;
}

/** A template's stable id: the same text gives the same hash in every environment. */
export const templateHash = (template: string) => createHash("sha256").update(template).digest("hex").slice(0, 32);

/** A template already known in the environment keeps its text (and hash): it takes only lines it fully covers. */
type Cluster = { tokens: string[]; rows: PatternRow[]; fixed?: boolean };

const union = (a: string[], b: string[], max: number) => Array.from(new Set([...a, ...b])).slice(0, max);

const groupKey = (tokens: string[]) => `${tokens.length}\u0000${tokens.slice(0, PREFIX_TOKENS).join("\u0000")}`;

/**
 * Patterns merged into templates, most frequent first. `known` are the
 * environment's stored templates: a pattern they fully cover counts on them,
 * so a template does not change its hash (and look new) from one run to the next.
 */
export function mineTemplates(rows: PatternRow[], threshold = DEFAULT_SIMILARITY, known: string[] = []): MinedTemplate[] {
	const groups = new Map<string, Cluster[]>();
	// Known templates whose first token is itself a wildcard are checked against every pattern of their length.
	const wild = new Map<number, Cluster[]>();
	for (const template of known) {
		const tokens = template.split(" ").filter(Boolean);
		if (!tokens.length) continue;
		const cluster: Cluster = { tokens, rows: [], fixed: true };
		if (tokens[0] === WILDCARD) wild.set(tokens.length, [...(wild.get(tokens.length) ?? []), cluster]);
		else groups.set(groupKey(tokens), [...(groups.get(groupKey(tokens)) ?? []), cluster]);
	}
	for (const row of rows) {
		const tokens = tokenize(row.pattern);
		if (!tokens.length) continue;
		const key = groupKey(tokens);
		const clusters = groups.get(key) ?? [];
		let best: Cluster | null = null;
		let bestScore = 0;
		for (const c of [...clusters, ...(tokens[0] === WILDCARD ? [] : wild.get(tokens.length) ?? [])]) {
			const score = similarity(c.tokens, tokens);
			if (c.fixed && score === 1) {
				best = c;
				bestScore = 2;
				break;
			}
			if (!c.fixed && score > bestScore) {
				best = c;
				bestScore = score;
			}
		}
		if (best && best.fixed) {
			best.rows.push(row);
		} else if (best && bestScore >= threshold) {
			best.tokens = best.tokens.map((t, i) => (t === tokens[i] ? t : WILDCARD));
			best.rows.push(row);
		} else {
			clusters.push({ tokens, rows: [row] });
		}
		groups.set(key, clusters);
	}
	const out: MinedTemplate[] = [];
	for (const clusters of [...Array.from(groups.values()), ...Array.from(wild.values())]) {
		for (const c of clusters) {
			if (!c.rows.length) continue;
			const template = c.tokens.join(" ").slice(0, MAX_TEMPLATE_CHARS);
			let count = 0;
			let levels: string[] = [];
			let services: string[] = [];
			let firstSeen = c.rows[0].firstSeen;
			let lastSeen = c.rows[0].lastSeen;
			for (const r of c.rows) {
				count += r.count;
				levels = union(levels, r.levels, 6);
				services = union(services, r.services, 5);
				if (r.firstSeen < firstSeen) firstSeen = r.firstSeen;
				if (r.lastSeen > lastSeen) lastSeen = r.lastSeen;
			}
			out.push({ hash: templateHash(template), template, count, levels, services, firstSeen, lastSeen, members: c.rows.length });
		}
	}
	return out.sort((a, b) => b.count - a.count);
}
