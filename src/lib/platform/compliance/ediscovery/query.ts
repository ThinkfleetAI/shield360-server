// SHIELD: eDiscovery — the keyword query a reviewer types, and what it becomes
// in ClickHouse.
//
//   contract                     the word, anywhere in the record
//   "source code"                the phrase, exactly
//   acme AND (merger OR deal)    both sides; either side; grouped
//   invoice NOT draft            NOT (or a leading -) excludes
//   acme deal                    words next to each other mean AND
//
// Matching is case-insensitive and on the held record as it was preserved
// (the whole row, as JSON), so a word matches inside a longer one: "contract"
// finds "contractor". A held record keeps content (a prompt, a response) only
// where the organisation chose to store it; elsewhere it is searched on what
// was kept — names, tools, sites, actions and masked tokens.
//
// Pure and client-safe. The compiled SQL names its values as ClickHouse
// parameters ({q0:String}); no part of what was typed is ever written into
// the query text.

export type QueryNode =
	| { kind: "term"; value: string; phrase: boolean }
	| { kind: "and" | "or"; children: QueryNode[] }
	| { kind: "not"; child: QueryNode };

export const QUERY_MAX_LENGTH = 1000;
export const QUERY_MAX_TERMS = 32;
export const QUERY_MAX_TERM_LENGTH = 200;
const MAX_DEPTH = 8;

type Token = { type: "word" | "phrase" | "and" | "or" | "not" | "open" | "close"; value: string };

export class QueryError extends Error {
	constructor(public readonly code: "too_long" | "too_many_terms" | "term_too_long" | "unbalanced" | "dangling_operator" | "too_deep" | "empty_phrase") {
		super(code);
	}
}

function tokenize(text: string): Token[] {
	const tokens: Token[] = [];
	let i = 0;
	while (i < text.length) {
		const c = text[i];
		if (/\s/.test(c)) {
			i++;
			continue;
		}
		if (c === "(" || c === ")") {
			tokens.push({ type: c === "(" ? "open" : "close", value: c });
			i++;
			continue;
		}
		if (c === '"') {
			const end = text.indexOf('"', i + 1);
			if (end < 0) throw new QueryError("unbalanced");
			const phrase = text.slice(i + 1, end).replace(/\s+/g, " ").trim();
			if (!phrase) throw new QueryError("empty_phrase");
			tokens.push({ type: "phrase", value: phrase });
			i = end + 1;
			continue;
		}
		if (c === "-" && i + 1 < text.length && !/\s/.test(text[i + 1]) && (i === 0 || /[\s(]/.test(text[i - 1]))) {
			tokens.push({ type: "not", value: "-" });
			i++;
			continue;
		}
		let j = i;
		while (j < text.length && !/[\s()"]/.test(text[j])) j++;
		const word = text.slice(i, j);
		if (word === "AND" || word === "&&") tokens.push({ type: "and", value: word });
		else if (word === "OR" || word === "||") tokens.push({ type: "or", value: word });
		else if (word === "NOT") tokens.push({ type: "not", value: word });
		else tokens.push({ type: "word", value: word });
		i = j;
	}
	return tokens;
}

/** The query as a tree, or null when it is empty. Throws QueryError when it cannot be read. */
export function parseQuery(text: string): QueryNode | null {
	const source = (text || "").trim();
	if (!source) return null;
	if (source.length > QUERY_MAX_LENGTH) throw new QueryError("too_long");
	const tokens = tokenize(source);
	let pos = 0;
	let terms = 0;
	const peek = () => tokens[pos];

	const primary = (depth: number): QueryNode => {
		if (depth > MAX_DEPTH) throw new QueryError("too_deep");
		const t = tokens[pos];
		if (!t) throw new QueryError("dangling_operator");
		if (t.type === "open") {
			pos++;
			const inner = or(depth + 1);
			if (peek()?.type !== "close") throw new QueryError("unbalanced");
			pos++;
			return inner;
		}
		if (t.type === "word" || t.type === "phrase") {
			pos++;
			if (t.value.length > QUERY_MAX_TERM_LENGTH) throw new QueryError("term_too_long");
			if (++terms > QUERY_MAX_TERMS) throw new QueryError("too_many_terms");
			return { kind: "term", value: t.value, phrase: t.type === "phrase" };
		}
		if (t.type === "close") throw new QueryError("unbalanced");
		throw new QueryError("dangling_operator");
	};
	const not = (depth: number): QueryNode => {
		if (peek()?.type === "not") {
			pos++;
			return { kind: "not", child: not(depth + 1) };
		}
		return primary(depth);
	};
	const and = (depth: number): QueryNode => {
		const children = [not(depth)];
		for (;;) {
			const t = peek();
			if (!t || t.type === "or" || t.type === "close") break;
			if (t.type === "and") {
				pos++;
				if (!peek()) throw new QueryError("dangling_operator");
			}
			children.push(not(depth));
		}
		return children.length === 1 ? children[0] : { kind: "and", children };
	};
	const or = (depth: number): QueryNode => {
		const children = [and(depth)];
		while (peek()?.type === "or") {
			pos++;
			children.push(and(depth));
		}
		return children.length === 1 ? children[0] : { kind: "or", children };
	};

	const tree = or(0);
	if (pos < tokens.length) throw new QueryError(tokens[pos].type === "close" ? "unbalanced" : "dangling_operator");
	return tree;
}

/** Every term of a query, for highlighting a hit. */
export function queryTerms(node: QueryNode | null, out: string[] = []): string[] {
	if (!node) return out;
	if (node.kind === "term") out.push(node.value);
	else if (node.kind === "not") return out; // An excluded word is never in a hit.
	else node.children.forEach((c) => queryTerms(c, out));
	return out;
}

/**
 * The text of a term as it appears in a preserved record. Records are kept
 * as JSON, so a quote or a backslash in a value is escaped there, and
 * ClickHouse writes "/" as "\/" — a term is searched in both spellings when
 * it has a slash.
 */
export function jsonSpellings(term: string): string[] {
	const escaped = JSON.stringify(term).slice(1, -1);
	const spellings = [escaped];
	if (escaped.includes("/")) spellings.push(escaped.replace(/\//g, "\\/"));
	return spellings;
}

/**
 * The query as a ClickHouse boolean expression over `column`, with its
 * values as parameters. Parameter names start with `prefix`.
 */
export function compileQuery(node: QueryNode, column: string, prefix = "q"): { sql: string; params: Record<string, string> } {
	const params: Record<string, string> = {};
	let n = 0;
	const walk = (q: QueryNode): string => {
		if (q.kind === "term") {
			const parts = jsonSpellings(q.value).map((spelling) => {
				const name = `${prefix}${n++}`;
				params[name] = spelling;
				return `positionCaseInsensitiveUTF8(${column}, {${name}:String}) > 0`;
			});
			return parts.length === 1 ? parts[0] : `(${parts.join(" OR ")})`;
		}
		if (q.kind === "not") return `NOT (${walk(q.child)})`;
		return `(${q.children.map(walk).join(q.kind === "and" ? " AND " : " OR ")})`;
	};
	return { sql: walk(node), params };
}

/** Whether a record's text satisfies a query (for highlighting and tests; the search itself runs in ClickHouse). */
export function matchesQuery(node: QueryNode | null, text: string): boolean {
	if (!node) return true;
	const lower = text.toLowerCase();
	const walk = (q: QueryNode): boolean => {
		if (q.kind === "term") return jsonSpellings(q.value).some((s) => lower.includes(s.toLowerCase()));
		if (q.kind === "not") return !walk(q.child);
		return q.kind === "and" ? q.children.every(walk) : q.children.some(walk);
	};
	return walk(node);
}
