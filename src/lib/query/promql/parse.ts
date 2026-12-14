import { parser } from "@prometheus-io/lezer-promql";
import getMessage from "@/constants/messages";
import { parseDuration } from "@/lib/alerts/prometheus/promql";
import { parseError, unsupported } from "@/lib/query/errors";
import { AGG_OPS, isInstantFunction, isRangeFunction, type AggOp, type BinOp, type Expr, type MatchOp, type Matcher } from "./ast";

// SHIELD: query engine — PromQL text to the engine's tree.
//
// The grammar is Prometheus' own (@prometheus-io/lezer-promql, Apache-2.0), so
// every valid PromQL expression parses and every feature has its proper name.
// This walk then keeps the subset the engine evaluates (ast.ts) and refuses
// the rest by name: a subquery, `@`, vector
// matching with group_left, a function the engine does not have. Nothing is
// approximated or dropped silently.
//
// Input is bounded (length, depth, selectors) so a hostile expression costs
// little to refuse.

export const PROMQL_MAX_LENGTH = 4_000;
const MAX_DEPTH = 32;
export const MAX_SELECTORS = 12;

type Node = ReturnType<typeof parser.parse>["topNode"];

function kids(node: Node): Node[] {
	const out: Node[] = [];
	for (let child = node.firstChild; child; child = child.nextSibling) {
		if (child.name !== "LineComment") out.push(child);
	}
	return out;
}

const FEATURE_OF: Record<string, string> = {
	SubqueryExpr: "subqueries",
	StepInvariantExpr: "the @ modifier",
	AnchoredExpr: "anchored selectors",
	SmoothedExpr: "smoothed selectors",
	FillModifier: "fill modifiers",
	DurationExpr: "duration arithmetic",
};

const BIN_OPS: Record<string, BinOp> = {
	Add: "+",
	Sub: "-",
	Mul: "*",
	Div: "/",
	Mod: "%",
	Pow: "^",
	Eql: "==",
	Neq: "!=",
	Gtr: ">",
	Lss: "<",
	Gte: ">=",
	Lte: "<=",
};

const SET_OPS: Record<string, string> = { And: "and", Or: "or", Unless: "unless", Atan2: "atan2" };

const MATCH_OPS: Record<string, MatchOp> = { EqlSingle: "=", Neq: "!=", EqlRegex: "=~", NeqRegex: "!~" };

/** A PromQL string literal's value: "…" and '…' with Go escapes, `…` raw. */
export function unquote(text: string): string {
	if (text.length < 2) throw parseError(getMessage().QUERY_PARSE_STRING);
	const quote = text[0];
	const body = text.slice(1, -1);
	if (quote === "`") return body;
	let out = "";
	for (let i = 0; i < body.length; i++) {
		const c = body[i];
		if (c !== "\\") {
			out += c;
			continue;
		}
		const next = body[++i];
		const simple: Record<string, string> = { n: "\n", t: "\t", r: "\r", "\\": "\\", '"': '"', "'": "'", a: "\x07", b: "\b", f: "\f", v: "\v" };
		if (next in simple) {
			out += simple[next];
			continue;
		}
		if (next === "x" || next === "u" || next === "U") {
			const len = next === "x" ? 2 : next === "u" ? 4 : 8;
			const hex = body.slice(i + 1, i + 1 + len);
			if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== len) throw parseError(getMessage().QUERY_PARSE_STRING);
			out += String.fromCodePoint(parseInt(hex, 16));
			i += len;
			continue;
		}
		throw parseError(getMessage().QUERY_PARSE_STRING);
	}
	return out;
}

/** A duration literal ("5m", "1h30m", or seconds as a number) in seconds. */
export function durationSeconds(text: string): number {
	const trimmed = text.trim();
	const parsed = /^\d+(\.\d+)?$/.test(trimmed) ? Number(trimmed) : parseDuration(trimmed);
	if (parsed === null || !Number.isFinite(parsed) || parsed <= 0) throw parseError(getMessage().QUERY_PARSE_DURATION(trimmed));
	return parsed;
}

function numberOf(text: string): number {
	const t = text.trim().toLowerCase().replace(/_/g, "");
	const sign = t.startsWith("-") ? -1 : 1;
	const bare = t.replace(/^[+-]/, "");
	if (bare === "inf") return sign * Infinity;
	if (bare === "nan") return NaN;
	if (/^0x[0-9a-f]+$/.test(bare)) return sign * parseInt(bare.slice(2), 16);
	const n = Number(bare);
	if (Number.isFinite(n)) return sign * n;
	const d = parseDuration(bare);
	if (d !== null) return sign * d;
	throw parseError(getMessage().QUERY_PARSE_NUMBER(text));
}

class Walker {
	selectors = 0;
	constructor(readonly src: string) {}

	text(node: Node): string {
		return this.src.slice(node.from, node.to);
	}

	labelName(node: Node): string {
		if (node.name === "LabelName") return this.text(node);
		if (node.name === "QuotedLabelName") {
			const lit = kids(node).find((k) => k.name === "StringLiteral");
			if (lit) return unquote(this.text(lit));
		}
		throw parseError(getMessage().QUERY_PARSE_LABEL);
	}

	grouping(node: Node | undefined): string[] {
		if (!node) return [];
		return kids(node).map((k) => this.labelName(k));
	}

	duration(node: Node): number {
		const parts = kids(node);
		if (parts.length !== 1 || !/^NumberDurationLiteral/.test(parts[0].name)) throw unsupported(FEATURE_OF.DurationExpr);
		return durationSeconds(this.text(parts[0]));
	}

	selector(node: Node): { metric: string; matchers: Matcher[] } {
		let metric: string | null = null;
		const matchers: Matcher[] = [];
		for (const part of kids(node)) {
			if (part.name === "Identifier") metric = this.text(part);
			else if (part.name === "LabelMatchers") {
				for (const m of kids(part)) {
					if (m.name === "QuotedLabelName") {
						// `{"http.server.duration"}`: a metric name given in quotes.
						if (metric !== null) throw parseError(getMessage().QUERY_PARSE_TWO_NAMES);
						metric = this.labelName(m);
						continue;
					}
					const pieces = kids(m);
					const nameNode = pieces.find((p) => p.name === "LabelName" || p.name === "QuotedLabelName");
					const opNode = pieces.find((p) => p.name === "MatchOp");
					const valueNode = pieces.find((p) => p.name === "StringLiteral");
					if (!nameNode || !opNode || !valueNode) throw parseError(getMessage().QUERY_PARSE_LABEL);
					const opKind = kids(opNode)[0]?.name ?? "";
					const op = MATCH_OPS[opKind];
					if (!op) throw parseError(getMessage().QUERY_PARSE_LABEL);
					matchers.push({ label: this.labelName(nameNode), op, value: unquote(this.text(valueNode)) });
				}
			}
		}
		// `{__name__="x"}` names the metric the same way.
		const named = matchers.filter((m) => m.label === "__name__");
		for (const m of named) {
			if (m.op !== "=") throw unsupported(getMessage().QUERY_FEATURE_NAME_MATCHER);
			if (metric !== null && metric !== m.value) throw parseError(getMessage().QUERY_PARSE_TWO_NAMES);
			metric = m.value;
		}
		if (metric === null || metric === "") throw unsupported(getMessage().QUERY_FEATURE_NO_METRIC);
		if (++this.selectors > MAX_SELECTORS) throw parseError(getMessage().QUERY_PARSE_TOO_MANY_SELECTORS(MAX_SELECTORS));
		return { metric, matchers: matchers.filter((m) => m.label !== "__name__") };
	}

	expr(node: Node, depth: number): Expr {
		if (depth > MAX_DEPTH) throw parseError(getMessage().QUERY_PARSE_TOO_DEEP);
		if (node.type.isError) throw parseError(getMessage().QUERY_PARSE_AT(node.from + 1));
		if (FEATURE_OF[node.name]) throw unsupported(FEATURE_OF[node.name]);
		const parts = kids(node);
		switch (node.name) {
			case "PromQL":
			case "ParenExpr": {
				if (parts.length !== 1) throw parseError(getMessage().QUERY_PARSE_AT(node.from + 1));
				return this.expr(parts[0], depth + 1);
			}
			case "NumberDurationLiteral":
				return { t: "num", v: numberOf(this.text(node)) };
			case "StringLiteral":
				return { t: "str", v: unquote(this.text(node)) };
			case "VectorSelector":
				return { t: "sel", ...this.selector(node), offset: 0 };
			case "MatrixSelector": {
				const vs = parts.find((p) => p.name === "VectorSelector");
				const dur = parts.find((p) => p.name === "DurationExpr");
				if (!vs || !dur) throw parseError(getMessage().QUERY_PARSE_AT(node.from + 1));
				return { t: "range", ...this.selector(vs), offset: 0, range: this.duration(dur) };
			}
			case "OffsetExpr": {
				const inner = this.expr(parts[0], depth + 1);
				const durNode = parts.find((p) => p.name === "OffsetDurationExpr");
				if (!durNode) throw parseError(getMessage().QUERY_PARSE_AT(node.from + 1));
				const durParts = kids(durNode);
				if (durParts.length !== 1 || !/^NumberDurationLiteral/.test(durParts[0].name)) throw unsupported(getMessage().QUERY_FEATURE_NEGATIVE_OFFSET);
				const raw = this.text(durParts[0]).trim();
				if (raw.startsWith("-")) throw unsupported(getMessage().QUERY_FEATURE_NEGATIVE_OFFSET);
				if (inner.t !== "sel" && inner.t !== "range") throw unsupported(getMessage().QUERY_FEATURE_OFFSET_EXPR);
				if (inner.offset) throw parseError(getMessage().QUERY_PARSE_AT(node.from + 1));
				return { ...inner, offset: durationSeconds(raw) };
			}
			case "UnaryExpr": {
				const op = parts[0];
				const inner = this.expr(parts[parts.length - 1], depth + 1);
				const sign = op && kids(op)[0]?.name;
				if (sign === "Add") return inner;
				if (inner.t === "num") return { t: "num", v: -inner.v };
				return { t: "neg", expr: inner };
			}
			case "FunctionCall": {
				const idNode = parts.find((p) => p.name === "FunctionIdentifier");
				const body = parts.find((p) => p.name === "FunctionCallBody");
				const fn = idNode ? this.text(idNode) : "";
				if (!isRangeFunction(fn) && !isInstantFunction(fn)) throw unsupported(getMessage().QUERY_FEATURE_FUNCTION(fn));
				const args = body ? kids(body).map((a) => this.expr(a, depth + 1)) : [];
				return { t: "call", fn, args };
			}
			case "AggregateExpr": {
				const opNode = parts.find((p) => p.name === "AggregateOp");
				const op = opNode ? this.text(opNode) : "";
				if (!(AGG_OPS as readonly string[]).includes(op)) throw unsupported(getMessage().QUERY_FEATURE_AGGREGATION(op));
				const modifier = parts.find((p) => p.name === "AggregateModifier");
				let grouping: string[] | null = null;
				let without = false;
				if (modifier) {
					const mk = kids(modifier);
					without = mk.some((k) => k.name === "Without");
					grouping = this.grouping(mk.find((k) => k.name === "GroupingLabels"));
				}
				const body = parts.find((p) => p.name === "FunctionCallBody");
				const args = body ? kids(body).map((a) => this.expr(a, depth + 1)) : [];
				const wantsParam = op === "topk" || op === "bottomk";
				if (args.length !== (wantsParam ? 2 : 1)) throw parseError(getMessage().QUERY_PARSE_ARGS(op));
				return { t: "agg", op: op as AggOp, grouping, without, param: wantsParam ? args[0] : null, expr: args[args.length - 1] };
			}
			case "BinaryExpr": {
				const opIndex = parts.findIndex((p) => p.name in BIN_OPS || p.name in SET_OPS);
				if (opIndex < 1) throw parseError(getMessage().QUERY_PARSE_AT(node.from + 1));
				const opName = parts[opIndex].name;
				if (SET_OPS[opName]) throw unsupported(getMessage().QUERY_FEATURE_SET_OP(SET_OPS[opName]));
				const rest = parts.slice(opIndex + 1);
				let bool = false;
				let on: string[] | null = null;
				let ignoring: string[] | null = null;
				for (const piece of rest.slice(0, -1)) {
					if (piece.name === "BoolModifier") bool = true;
					else if (piece.name === "MatchingModifierClause") {
						const mk = kids(piece);
						if (mk.some((k) => k.name === "GroupLeft" || k.name === "GroupRight")) throw unsupported(getMessage().QUERY_FEATURE_GROUP_MODIFIER);
						const labels = this.grouping(mk.find((k) => k.name === "GroupingLabels"));
						if (mk.some((k) => k.name === "On")) on = labels;
						else ignoring = labels;
					} else if (FEATURE_OF[piece.name]) throw unsupported(FEATURE_OF[piece.name]);
				}
				const op = BIN_OPS[opName];
				if (bool && !["==", "!=", ">", "<", ">=", "<="].includes(op)) throw parseError(getMessage().QUERY_PARSE_BOOL);
				return {
					t: "bin",
					op,
					lhs: this.expr(parts[0], depth + 1),
					rhs: this.expr(rest[rest.length - 1], depth + 1),
					bool,
					on,
					ignoring,
				};
			}
			default:
				throw unsupported(node.name);
		}
	}
}

/** Parse PromQL into the engine's tree, or throw a QueryError (400) that says why not. */
export function parsePromQl(src: unknown): Expr {
	if (typeof src !== "string" || !src.trim()) throw parseError(getMessage().QUERY_PARSE_EMPTY);
	if (src.length > PROMQL_MAX_LENGTH) throw parseError(getMessage().QUERY_PARSE_TOO_LONG(PROMQL_MAX_LENGTH));
	const tree = parser.parse(src);
	let error: number | null = null;
	tree.iterate({
		enter(n) {
			if (error === null && n.type.isError) error = n.from;
			return error === null;
		},
	});
	if (error !== null) throw parseError(getMessage().QUERY_PARSE_AT(Number(error) + 1));
	return new Walker(src).expr(tree.topNode, 0);
}
