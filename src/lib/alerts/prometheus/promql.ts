// SHIELD: alerts as code — a reader for the small part of PromQL that
// Prometheus alert rules use to say "this number crossed that threshold".
//
// This is not a PromQL engine and never evaluates anything. It turns an
// expression into a tree so lib/alerts/prometheus/map.ts can recognise the
// few shapes Shield360 can honestly evaluate (span-metric error ratios,
// counts and latency, host metric thresholds). Anything outside the grammar
// below is refused with the feature it used, never guessed at.
//
//   expr     := term (cmp ['bool'] term)?        cmp: > >= < <= == !=
//   term     := factor (('+'|'-') factor)*
//   factor   := primary (('*'|'/') primary)*
//   primary  := number | '(' expr ')' | aggregation | call | selector
//   selector := metric ['{' matchers '}'] ['[' duration ']']
//
// Input is bounded (length, tokens, nesting), so a hostile expression costs
// little to refuse.

export const PROMQL_MAX_LENGTH = 2_000;
const MAX_TOKENS = 400;
const MAX_DEPTH = 24;

export type Matcher = { label: string; op: "=" | "!=" | "=~" | "!~"; value: string };

export type PromNode =
	| { t: "num"; v: number }
	| { t: "sel"; metric: string; matchers: Matcher[]; range: number | null }
	| { t: "agg"; op: string; by: string[] | null; without: boolean; args: PromNode[] }
	| { t: "call"; fn: string; args: PromNode[] }
	| { t: "bin"; op: string; lhs: PromNode; rhs: PromNode };

/**
 * Why an expression was refused. `feature` names a PromQL feature Shield360
 * does not map (offset, vector matching, subqueries…); `unreadable` is input
 * that is not PromQL at all, or is longer than the reader accepts.
 */
export class PromQlError extends Error {
	constructor(
		readonly code: "unreadable" | "feature",
		readonly detail = ""
	) {
		super(code === "feature" ? `unsupported: ${detail}` : "unreadable");
	}
}

export const AGGREGATIONS = new Set(["sum", "avg", "min", "max", "count", "group", "stddev", "stdvar", "topk", "bottomk", "quantile", "count_values", "limitk", "limit_ratio"]);
const CMP = new Set([">", ">=", "<", "<=", "==", "!="]);
const SET_OPS = new Set(["and", "or", "unless"]);
const VECTOR_MATCHING = new Set(["on", "ignoring", "group_left", "group_right"]);

type Tok = { k: "id" | "num" | "str" | "dur" | "p"; v: string };

const DURATION_UNITS: Record<string, number> = { ms: 0.001, s: 1, m: 60, h: 3_600, d: 86_400, w: 604_800, y: 31_536_000 };
const DURATION = /^(?:\d+(?:ms|s|m|h|d|w|y))+$/;

/** A Prometheus duration ("5m", "1h30m") in seconds, or null. */
export function parseDuration(text: unknown): number | null {
	if (typeof text !== "string" || text.length > 32 || !DURATION.test(text)) return null;
	let total = 0;
	for (const [, n, unit] of Array.from(text.matchAll(/(\d+)(ms|s|m|h|d|w|y)/g))) total += Number(n) * DURATION_UNITS[unit];
	return Number.isFinite(total) ? total : null;
}

/** Seconds as the shortest whole Prometheus duration: 300 → "5m", 90 → "90s". */
export function formatDuration(seconds: number): string {
	const s = Math.round(seconds);
	if (s > 0 && s % 3_600 === 0) return `${s / 3_600}h`;
	if (s > 0 && s % 60 === 0) return `${s / 60}m`;
	return `${s}s`;
}

const STRING_ESCAPES: Record<string, string> = { "\\": "\\", '"': '"', "'": "'", n: "\n", t: "\t", r: "\r" };

function tokenize(src: string): Tok[] {
	const out: Tok[] = [];
	let i = 0;
	while (i < src.length) {
		if (out.length > MAX_TOKENS) throw new PromQlError("unreadable");
		const c = src[i];
		if (/\s/.test(c)) {
			i++;
			continue;
		}
		if (c === "#") {
			while (i < src.length && src[i] !== "\n") i++;
			continue;
		}
		if (/[A-Za-z_:]/.test(c)) {
			let j = i + 1;
			while (j < src.length && /[A-Za-z0-9_:]/.test(src[j])) j++;
			out.push({ k: "id", v: src.slice(i, j) });
			i = j;
			continue;
		}
		if (/[0-9.]/.test(c)) {
			const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i, i + 40));
			if (!m) throw new PromQlError("unreadable");
			// A duration outside brackets ("offset 5m") reads as a number then an identifier; the parser refuses it.
			out.push({ k: "num", v: m[0] });
			i += m[0].length;
			continue;
		}
		if (c === '"' || c === "'" || c === "`") {
			let j = i + 1;
			let value = "";
			for (;;) {
				if (j >= src.length) throw new PromQlError("unreadable");
				const d = src[j];
				if (d === c) break;
				if (d === "\\" && c !== "`") {
					const e = STRING_ESCAPES[src[j + 1]];
					if (e === undefined) throw new PromQlError("unreadable");
					value += e;
					j += 2;
					continue;
				}
				value += d;
				j++;
			}
			out.push({ k: "str", v: value });
			i = j + 1;
			continue;
		}
		if (c === "[") {
			const end = src.indexOf("]", i);
			if (end < 0) throw new PromQlError("unreadable");
			const inner = src.slice(i + 1, end).trim();
			if (inner.includes(":")) throw new PromQlError("feature", "subquery");
			out.push({ k: "dur", v: inner });
			i = end + 1;
			continue;
		}
		const two = src.slice(i, i + 2);
		if (["!=", "=~", "!~", ">=", "<=", "=="].includes(two)) {
			out.push({ k: "p", v: two });
			i += 2;
			continue;
		}
		if ("(){},=<>+-*/%^@".includes(c)) {
			out.push({ k: "p", v: c });
			i++;
			continue;
		}
		throw new PromQlError("unreadable");
	}
	return out;
}

class Parser {
	private i = 0;
	private depth = 0;
	constructor(private readonly toks: Tok[]) {}

	private peek(): Tok | undefined {
		return this.toks[this.i];
	}
	private next(): Tok {
		const t = this.toks[this.i++];
		if (!t) throw new PromQlError("unreadable");
		return t;
	}
	private isP(v: string): boolean {
		const t = this.peek();
		return !!t && t.k === "p" && t.v === v;
	}
	private expectP(v: string) {
		const t = this.next();
		if (t.k !== "p" || t.v !== v) throw new PromQlError("unreadable");
	}

	parse(): PromNode {
		const node = this.expr();
		if (this.i !== this.toks.length) {
			const t = this.peek()!;
			if (t.k === "id" && SET_OPS.has(t.v)) throw new PromQlError("feature", t.v);
			if (t.k === "id" && (t.v === "offset" || t.v === "@")) throw new PromQlError("feature", "offset");
			if (t.k === "p" && t.v === "@") throw new PromQlError("feature", "@");
			throw new PromQlError("unreadable");
		}
		return node;
	}

	private enter() {
		if (++this.depth > MAX_DEPTH) throw new PromQlError("unreadable");
	}

	/** After a binary operator: refuse `bool` and vector matching, which change what the operator means. */
	private modifiers() {
		const t = this.peek();
		if (t?.k === "id" && t.v === "bool") throw new PromQlError("feature", "bool");
		if (t?.k === "id" && VECTOR_MATCHING.has(t.v)) throw new PromQlError("feature", t.v);
	}

	private expr(): PromNode {
		this.enter();
		const lhs = this.term();
		const t = this.peek();
		let node = lhs;
		if (t?.k === "p" && CMP.has(t.v)) {
			this.i++;
			this.modifiers();
			node = { t: "bin", op: t.v, lhs, rhs: this.term() };
		} else if (t?.k === "id" && SET_OPS.has(t.v)) throw new PromQlError("feature", t.v);
		this.depth--;
		return node;
	}

	private term(): PromNode {
		let node = this.factor();
		while (this.isP("+") || this.isP("-")) {
			const op = this.next().v;
			this.modifiers();
			node = { t: "bin", op, lhs: node, rhs: this.factor() };
		}
		return node;
	}

	private factor(): PromNode {
		let node = this.primary();
		for (;;) {
			if (this.isP("%") || this.isP("^")) throw new PromQlError("feature", this.next().v);
			if (!this.isP("*") && !this.isP("/")) break;
			const op = this.next().v;
			this.modifiers();
			node = { t: "bin", op, lhs: node, rhs: this.primary() };
		}
		return node;
	}

	private labelList(): string[] {
		this.expectP("(");
		const labels: string[] = [];
		while (!this.isP(")")) {
			const t = this.next();
			if (t.k !== "id") throw new PromQlError("unreadable");
			labels.push(t.v);
			if (!this.isP(")")) this.expectP(",");
		}
		this.expectP(")");
		return labels;
	}

	private args(): PromNode[] {
		this.expectP("(");
		const args: PromNode[] = [];
		while (!this.isP(")")) {
			const t = this.peek();
			args.push(t?.k === "str" ? (this.next(), { t: "num", v: NaN }) : this.expr());
			if (!this.isP(")")) this.expectP(",");
		}
		this.expectP(")");
		return args;
	}

	private primary(): PromNode {
		this.enter();
		const t = this.next();
		let node: PromNode;
		if (t.k === "num") {
			const v = Number(t.v);
			if (!Number.isFinite(v)) throw new PromQlError("unreadable");
			node = { t: "num", v };
		} else if (t.k === "p" && t.v === "(") {
			node = this.expr();
			this.expectP(")");
		} else if (t.k === "p" && (t.v === "-" || t.v === "+")) {
			throw new PromQlError("feature", "unary");
		} else if (t.k === "p" && t.v === "{") {
			throw new PromQlError("feature", "selector without a metric name");
		} else if (t.k === "id" && AGGREGATIONS.has(t.v) && (this.isP("(") || this.peek()?.v === "by" || this.peek()?.v === "without")) {
			let by: string[] | null = null;
			let without = false;
			const mod = () => {
				const m = this.peek();
				if (m?.k === "id" && (m.v === "by" || m.v === "without")) {
					this.i++;
					without = m.v === "without";
					by = this.labelList();
				}
			};
			mod();
			const args = this.args();
			if (by === null) mod();
			node = { t: "agg", op: t.v, by, without, args };
		} else if (t.k === "id" && this.isP("(")) {
			node = { t: "call", fn: t.v, args: this.args() };
		} else if (t.k === "id") {
			const matchers: Matcher[] = [];
			if (this.isP("{")) {
				this.i++;
				while (!this.isP("}")) {
					const label = this.next();
					const op = this.next();
					const value = this.next();
					if (label.k !== "id" || op.k !== "p" || !["=", "!=", "=~", "!~"].includes(op.v) || value.k !== "str") throw new PromQlError("unreadable");
					matchers.push({ label: label.v, op: op.v as Matcher["op"], value: value.v });
					if (!this.isP("}")) this.expectP(",");
				}
				this.expectP("}");
			}
			let range: number | null = null;
			if (this.peek()?.k === "dur") {
				range = parseDuration(this.next().v);
				if (range === null) throw new PromQlError("unreadable");
			}
			const after = this.peek();
			if ((after?.k === "id" && after.v === "offset") || (after?.k === "p" && after.v === "@")) throw new PromQlError("feature", after.v === "@" ? "@" : "offset");
			node = { t: "sel", metric: t.v, matchers, range };
		} else {
			throw new PromQlError("unreadable");
		}
		this.depth--;
		return node;
	}
}

/** The expression as a tree; throws PromQlError when it is not in the grammar above. */
export function parsePromQl(expr: string): PromNode {
	if (typeof expr !== "string" || !expr.trim() || expr.length > PROMQL_MAX_LENGTH) throw new PromQlError("unreadable");
	return new Parser(tokenize(expr)).parse();
}

const REGEX_META = new Set(Array.from(".+*?()[]{}|^$\\"));

/**
 * The values of a regex that is only a list of literal alternatives
 * ("a|b|api\\.v1"), or null when it uses any real regex feature. Prometheus
 * anchors label regexes, so such a list matches exactly those values.
 */
export function regexAlternatives(regex: string): string[] | null {
	const values: string[] = [];
	let current = "";
	for (let i = 0; i < regex.length; i++) {
		const c = regex[i];
		if (c === "\\") {
			const n = regex[i + 1];
			if (n === undefined || !REGEX_META.has(n)) return null;
			current += n;
			i++;
		} else if (c === "|") {
			if (!current) return null;
			values.push(current);
			current = "";
		} else if (REGEX_META.has(c)) {
			return null;
		} else current += c;
	}
	if (!current) return null;
	values.push(current);
	return values;
}

/** A value as a regex that matches only itself. */
export const regexEscape = (value: string) => Array.from(value, (c) => (REGEX_META.has(c) ? `\\${c}` : c)).join("");

/** A value as a double-quoted PromQL string. */
export const promString = (value: string) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t")}"`;
