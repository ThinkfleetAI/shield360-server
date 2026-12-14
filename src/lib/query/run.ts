import getMessage from "@/constants/messages";
import { authorizeAccess, accessOfSource, type QueryPrincipal } from "@/lib/query/access";
import { builderToPromQl } from "@/lib/query/builder";
import { resolveOtel, type OtelMetric } from "@/lib/query/catalog";
import { QueryError, isQueryError } from "@/lib/query/errors";
import { evalExpr, type Bucket, type EvalContext, type FetchedSeries, type Labels, type SelectorRead, type Series, type Value } from "@/lib/query/evaluate";
import { QUERY_LIMITS } from "@/lib/query/limits";
import { gridOf, planQuery, type Grid, type PlannedSelector } from "@/lib/query/plan";
import { selectorsOf, type Expr, type RangeExpr, type SelectorExpr } from "@/lib/query/promql/ast";
import { durationSeconds, parsePromQl } from "@/lib/query/promql/parse";
import { OTEL_METRICS, kindOf, staticSource, type ResolvedSource } from "@/lib/query/sources";
import { buildFetchSql, columnLabels, type BuiltSql, type FetchPlan, type Reveal } from "@/lib/query/sql";

// SHIELD: query engine — one request: named queries (PromQL or the builder's
// form) and formulas over them, on one time grid.
//
// Request (POST /api/query):
//   { start, end, step }   a range query: RFC 3339 or epoch seconds, step in
//                          seconds or as a duration ("1m"); or { time } (or
//                          `instant: true` with `end`) for one instant
//   queries: [{ name: "A", type: "promql", expr }
//            | { name: "B", type: "builder", source, filters, fn, range, aggregate, by }]
//   formulas: [{ name: "F1", expr: "A / B * 100", fill: "none" | "zero" | "previous" }]
//   Any of them `hidden: true` to compute without returning it.
// Response: { data: { times: [ms…], step: ms, results: [{ name, kind, expr,
//   series: [{ labels, values: [number | null | "NaN" | "+Inf" | "-Inf"] }] }] } }

export type QueryInput = { name: string; expr: string; hidden: boolean; type: "promql" | "builder" };
export type FormulaInput = { name: string; expr: string; fill: "none" | "zero" | "previous"; hidden: boolean };
export type QueryRequest = { startMs: number; endMs: number; stepMs: number; instant: boolean; queries: QueryInput[]; formulas: FormulaInput[] };

export type ResultValue = number | null | "NaN" | "+Inf" | "-Inf";
export type QueryResult = { name: string; kind: "query" | "formula"; expr: string; series: { labels: Labels; values: ResultValue[] }[] };
export type QueryResponse = { times: number[]; step: number; results: QueryResult[] };

export type RunDeps = {
	tenant: string;
	principal: QueryPrincipal;
	reveal: Reveal;
	salt: string;
	/** Runs one parameterised read; returns its rows. */
	fetch: (built: BuiltSql) => Promise<Record<string, unknown>[]>;
	otelCatalog: () => Promise<OtelMetric[]>;
	/** Whether the hourly span rollup holds every hour of a read (trace-rollups/coverage.ts). */
	rollupCovers?: (fromMs: number, toMs: number) => Promise<boolean>;
	signal?: AbortSignal;
};

const NAME = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const ALLOWED_KEYS = new Set(["start", "end", "step", "time", "instant", "queries", "formulas", "workspace"]);
const m = () => getMessage();
const malformed = (detail?: string) => new QueryError(400, "malformed", detail ?? m().QUERY_MALFORMED);

function timeMs(value: unknown): number {
	if (typeof value === "number" && Number.isFinite(value)) return Math.round(value * 1000);
	if (typeof value === "string" && value.trim()) {
		const trimmed = value.trim();
		if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.round(Number(trimmed) * 1000);
		const parsed = Date.parse(trimmed);
		if (Number.isFinite(parsed)) return parsed;
	}
	throw malformed(m().QUERY_BAD_TIME);
}

/** Validate a request body; throws 400 for anything that is not a well-formed request. */
export function parseQueryRequest(body: unknown, now = Date.now()): QueryRequest {
	if (!body || typeof body !== "object" || Array.isArray(body)) throw malformed();
	const b = body as Record<string, unknown>;
	for (const key of Object.keys(b)) if (!ALLOWED_KEYS.has(key)) throw malformed(m().QUERY_UNKNOWN_FIELD(key.slice(0, 64)));
	const instant = b.instant === true || (b.time !== undefined && b.start === undefined);
	let startMs: number;
	let endMs: number;
	let stepMs: number;
	if (instant) {
		endMs = b.time !== undefined ? timeMs(b.time) : b.end !== undefined ? timeMs(b.end) : now;
		startMs = endMs;
		stepMs = 60_000;
	} else {
		endMs = b.end !== undefined ? timeMs(b.end) : now;
		startMs = b.start !== undefined ? timeMs(b.start) : endMs - 3_600_000;
		if (b.step === undefined) stepMs = Math.max(QUERY_LIMITS.minStepMs, Math.ceil((endMs - startMs) / 250 / 1000) * 1000);
		else if (typeof b.step === "number") stepMs = Math.round(b.step * 1000);
		else if (typeof b.step === "string") stepMs = Math.round(durationSeconds(b.step) * 1000);
		else throw malformed(m().QUERY_BAD_STEP);
		if (!Number.isFinite(stepMs) || stepMs <= 0) throw malformed(m().QUERY_BAD_STEP);
	}
	if (endMs - startMs > QUERY_LIMITS.maxSpanMs) throw new QueryError(400, "limit", m().QUERY_SPAN_TOO_LONG(Math.round(QUERY_LIMITS.maxSpanMs / 86_400_000)));

	if (!Array.isArray(b.queries) || !b.queries.length) throw malformed(m().QUERY_NO_QUERIES);
	if (b.queries.length > QUERY_LIMITS.maxQueries) throw new QueryError(400, "limit", m().QUERY_TOO_MANY_QUERIES(QUERY_LIMITS.maxQueries));
	const formulasRaw = b.formulas ?? [];
	if (!Array.isArray(formulasRaw)) throw malformed();
	if (formulasRaw.length > QUERY_LIMITS.maxFormulas) throw new QueryError(400, "limit", m().QUERY_TOO_MANY_FORMULAS(QUERY_LIMITS.maxFormulas));

	const names = new Set<string>();
	const named = (value: unknown): string => {
		if (typeof value !== "string" || !NAME.test(value)) throw malformed(m().QUERY_BAD_NAME);
		if (names.has(value)) throw malformed(m().QUERY_DUPLICATE_NAME(value));
		names.add(value);
		return value;
	};
	const queries = b.queries.map((raw): QueryInput => {
		if (!raw || typeof raw !== "object") throw malformed();
		const q = raw as Record<string, unknown>;
		const name = named(q.name);
		const hidden = q.hidden === true;
		try {
			if (q.type === "builder") return { name, type: "builder", hidden, expr: builderToPromQl(q) };
			if (q.type !== undefined && q.type !== "promql") throw malformed(m().QUERY_BAD_TYPE);
			if (typeof q.expr !== "string") throw malformed(m().QUERY_PARSE_EMPTY);
			return { name, type: "promql", hidden, expr: q.expr };
		} catch (err) {
			throw isQueryError(err) ? err.withRef(name) : err;
		}
	});
	const formulas = formulasRaw.map((raw): FormulaInput => {
		if (!raw || typeof raw !== "object") throw malformed();
		const f = raw as Record<string, unknown>;
		const name = named(f.name);
		if (typeof f.expr !== "string" || !f.expr.trim()) throw malformed(m().QUERY_PARSE_EMPTY).withRef(name);
		const fill = f.fill ?? "none";
		if (fill !== "none" && fill !== "zero" && fill !== "previous") throw malformed(m().QUERY_BAD_FILL).withRef(name);
		return { name, expr: f.expr, fill, hidden: f.hidden === true };
	});
	return { startMs, endMs, stepMs, instant, queries, formulas };
}

/** Every metric name the queries read, resolved to sources; each query's sources are authorised before anything is read. */
async function resolveSources(queries: QueryInput[], trees: Expr[], deps: RunDeps): Promise<Map<string, ResolvedSource | null>> {
	const resolved = new Map<string, ResolvedSource | null>();
	const otelNames = new Set<string>();
	for (let i = 0; i < trees.length; i++) {
		const names = Array.from(new Set(selectorsOf(trees[i]).map((s) => s.sel.metric)));
		const access = [];
		let otel: string | null = null;
		for (const name of names) {
			const fixed = staticSource(name);
			if (fixed) {
				resolved.set(name, { type: "static", source: fixed });
				access.push(accessOfSource({ type: "static", source: fixed }));
			} else {
				otelNames.add(name);
				otel ??= name;
			}
		}
		// Any other name is an OTel metric: access is checked before the
		// catalog is read, so a refused caller learns nothing about which exist.
		if (otel) access.push({ name: otel, workspace: OTEL_METRICS.workspace, module: OTEL_METRICS.module, permission: OTEL_METRICS.permission });
		try {
			await authorizeAccess(deps.principal, access);
		} catch (err) {
			throw isQueryError(err) ? err.withRef(queries[i].name) : err;
		}
	}
	if (otelNames.size) {
		const catalog = await deps.otelCatalog();
		for (const name of Array.from(otelNames)) resolved.set(name, resolveOtel(name, catalog));
	}
	return resolved;
}

const num = (v: unknown) => {
	const n = Number(v);
	return Number.isFinite(n) ? n : 0;
};

/** Rows of one read as series of buckets. */
export function decodeRows(plan: FetchPlan, rows: Record<string, unknown>[]): FetchedSeries[] {
	const names = columnLabels(plan);
	const bySeries = new Map<string, FetchedSeries>();
	for (const row of rows) {
		const labels: Labels = {};
		if (names) {
			names.forEach((name, i) => {
				const value = row[`l${i}`];
				if (value !== undefined && value !== null && value !== "") labels[name] = String(value);
			});
		} else {
			const pairs = Array.isArray(row.l0) ? (row.l0 as unknown[]) : [];
			for (const pair of pairs) {
				const [k, v] = Array.isArray(pair) ? pair : [(pair as Record<string, unknown>)?.["1"], (pair as Record<string, unknown>)?.["2"]];
				if (typeof k === "string" && k && k !== "__name__" && v !== undefined && v !== null && v !== "") labels[k] = String(v);
			}
		}
		const key = JSON.stringify(Object.entries(labels).sort(([a], [b]) => (a < b ? -1 : 1)));
		const series = bySeries.get(key) ?? { labels, buckets: new Array(plan.nb).fill(null) };
		const b = Math.floor(num(row.b));
		if (b >= 0 && b < plan.nb) {
			const bucket: Bucket = { sv: num(row.sv), sd: num(row.sd), c: num(row.c), mn: num(row.mn), mx: num(row.mx), lv: num(row.lv), ld: num(row.ld), ldt: num(row.ldt) };
			series.buckets[b] = bucket;
		}
		bySeries.set(key, series);
	}
	return Array.from(bySeries.values());
}

async function readSelectors(selectors: PlannedSelector[], grid: Grid, deps: RunDeps): Promise<Map<SelectorExpr | RangeExpr, SelectorRead>> {
	const reads = new Map<SelectorExpr | RangeExpr, SelectorRead>();
	await Promise.all(
		selectors.map(async (s) => {
			if (!s.plan) {
				reads.set(s.node, { kind: "gauge", fn: s.fn, rangeMs: s.rangeMs, gMs: s.rangeMs, pushed: false, series: [] });
				return;
			}
			const plan = s.plan;
			const source = plan.source;
			if (source.type === "static" && source.source.rollup && deps.rollupCovers && plan.groupBy) {
				const rollupLabels = Object.keys(source.source.rollup.labels);
				const labelsFit = [...plan.groupBy, ...plan.matchers.map((mm) => mm.label)].every((l) => rollupLabels.includes(l));
				const aligned = plan.gMs % 3_600_000 === 0 && plan.originMs % 3_600_000 === 0;
				if (labelsFit && aligned && (await deps.rollupCovers(plan.originMs, plan.originMs + plan.nb * plan.gMs))) plan.useRollup = true;
			}
			const built = buildFetchSql(plan, QUERY_LIMITS.maxFetchRows, { tenant: deps.tenant, salt: deps.salt });
			const rows = await deps.fetch(built);
			if (rows.length > QUERY_LIMITS.maxFetchRows) throw new QueryError(400, "limit", m().QUERY_READ_TOO_WIDE(s.node.metric));
			reads.set(s.node, { kind: kindOf(source), fn: s.fn, rangeMs: s.rangeMs, gMs: plan.gMs, pushed: !!plan.groupBy, series: decodeRows(plan, rows) });
		})
	);
	return reads;
}

function asSeries(value: Value, steps: number): Series[] {
	if (value.t === "vector") return value.series;
	if (value.t === "scalar") return [{ labels: {}, values: value.values.slice(0, steps) }];
	throw new QueryError(400, "parse", m().QUERY_EXPECTED_VECTOR("string"));
}

const outValue = (v: number | null): ResultValue => (v === null ? null : Number.isNaN(v) ? "NaN" : v === Infinity ? "+Inf" : v === -Infinity ? "-Inf" : v);

function filled(series: Series[], fill: FormulaInput["fill"]): Series[] {
	if (fill === "none") return series;
	return series.map((s) => {
		let last: number | null = null;
		return {
			labels: s.labels,
			values: s.values.map((v) => {
				if (v !== null) {
					last = v;
					return v;
				}
				return fill === "zero" ? 0 : last;
			}),
		};
	});
}

/** A formula's tree: names of queries and earlier formulas, numbers, operators and instant functions. */
function checkFormula(expr: Expr, known: ReadonlySet<string>): void {
	for (const { sel, fn } of selectorsOf(expr)) {
		if (sel.t === "range" || fn) throw new QueryError(400, "formula", m().QUERY_FORMULA_NO_RANGE);
		if (sel.matchers.length || sel.offset) throw new QueryError(400, "formula", m().QUERY_FORMULA_PLAIN_NAMES);
		if (!known.has(sel.metric)) throw new QueryError(400, "formula", m().QUERY_FORMULA_UNKNOWN(sel.metric));
	}
}

/** Run a validated request. */
export async function runQueries(request: QueryRequest, deps: RunDeps): Promise<QueryResponse> {
	const grid = gridOf(request.startMs, request.endMs, request.stepMs, request.instant);
	const steps = grid.times.length;
	const trees = request.queries.map((q) => {
		try {
			return parsePromQl(q.expr);
		} catch (err) {
			throw isQueryError(err) ? err.withRef(q.name) : err;
		}
	});
	const sources = await resolveSources(request.queries, trees, deps);
	const values = new Map<string, Series[]>();
	const results: QueryResult[] = [];

	for (let i = 0; i < request.queries.length; i++) {
		const q = request.queries[i];
		try {
			const plan = planQuery(trees[i], grid, sources, deps.reveal);
			const reads = await readSelectors(plan.selectors, grid, deps);
			const ctx: EvalContext = {
				times: grid.times,
				stepMs: grid.stepMs,
				read: (node) => {
					const read = reads.get(node);
					if (!read) throw new QueryError(503, "unavailable", m().QUERY_INTERNAL);
					return read;
				},
				pushed: plan.pushed,
				maxSeries: QUERY_LIMITS.maxSeries,
			};
			const series = asSeries(evalExpr(trees[i], ctx), steps);
			values.set(q.name, series);
			if (!q.hidden) results.push({ name: q.name, kind: "query", expr: q.expr, series: series.map((s) => ({ labels: s.labels, values: s.values.map(outValue) })) });
		} catch (err) {
			throw isQueryError(err) ? err.withRef(q.name) : err;
		}
	}

	const known = new Set(values.keys());
	for (const f of request.formulas) {
		try {
			const tree = parsePromQl(f.expr);
			checkFormula(tree, known);
			const ctx: EvalContext = {
				times: grid.times,
				stepMs: grid.stepMs,
				read: (node) => ({ t: "vector", series: filled(values.get(node.metric) ?? [], f.fill) }),
				pushed: new Map(),
				maxSeries: QUERY_LIMITS.maxSeries,
			};
			const series = asSeries(evalExpr(tree, ctx), steps);
			values.set(f.name, series);
			known.add(f.name);
			if (!f.hidden) results.push({ name: f.name, kind: "formula", expr: f.expr, series: series.map((s) => ({ labels: s.labels, values: s.values.map(outValue) })) });
		} catch (err) {
			throw isQueryError(err) ? err.withRef(f.name) : err;
		}
	}
	return { times: grid.times, step: grid.stepMs, results };
}
