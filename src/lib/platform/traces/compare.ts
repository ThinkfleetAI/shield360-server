// SHIELD: trace compare — two traces side by side as one span tree: which
// spans each has that the other does not, how long each matched span took
// in both, and where one failed and the other did not.
//
// Spans are matched by where they sit, not by id (ids differ between any two
// traces): a span's key is its parent's key, then "service · name", then
// which occurrence it is among its siblings with the same service and name
// (the second "SELECT users" under the same parent is #2 in both). A span
// whose parent is not in the trace is placed under the root. Pure.

export const COMPARE_LIMITS = Object.freeze({ spans: 2_000 });

export type CompareSpan = {
	spanId: string;
	parentSpanId: string;
	name: string;
	service: string;
	/** Start, epoch milliseconds. */
	startMs: number;
	durationMs: number;
	error: boolean;
};

export type CompareSide = { spanId: string; durationMs: number; error: boolean; startOffsetMs: number };

export type CompareRow = {
	key: string;
	depth: number;
	name: string;
	service: string;
	a: CompareSide | null;
	b: CompareSide | null;
	/** same: in both and no notable change; changed: duration or error differs; added: only in B; missing: only in A. */
	status: "same" | "changed" | "added" | "missing";
	/** B minus A, milliseconds, when in both. */
	deltaMs: number | null;
	errorChange: "new_error" | "fixed" | null;
};

export type CompareSummary = {
	a: { spans: number; durationMs: number; errors: number };
	b: { spans: number; durationMs: number; errors: number };
	added: number;
	missing: number;
	changed: number;
	newErrors: number;
	fixedErrors: number;
	truncated: boolean;
};

/** A duration change that counts: at least 20% and at least 5 ms. */
export function isNotableDelta(a: number, b: number): boolean {
	const delta = Math.abs(b - a);
	return delta >= 5 && delta >= 0.2 * Math.max(a, b);
}

type Node = { span: CompareSpan; key: string; depth: number; children: Node[] };

/** The span tree with every span's positional key, children in start order. */
export function keyedTree(spans: readonly CompareSpan[]): Node[] {
	const ids = new Set(spans.map((s) => s.spanId));
	const byParent = new Map<string, CompareSpan[]>();
	for (const s of spans) {
		const parent = s.parentSpanId && ids.has(s.parentSpanId) && s.parentSpanId !== s.spanId ? s.parentSpanId : "";
		const list = byParent.get(parent) || [];
		list.push(s);
		byParent.set(parent, list);
	}
	const seen = new Set<string>();
	const build = (parentId: string, parentKey: string, depth: number): Node[] => {
		const children = (byParent.get(parentId) || []).slice().sort((x, y) => x.startMs - y.startMs || x.name.localeCompare(y.name));
		const counts = new Map<string, number>();
		const out: Node[] = [];
		for (const span of children) {
			if (seen.has(span.spanId)) continue;
			seen.add(span.spanId);
			const label = `${span.service} · ${span.name}`;
			const n = (counts.get(label) || 0) + 1;
			counts.set(label, n);
			const key = `${parentKey}/${label}#${n}`;
			out.push({ span, key, depth, children: depth < 200 ? build(span.spanId, key, depth + 1) : [] });
		}
		return out;
	};
	return build("", "", 0);
}

const flatten = (nodes: Node[], out: Node[] = []): Node[] => {
	for (const n of nodes) {
		out.push(n);
		flatten(n.children, out);
	}
	return out;
};

const traceStart = (spans: readonly CompareSpan[]) => (spans.length ? Math.min(...spans.map((s) => s.startMs)) : 0);
const traceDuration = (spans: readonly CompareSpan[]) => (spans.length ? Math.max(...spans.map((s) => s.startMs + s.durationMs)) - traceStart(spans) : 0);

/** The diff of trace A (the reference) and trace B, in tree order: A's order, with B's extra spans after their matched siblings. */
export function compareTraces(aSpans: readonly CompareSpan[], bSpans: readonly CompareSpan[]): { rows: CompareRow[]; summary: CompareSummary } {
	const truncated = aSpans.length > COMPARE_LIMITS.spans || bSpans.length > COMPARE_LIMITS.spans;
	const A = aSpans.slice(0, COMPARE_LIMITS.spans);
	const B = bSpans.slice(0, COMPARE_LIMITS.spans);
	const aStart = traceStart(A);
	const bStart = traceStart(B);
	const aTree = keyedTree(A);
	const bTree = keyedTree(B);
	const bByKey = new Map(flatten(bTree).map((n) => [n.key, n]));
	const aKeys = new Set(flatten(aTree).map((n) => n.key));
	const side = (n: Node, start: number): CompareSide => ({ spanId: n.span.spanId, durationMs: n.span.durationMs, error: n.span.error, startOffsetMs: n.span.startMs - start });
	const rows: CompareRow[] = [];
	const row = (key: string, depth: number, an: Node | null, bn: Node | null): CompareRow => {
		const ref = (an || bn) as Node;
		const a = an ? side(an, aStart) : null;
		const b = bn ? side(bn, bStart) : null;
		const errorChange = a && b && a.error !== b.error ? (b.error ? "new_error" : "fixed") : null;
		const deltaMs = a && b ? b.durationMs - a.durationMs : null;
		const status = !a ? "added" : !b ? "missing" : errorChange || isNotableDelta(a.durationMs, b.durationMs) ? "changed" : "same";
		return { key, depth, name: ref.span.name, service: ref.span.service, a, b, status, deltaMs, errorChange };
	};
	const addOnlyB = (nodes: Node[]) => {
		for (const n of nodes) {
			rows.push(row(n.key, n.depth, null, n));
			addOnlyB(n.children);
		}
	};
	const walk = (aNodes: Node[], bNodes: Node[]) => {
		for (const an of aNodes) {
			const bn = bByKey.get(an.key) || null;
			rows.push(row(an.key, an.depth, an, bn));
			walk(an.children, bn ? bn.children : []);
		}
		// B's spans at this level that A does not have.
		addOnlyB(bNodes.filter((bn) => !aKeys.has(bn.key)));
	};
	walk(aTree, bTree);
	const count = (status: CompareRow["status"]) => rows.filter((r) => r.status === status).length;
	return {
		rows,
		summary: {
			a: { spans: A.length, durationMs: traceDuration(A), errors: A.filter((s) => s.error).length },
			b: { spans: B.length, durationMs: traceDuration(B), errors: B.filter((s) => s.error).length },
			added: count("added"),
			missing: count("missing"),
			changed: count("changed"),
			newErrors: rows.filter((r) => r.errorChange === "new_error" || (r.status === "added" && r.b?.error)).length,
			fixedErrors: rows.filter((r) => r.errorChange === "fixed").length,
			truncated,
		},
	};
}

const ERROR_CODES = new Set(["STATUS_CODE_ERROR", "Error", "ERROR"]);

/** A span from the data-source contract (NormalizedSpan: ISO timestamp, nanosecond duration). */
export function compareSpanOf(s: { spanId: string; parentSpanId: string; name: string; serviceName: string; timestamp: string; durationNs: number; statusCode: string }): CompareSpan {
	const startMs = Date.parse(s.timestamp);
	return {
		spanId: s.spanId,
		parentSpanId: s.parentSpanId || "",
		name: s.name || "",
		service: s.serviceName || "",
		startMs: Number.isFinite(startMs) ? startMs : 0,
		durationMs: Number.isFinite(s.durationNs) ? s.durationNs / 1e6 : 0,
		error: ERROR_CODES.has(s.statusCode),
	};
}

/** A trace id from a request: hex or UUID-like, at most 64 characters. */
export const isTraceIdParam = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9-]{8,64}$/.test(v);
