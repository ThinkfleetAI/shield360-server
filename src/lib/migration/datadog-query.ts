import getMessage from "@/constants/messages";
import { regexEscape } from "@/lib/alerts/prometheus/promql";
import type { Matcher, MatchOp } from "@/lib/query/promql/ast";
import { APM_TAGS, DATADOG_TAGS, LOG_STATUS, LOG_TAGS, resolveDatadogMetric, type MetricTarget, type OtelTarget } from "@/lib/migration/datadog-metrics";
import { aggregateText, durationText, numberText, selectorText } from "@/lib/migration/promql-text";

// SHIELD: migration — Datadog's metric query language, read and written as
// PromQL for the query engine (lib/query).
//
//   avg:system.cpu.user{env:prod,!host:db-*} by {host}.rollup(max, 60)
//     → avg by ("host.name") (max_over_time(system_cpu_utilization{state="user",
//        "deployment.environment"="prod", "host.name"!~"db-.*"}[1m])) * 100
//   sum:trace.http.request.hits{service:web}.as_count()
//     → sum(increase(spans_total{kind="server", service="web"}[5m]))
//   (a / b) * 100, abs(), top(q, 10, 'mean', 'desc'), timeshift(q, -3600)…
//
// The reader is a small recursive-descent parser over the documented grammar
// (space aggregation, metric, scope, `by`, `.rollup()`, `.as_count()`,
// `.as_rate()`, `.fill()`, functions and arithmetic). Anything it cannot map
// with the same meaning throws Unmapped with a reason, which the item lists
// and the AI may be offered; nothing is dropped quietly. Pure.

export class Unmapped extends Error {
	constructor(
		readonly reason: string,
		/** False when no translation can exist (text widgets, Apdex): the AI is not offered it. */
		readonly aiCandidate = true
	) {
		super(reason);
	}
}

export type Note = { text: string; approximate: boolean };

/** A template variable: its Datadog name, the tag it scopes, and the dashboard variable it became. */
export type DdVariable = { name: string; prefix: string | null; ours: string };

export type DdContext = {
	/** The rate and count window when the query names none, in seconds. */
	windowSeconds: number;
	/** Template variables ($env) and the tag each scopes. */
	variables: readonly DdVariable[];
	/** Query names a formula may reference (query1, a…). */
	refs?: ReadonlySet<string>;
	notes: Note[];
	/** Metric names read (for the collector config). */
	metrics: Set<string>;
};

export const newContext = (over: Partial<DdContext> = {}): DdContext => ({ windowSeconds: 300, variables: [], notes: [], metrics: new Set(), ...over });

const m = () => getMessage();

// ----------------------------------------------------------------- the tree

type Arg = { t: "str"; v: string } | { t: "num"; v: number };

export type DdExpr =
	| { t: "num"; v: number }
	| { t: "str"; v: string }
	| { t: "ref"; name: string }
	| { t: "metric"; agg: string | null; metric: string; scope: string; by: string[]; methods: { name: string; args: Arg[] }[]; text: string }
	| { t: "fn"; name: string; args: DdExpr[] }
	| { t: "bin"; op: "+" | "-" | "*" | "/"; l: DdExpr; r: DdExpr }
	| { t: "neg"; e: DdExpr };

const MAX_LENGTH = 4_000;
const MAX_DEPTH = 32;

class Reader {
	i = 0;
	depth = 0;
	constructor(
		readonly s: string,
		readonly refs: ReadonlySet<string> | undefined
	) {}

	fail(): never {
		throw new Unmapped(m().MIG_REASON_PARSE(this.i + 1));
	}
	ws() {
		while (this.i < this.s.length && /\s/.test(this.s[this.i])) this.i++;
	}
	peek(): string {
		this.ws();
		return this.s[this.i] ?? "";
	}
	eat(ch: string): boolean {
		if (this.peek() === ch) {
			this.i++;
			return true;
		}
		return false;
	}
	expect(ch: string) {
		if (!this.eat(ch)) this.fail();
	}
	ident(): string | null {
		this.ws();
		const match = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(this.s.slice(this.i));
		if (!match) return null;
		this.i += match[0].length;
		return match[0];
	}
	number(): number | null {
		this.ws();
		const match = /^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(this.s.slice(this.i));
		if (!match) return null;
		this.i += match[0].length;
		return Number(match[0]);
	}
	string(): string | null {
		const q = this.peek();
		if (q !== "'" && q !== '"') return null;
		const end = this.s.indexOf(q, this.i + 1);
		if (end < 0) this.fail();
		const v = this.s.slice(this.i + 1, end);
		this.i = end + 1;
		return v;
	}
	/** The text up to the closing brace (scopes have no nested braces). */
	braced(): string {
		this.expect("{");
		const end = this.s.indexOf("}", this.i);
		if (end < 0) this.fail();
		const v = this.s.slice(this.i, end);
		this.i = end + 1;
		return v;
	}

	expr(): DdExpr {
		if (++this.depth > MAX_DEPTH) this.fail();
		let left = this.term();
		for (;;) {
			const c = this.peek();
			if (c !== "+" && c !== "-") break;
			this.i++;
			left = { t: "bin", op: c, l: left, r: this.term() };
		}
		this.depth--;
		return left;
	}
	term(): DdExpr {
		let left = this.unary();
		for (;;) {
			const c = this.peek();
			if (c !== "*" && c !== "/") break;
			this.i++;
			left = { t: "bin", op: c, l: left, r: this.unary() };
		}
		return left;
	}
	unary(): DdExpr {
		if (this.eat("-")) {
			const e = this.unary();
			return e.t === "num" ? { t: "num", v: -e.v } : { t: "neg", e };
		}
		return this.primary();
	}
	primary(): DdExpr {
		const n = this.number();
		if (n !== null) return { t: "num", v: n };
		const str = this.string();
		if (str !== null) return { t: "str", v: str };
		if (this.eat("(")) {
			const e = this.expr();
			this.expect(")");
			return e;
		}
		const start = this.i;
		const id = this.ident();
		if (!id) this.fail();
		const next = this.peek();
		if (next === ":") {
			this.i++;
			const metric = this.ident();
			if (!metric) this.fail();
			return this.metric(id.toLowerCase(), metric, start);
		}
		if (next === "{") return this.metric(null, id, start);
		if (next === "(") {
			this.i++;
			const args: DdExpr[] = [];
			if (!this.eat(")")) {
				do args.push(this.expr());
				while (this.eat(","));
				this.expect(")");
			}
			return { t: "fn", name: id.toLowerCase(), args };
		}
		if (this.refs?.has(id)) return { t: "ref", name: id };
		// A bare word as a function argument ('mean', desc).
		return { t: "str", v: id };
	}
	metric(agg: string | null, metric: string, start: number): DdExpr {
		const scope = this.braced();
		const by: string[] = [];
		const save = this.i;
		const word = this.ident();
		if (word === "by" && this.peek() === "{") {
			by.push(
				...this.braced()
					.split(",")
					.map((t) => t.trim())
					.filter(Boolean)
			);
		} else this.i = save;
		const methods: { name: string; args: Arg[] }[] = [];
		while (this.s[this.i] === "." || (this.peek() === "." && /[A-Za-z]/.test(this.s[this.i + 1] ?? ""))) {
			this.i++;
			const name = this.ident();
			if (!name) this.fail();
			this.expect("(");
			const args: Arg[] = [];
			if (!this.eat(")")) {
				do {
					const n = this.number();
					if (n !== null) {
						args.push({ t: "num", v: n });
						continue;
					}
					const s = this.string() ?? this.ident();
					if (s === null) this.fail();
					args.push({ t: "str", v: s });
				} while (this.eat(","));
				this.expect(")");
			}
			methods.push({ name: name.toLowerCase(), args });
		}
		return { t: "metric", agg, metric, scope, by, methods, text: this.s.slice(start, this.i).trim() };
	}
}

/** A Datadog metric query (or formula) as a tree; throws Unmapped when it is not one. */
export function parseDatadog(text: string, refs?: ReadonlySet<string>): DdExpr {
	if (typeof text !== "string" || !text.trim()) throw new Unmapped(m().MIG_REASON_EMPTY, false);
	if (text.length > MAX_LENGTH) throw new Unmapped(m().MIG_REASON_TOO_LONG(MAX_LENGTH), false);
	const reader = new Reader(text, refs);
	const e = reader.expr();
	if (reader.peek() !== "") reader.fail();
	return e;
}

// ----------------------------------------------------------------- scopes

type Tag = { key: string | null; op: MatchOp; value: string };

function tokenizeScope(raw: string): string[] {
	const out: string[] = [];
	let i = 0;
	while (i < raw.length) {
		const c = raw[i];
		if (/\s/.test(c)) {
			i++;
			continue;
		}
		if (c === "," || c === "(" || c === ")") {
			out.push(c);
			i++;
			continue;
		}
		if (c === '"' || c === "'") {
			const end = raw.indexOf(c, i + 1);
			if (end < 0) throw new Unmapped(m().MIG_REASON_SCOPE(raw.slice(0, 120)));
			out.push(raw.slice(i, end + 1));
			i = end + 1;
			continue;
		}
		let j = i;
		while (j < raw.length && !/[\s,()]/.test(raw[j])) j++;
		out.push(raw.slice(i, j));
		i = j;
	}
	return out;
}

const unquote = (v: string) => (/^(['"]).*\1$/.test(v) ? v.slice(1, -1) : v);

function atom(word: string, negated: boolean): Tag {
	let w = word;
	let neg = negated;
	if (w.startsWith("!")) {
		neg = !neg;
		w = w.slice(1);
	} else if (w.startsWith("-")) {
		neg = !neg;
		w = w.slice(1);
	}
	if (/^\$[A-Za-z0-9_-]+(\.value)?$/.test(w)) return { key: null, op: neg ? "!=" : "=", value: w.replace(/\.value$/, "") };
	const colon = w.indexOf(":");
	if (colon <= 0) throw new Unmapped(m().MIG_REASON_BARE_TAG(w.slice(0, 80)));
	const key = w.slice(0, colon);
	const value = unquote(w.slice(colon + 1)).replace(/\.value$/, "");
	if (!value) throw new Unmapped(m().MIG_REASON_SCOPE(w.slice(0, 120)));
	if (value.startsWith("$")) return { key, op: neg ? "!=" : "=", value };
	if (value.includes("*")) return { key, op: neg ? "!~" : "=~", value: value.split("*").map(regexEscape).join(".*") };
	return { key, op: neg ? "!=" : "=", value };
}

/** A Datadog scope as tag filters, all of which must hold. */
export function parseScope(raw: string): Tag[] {
	const trimmed = raw.trim();
	if (!trimmed || trimmed === "*") return [];
	const t = tokenizeScope(trimmed);
	const tags: Tag[] = [];
	let i = 0;
	const word = () => t[i++];
	while (i < t.length) {
		let tok = word();
		if (tok === "," || tok.toUpperCase() === "AND") continue;
		let negated = false;
		if (tok.toUpperCase() === "NOT") {
			negated = true;
			tok = word();
			if (tok === undefined) throw new Unmapped(m().MIG_REASON_SCOPE(trimmed.slice(0, 120)));
		}
		if (tok === "(") {
			// (a:x OR a:y): alternatives of one tag.
			const alternatives: Tag[] = [];
			while (i < t.length && t[i] !== ")") {
				const w = word();
				if (w.toUpperCase() === "OR") continue;
				if (w.toUpperCase() === "AND" || w === "," || w === "(") throw new Unmapped(m().MIG_REASON_OR_SCOPE);
				alternatives.push(atom(w, false));
			}
			if (t[i] !== ")") throw new Unmapped(m().MIG_REASON_SCOPE(trimmed.slice(0, 120)));
			i++;
			const keys = new Set(alternatives.map((a) => a.key));
			if (!alternatives.length || keys.size !== 1 || alternatives.some((a) => a.op !== "=" && a.op !== "=~" ) || alternatives.some((a) => a.value.startsWith("$"))) {
				throw new Unmapped(m().MIG_REASON_OR_SCOPE);
			}
			const regex = alternatives.map((a) => (a.op === "=~" ? a.value : regexEscape(a.value))).join("|");
			tags.push({ key: alternatives[0].key, op: negated ? "!~" : "=~", value: regex });
			continue;
		}
		// key IN (a, b) / key NOT IN (a, b)
		const upper = (t[i] ?? "").toUpperCase();
		if (upper === "IN" || (upper === "NOT" && (t[i + 1] ?? "").toUpperCase() === "IN")) {
			const notIn = upper === "NOT";
			i += notIn ? 2 : 1;
			if (t[i] !== "(") throw new Unmapped(m().MIG_REASON_SCOPE(trimmed.slice(0, 120)));
			i++;
			const values: string[] = [];
			while (i < t.length && t[i] !== ")") {
				const v = word();
				if (v !== ",") values.push(unquote(v));
			}
			if (t[i] !== ")" || !values.length) throw new Unmapped(m().MIG_REASON_SCOPE(trimmed.slice(0, 120)));
			i++;
			tags.push({ key: tok, op: notIn !== negated ? "!~" : "=~", value: values.map(regexEscape).join("|") });
			continue;
		}
		if ((t[i] ?? "").toUpperCase() === "OR") throw new Unmapped(m().MIG_REASON_OR_SCOPE);
		tags.push(atom(tok, negated));
	}
	return tags;
}

// ----------------------------------------------------------------- writing

type Out = { text: string; atomic: boolean; scalar: boolean };
const atomic = (text: string, scalar = false): Out => ({ text, atomic: true, scalar });
const wrap = (o: Out) => (o.atomic ? o.text : `(${o.text})`);

const SPACE_AGGS: Record<string, string> = { avg: "avg", sum: "sum", min: "min", max: "max", count: "count" };
const PERCENTILE = /^p(\d{1,2}(?:\.\d+)?)$/;
const ROLLUPS: Record<string, string> = { avg: "avg_over_time", sum: "sum_over_time", min: "min_over_time", max: "max_over_time", count: "count_over_time", last: "last_over_time" };

function note(ctx: DdContext, text: string, approximate = false) {
	if (!ctx.notes.some((n) => n.text === text)) ctx.notes.push({ text, approximate });
}

/** Which label a Datadog tag is on the target, or Unmapped. */
function labelFor(target: MetricTarget | "logs" | "spans", key: string): string {
	if (target === "logs") {
		const label = LOG_TAGS[key];
		if (!label) throw new Unmapped(m().MIG_REASON_TAG(key, "log_records_total"));
		return label;
	}
	if (target === "spans" || target.kind === "apm") {
		const label = APM_TAGS[key];
		if (!label) throw new Unmapped(m().MIG_REASON_TAG(key, "spans_total"));
		return label;
	}
	return DATADOG_TAGS[key] ?? key;
}

/** A template variable's tag, from `$env` alone in a scope. */
function variableTag(ctx: DdContext, value: string): string {
	const name = value.slice(1);
	const v = ctx.variables.find((x) => x.name === name);
	if (!v) throw new Unmapped(m().MIG_REASON_VARIABLE(name));
	if (!v.prefix) throw new Unmapped(m().MIG_REASON_VARIABLE_PREFIX(name));
	return v.prefix;
}

function matchersFor(target: MetricTarget | "logs" | "spans", tags: Tag[], ctx: DdContext): Matcher[] {
	return tags.flatMap((tag): Matcher[] => {
		const key = tag.key ?? variableTag(ctx, tag.value);
		let value = tag.value;
		if (tag.value.startsWith("$")) {
			const name = tag.value.slice(1);
			const v = ctx.variables.find((x) => x.name === name);
			if (!v) throw new Unmapped(m().MIG_REASON_VARIABLE(name));
			// A variable with nothing to choose reads as "all": its filter is left out, and the dashboard says so.
			if (!v.ours) return [];
			value = `$${v.ours}`;
		} else if (target === "logs" && key === "status") {
			if (tag.op === "=" || tag.op === "!=") value = LOG_STATUS[value.toLowerCase()] ?? value.toLowerCase();
		}
		return [{ label: labelFor(target, key), op: tag.op, value }];
	});
}

function withMatchers(base: Readonly<Record<string, string>> | undefined, extra: Matcher[]): Matcher[] {
	const fixed = Object.entries(base ?? {}).map(([label, value]): Matcher => ({ label, op: "=", value }));
	return [...fixed, ...extra];
}

type Modifiers = { rollup: { method: string | null; seconds: number | null } | null; asCount: boolean; asRate: boolean };

function modifiersOf(e: Extract<DdExpr, { t: "metric" }>, ctx: DdContext): Modifiers {
	const out: Modifiers = { rollup: null, asCount: false, asRate: false };
	for (const method of e.methods) {
		switch (method.name) {
			case "rollup": {
				let rollMethod: string | null = null;
				let seconds: number | null = null;
				for (const a of method.args) {
					if (a.t === "num") seconds = a.v;
					else rollMethod = a.v.toLowerCase();
				}
				if (rollMethod && !ROLLUPS[rollMethod]) throw new Unmapped(m().MIG_REASON_ROLLUP(rollMethod));
				if (seconds !== null && (seconds < 1 || seconds > 30 * 86_400)) throw new Unmapped(m().MIG_REASON_ROLLUP(String(seconds)));
				out.rollup = { method: rollMethod, seconds };
				break;
			}
			case "as_count":
				out.asCount = true;
				break;
			case "as_rate":
				out.asRate = true;
				break;
			case "fill":
				note(ctx, m().MIG_NOTE_FILL);
				break;
			case "weighted":
				note(ctx, m().MIG_NOTE_WEIGHTED);
				break;
			default:
				throw new Unmapped(m().MIG_REASON_FUNCTION(method.name));
		}
	}
	return out;
}

const windowOf = (mods: Modifiers, ctx: DdContext) => durationText(mods.rollup?.seconds ?? ctx.windowSeconds);

function scaled(text: string, scale: number | undefined): Out {
	if (!scale || scale === 1) return { text, atomic: true, scalar: false };
	return { text: `${text} * ${numberText(scale)}`, atomic: false, scalar: false };
}

function spaceAgg(agg: string | null, ctx: DdContext, metric: string): string {
	const a = agg ?? "avg";
	const op = SPACE_AGGS[a];
	if (!op) {
		if (PERCENTILE.test(a)) throw new Unmapped(m().MIG_REASON_PERCENTILE_AGG(a, metric));
		throw new Unmapped(m().MIG_REASON_SPACE_AGG(a));
	}
	if (!agg) note(ctx, m().MIG_NOTE_DEFAULT_AVG);
	return op;
}

function otelQuery(e: Extract<DdExpr, { t: "metric" }>, target: OtelTarget, ctx: DdContext, mods: Modifiers): Out {
	const tags = parseScope(e.scope);
	const sel = selectorText(target.metric, withMatchers(target.matchers, matchersFor(target, tags, ctx)));
	const by = e.by.map((tag) => labelFor(target, tag));
	const op = spaceAgg(e.agg, ctx, e.metric);
	note(ctx, m().MIG_NOTE_OTEL(e.metric, target.metric, target.receiver), !!target.approximate);
	if (target.approximate) note(ctx, m().MIG_NOTE_APPROX(e.metric, target.metric), true);
	let inner: string;
	if (target.type === "counter") {
		inner = mods.asCount ? `increase(${sel}[${windowOf(mods, ctx)}])` : `rate(${sel}[${windowOf(mods, ctx)}])`;
	} else if (mods.rollup?.method || mods.rollup?.seconds) {
		inner = `${ROLLUPS[mods.rollup.method ?? "avg"]}(${sel}[${windowOf(mods, ctx)}])`;
	} else inner = sel;
	if (target.sumPerHost) {
		const host = "host.name";
		inner = aggregateText("sum", Array.from(new Set([host, ...by])), inner);
	}
	return scaled(aggregateText(op, by, inner), target.scale);
}

function customQuery(e: Extract<DdExpr, { t: "metric" }>, ctx: DdContext, mods: Modifiers): Out {
	const target: MetricTarget = { kind: "custom", metric: e.metric };
	const tags = parseScope(e.scope);
	const sel = selectorText(e.metric, matchersFor(target, tags, ctx));
	const by = e.by.map((tag) => labelFor(target, tag));
	note(ctx, m().MIG_NOTE_CUSTOM(e.metric));
	const pct = e.agg ? PERCENTILE.exec(e.agg) : null;
	if (pct) {
		// A distribution metric, sent through OpenTelemetry as a histogram.
		const q = Number(pct[1]) / 100;
		const bucket = selectorText(`${e.metric}_bucket`, matchersFor(target, tags, ctx));
		note(ctx, m().MIG_NOTE_DISTRIBUTION(e.metric), true);
		return atomic(`histogram_quantile(${numberText(q)}, ${aggregateText("sum", ["le", ...by], `rate(${bucket}[${windowOf(mods, ctx)}])`)})`);
	}
	const op = spaceAgg(e.agg, ctx, e.metric);
	let inner: string;
	if (mods.asCount) inner = `increase(${sel}[${windowOf(mods, ctx)}])`;
	else if (mods.asRate) inner = `rate(${sel}[${windowOf(mods, ctx)}])`;
	else if (mods.rollup) inner = `${ROLLUPS[mods.rollup.method ?? "avg"]}(${sel}[${windowOf(mods, ctx)}])`;
	else inner = sel;
	if (mods.asCount) note(ctx, m().MIG_NOTE_COUNT_WINDOW(windowOf(mods, ctx)));
	return atomic(aggregateText(op, by, inner));
}

function apmQuery(e: Extract<DdExpr, { t: "metric" }>, target: Extract<MetricTarget, { kind: "apm" }>, ctx: DdContext, mods: Modifiers): Out {
	if (target.measure === "apdex") throw new Unmapped(m().MIG_REASON_APDEX, false);
	const tags = parseScope(e.scope);
	const scope = matchersFor(target, tags, ctx);
	const by = e.by.map((tag) => labelFor(target, tag));
	if (target.byStatus && by.includes("http.status_code")) throw new Unmapped(m().MIG_REASON_TAG("http.status_code", "spans_total"));
	const base: Matcher[] = [{ label: "kind", op: "=", value: "server" }, ...scope.filter((x) => x.label !== "kind")];
	note(ctx, m().MIG_NOTE_APM(target.operation));
	const window = windowOf(mods, ctx);
	switch (target.measure) {
		case "hits":
		case "errors": {
			const matchers = target.measure === "errors" ? [...base, { label: "status", op: "=" as const, value: "error" }] : base;
			const sel = selectorText("spans_total", matchers);
			const op = spaceAgg(e.agg ?? "sum", ctx, e.metric);
			if (mods.asCount) note(ctx, m().MIG_NOTE_COUNT_WINDOW(window));
			return atomic(aggregateText(op, by, `${mods.asCount ? "increase" : "rate"}(${sel}[${window}])`));
		}
		case "duration": {
			const pct = e.agg ? PERCENTILE.exec(e.agg) : null;
			if (pct) return quantile(Number(pct[1]) / 100, base, by, window);
			if (e.agg && e.agg !== "avg") note(ctx, m().MIG_NOTE_DURATION_AVG(e.agg), true);
			const sum = aggregateText("sum", by, `rate(${selectorText("span_duration_seconds_sum", base)}[${window}])`);
			const count = aggregateText("sum", by, `rate(${selectorText("span_duration_seconds_count", base)}[${window}])`);
			return { text: `${sum} / ${count}`, atomic: false, scalar: false };
		}
		case "quantile":
			return quantile(target.quantile ?? 0.95, base, by, window);
	}
}

function quantile(q: number, matchers: Matcher[], by: string[], window: string): Out {
	const bucket = selectorText("span_duration_seconds_bucket", matchers);
	return atomic(`histogram_quantile(${numberText(q)}, ${aggregateText("sum", ["le", ...by], `rate(${bucket}[${window}])`)})`);
}

function metricQuery(e: Extract<DdExpr, { t: "metric" }>, ctx: DdContext): Out {
	ctx.metrics.add(e.metric);
	const mods = modifiersOf(e, ctx);
	const target = resolveDatadogMetric(e.metric);
	if (target.kind === "otel") return otelQuery(e, target, ctx, mods);
	if (target.kind === "apm") return apmQuery(e, target, ctx, mods);
	return customQuery(e, ctx, mods);
}

const TOP = /^(top|bottom)(\d+)?(?:_(mean|min|max|last|area|l2norm|norm))?$/;
const UNSUPPORTED_FUNCTIONS = new Set([
	"cumsum",
	"integral",
	"diff",
	"derivative",
	"monotonic_diff",
	"anomalies",
	"outliers",
	"forecast",
	"robust_trend",
	"trend_line",
	"piecewise_constant",
	"count_nonzero",
	"count_not_null",
	"cutoff_min",
	"cutoff_max",
	"moving_rollup",
	"rollup",
	"timeshift_week",
	"dt",
	"exclude_null",
]);
const SHIFTS: Record<string, number> = { hour_before: 3_600, day_before: 86_400, week_before: 604_800, month_before: 2_592_000 };

/** Adds `offset` to every selector of a PromQL text written by this module. */
function shifted(o: Out, seconds: number): Out {
	if (seconds <= 0) throw new Unmapped(m().MIG_REASON_TIMESHIFT);
	const offset = ` offset ${durationText(seconds)}`;
	// Range selectors end in "]"; instant selectors are bare names or "}".
	const text = o.text.replace(/(\[[0-9]+[smhdw]\])/g, `$1${offset}`);
	if (text === o.text) throw new Unmapped(m().MIG_REASON_TIMESHIFT);
	return { ...o, text };
}

function numArg(a: DdExpr | undefined, fn: string): number {
	if (!a) throw new Unmapped(m().MIG_REASON_ARGS(fn));
	if (a.t === "num") return a.v;
	if (a.t === "neg" && a.e.t === "num") return -a.e.v;
	if (a.t === "str" && Number.isFinite(Number(a.v))) return Number(a.v);
	throw new Unmapped(m().MIG_REASON_ARGS(fn));
}

function fnQuery(e: Extract<DdExpr, { t: "fn" }>, ctx: DdContext): Out {
	const fn = e.name;
	if (UNSUPPORTED_FUNCTIONS.has(fn) || /^(ewma|median)_\d+$/.test(fn)) throw new Unmapped(m().MIG_REASON_FUNCTION(fn));
	const top = TOP.exec(fn);
	if (top) {
		const inner = translate(e.args[0], ctx);
		const n = top[2] ? Number(top[2]) : e.args[1] ? numArg(e.args[1], fn) : 10;
		const direction = e.args[3]?.t === "str" ? e.args[3].v.toLowerCase() : top[1] === "bottom" ? "asc" : "desc";
		if (!Number.isInteger(n) || n < 1 || n > 100) throw new Unmapped(m().MIG_REASON_ARGS(fn));
		note(ctx, m().MIG_NOTE_TOPK, true);
		const op = (top[1] === "bottom") !== (direction === "asc") ? "bottomk" : "topk";
		return atomic(`${op}(${n}, ${inner.text})`);
	}
	if (fn in SHIFTS) return shifted(translate(e.args[0], ctx), SHIFTS[fn]);
	switch (fn) {
		case "abs":
		case "log2":
		case "log10":
		case "ceil":
		case "floor":
		case "sqrt":
		case "exp":
			if (e.args.length !== 1) throw new Unmapped(m().MIG_REASON_ARGS(fn));
			return atomic(`${fn}(${translate(e.args[0], ctx).text})`);
		case "round":
			return atomic(`round(${translate(e.args[0], ctx).text})`);
		case "clamp_min":
		case "clamp_max":
			return atomic(`${fn}(${translate(e.args[0], ctx).text}, ${numberText(numArg(e.args[1], fn))})`);
		case "timeshift":
			return shifted(translate(e.args[0], ctx), -numArg(e.args[1], fn));
		case "default_zero":
			note(ctx, m().MIG_NOTE_DEFAULT_ZERO);
			return translate(e.args[0], ctx);
		case "per_second":
		case "per_minute":
		case "per_hour": {
			const inner = e.args[0];
			if (!inner || inner.t !== "metric") throw new Unmapped(m().MIG_REASON_FUNCTION(fn));
			const asRate: DdExpr = { ...inner, methods: [...inner.methods.filter((x) => x.name !== "as_count" && x.name !== "as_rate"), { name: "as_rate", args: [] }] };
			const out = translate(asRate, ctx);
			const factor = fn === "per_minute" ? 60 : fn === "per_hour" ? 3_600 : 1;
			return factor === 1 ? out : { text: `${wrap(out)} * ${factor}`, atomic: false, scalar: false };
		}
		default:
			throw new Unmapped(m().MIG_REASON_FUNCTION(fn));
	}
}

/** The tree as PromQL. Throws Unmapped. */
export function translate(e: DdExpr | undefined, ctx: DdContext): Out {
	if (!e) throw new Unmapped(m().MIG_REASON_EMPTY, false);
	switch (e.t) {
		case "num":
			return atomic(numberText(e.v), true);
		case "str":
			throw new Unmapped(m().MIG_REASON_PARSE(1));
		case "ref":
			return atomic(e.name);
		case "metric":
			return metricQuery(e, ctx);
		case "fn":
			return fnQuery(e, ctx);
		case "neg": {
			const inner = translate(e.e, ctx);
			return { text: `-${wrap(inner)}`, atomic: false, scalar: inner.scalar };
		}
		case "bin": {
			const l = translate(e.l, ctx);
			const r = translate(e.r, ctx);
			const lt = e.op === "*" || e.op === "/" ? wrap(l) : l.text;
			const rt = wrap(r);
			return { text: `${lt} ${e.op} ${rt}`, atomic: false, scalar: l.scalar && r.scalar };
		}
	}
}

export type Translation = { expr: string; notes: Note[]; metrics: string[] };

/** One Datadog metric query (or formula over `refs`) as PromQL. Throws Unmapped. */
export function translateDatadogQuery(text: string, options: Partial<Omit<DdContext, "notes" | "metrics">> = {}): Translation {
	const ctx = newContext(options);
	const tree = parseDatadog(text, options.refs);
	const out = translate(tree, ctx);
	return { expr: out.text, notes: ctx.notes, metrics: Array.from(ctx.metrics) };
}

/** Splits a legacy request's `q` ("a, b") into its queries, outside parentheses and braces. */
export function splitQueries(q: string): string[] {
	const out: string[] = [];
	let depth = 0;
	let start = 0;
	for (let i = 0; i < q.length; i++) {
		const c = q[i];
		if (c === "(" || c === "{") depth++;
		else if (c === ")" || c === "}") depth--;
		else if (c === "," && depth === 0) {
			out.push(q.slice(start, i).trim());
			start = i + 1;
		}
	}
	out.push(q.slice(start).trim());
	return out.filter(Boolean);
}

// ----------------------------------------------------------------- log and span searches

/** A Datadog log or span search ("service:web status:error -env:dev") as label filters. */
export function searchMatchers(search: string, target: "logs" | "spans", ctx: DdContext): Matcher[] {
	const text = (search ?? "").trim();
	if (!text || text === "*") return [];
	const out: Matcher[] = [];
	for (const raw of tokenizeScope(text)) {
		if (raw.toUpperCase() === "AND") continue;
		if (raw === "," || raw === "(" || raw === ")" || raw.toUpperCase() === "OR" || raw.toUpperCase() === "NOT") throw new Unmapped(m().MIG_REASON_SEARCH(raw));
		let word = raw;
		let neg = false;
		if (word.startsWith("-")) {
			neg = true;
			word = word.slice(1);
		}
		if (word.startsWith("@")) throw new Unmapped(m().MIG_REASON_SEARCH_FACET(word.slice(0, 80)));
		const colon = word.indexOf(":");
		if (colon <= 0) throw new Unmapped(m().MIG_REASON_SEARCH(word.slice(0, 80)));
		const tag = atom(word, neg);
		out.push(...matchersFor(target, [tag], ctx));
	}
	return out;
}

/** A log or span count query ("count" of a search, grouped by facets) as PromQL. */
export function countQuery(source: "logs" | "spans", search: string, groupBy: string[], ctx: DdContext, asCount: boolean): string {
	const matchers = searchMatchers(search, source, ctx);
	const by = groupBy.map((g) => {
		if (g.startsWith("@")) throw new Unmapped(m().MIG_REASON_SEARCH_FACET(g.slice(0, 80)));
		return labelFor(source, g);
	});
	const metric = source === "logs" ? "log_records_total" : "spans_total";
	const window = durationText(ctx.windowSeconds);
	if (asCount) note(ctx, m().MIG_NOTE_COUNT_WINDOW(window));
	return aggregateText("sum", by, `${asCount ? "increase" : "rate"}(${selectorText(metric, matchers)}[${window}])`);
}
