import getMessage from "@/constants/messages";
import { DASHBOARD_LIMITS, GRID, placeBelow, type GridPos, type PanelOptions, type ThresholdColor, type Unit, type VizType } from "@/lib/query-dashboards/definition";
import { VARIABLE_LIMITS, type QdVariable } from "@/lib/query-dashboards/variables";
import { metricFamily } from "@/lib/migration/datadog-metrics";
import { Unmapped, countQuery, newContext, splitQueries, translateDatadogQuery, type DdVariable, type Note } from "@/lib/migration/datadog-query";
import type { DashboardPlan, Detected, ItemStatus, MigratedFormula, MigratedQuery, PanelItem } from "@/lib/migration/types";

// SHIELD: migration — a Datadog dashboard export (the JSON from Dashboard →
// Export, or GET /api/v1/dashboard/{id}) as a query dashboard (#956).
//
// Widgets become panels: timeseries → timeseries (bars → bar, areas →
// stacked), query_value → stat, toplist → bar, query_table → table, heatmap
// and distribution → heatmap, sunburst → pie, change → stat. Groups are
// flattened in place. Each request's queries (legacy `q`, or the
// formulas-and-functions `queries` + `formulas`) are translated by
// datadog-query.ts; logs and spans queries that count a search become
// log_records_total and spans_total. Template variables become dashboard
// variables. Everything else is listed with a reason. Pure.

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown, max = 500): string => (typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").slice(0, max) : "");
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);

const m = () => getMessage();

const QUERY_NAME = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const VAR_NAME = /^[a-z][a-z0-9_]{0,31}$/;

const TEXT_WIDGETS = new Set(["note", "free_text", "image", "iframe"]);
const MONITOR_WIDGETS = new Set(["check_status", "manage_status", "alert_graph", "alert_value", "monitor_summary", "slo", "slo_list"]);
const VIZ: Record<string, VizType> = {
	timeseries: "timeseries",
	query_value: "stat",
	toplist: "bar",
	query_table: "table",
	heatmap: "heatmap",
	distribution: "heatmap",
	sunburst: "pie",
	change: "stat",
};
const REDUCERS: Record<string, PanelOptions["reduce"]> = { avg: "avg", mean: "avg", last: "last", sum: "sum", min: "min", max: "max" };
const UNITS: Record<string, Unit> = {
	percent: "percent",
	percent_nano: "percent",
	byte: "bytes",
	kibibyte: "bytes",
	mebibyte: "bytes",
	second: "seconds",
	millisecond: "milliseconds",
	dollar: "usd",
	request: "reqps",
};

/** A Datadog palette's color as a threshold color. */
function paletteColor(palette: string): ThresholdColor {
	if (/red/.test(palette)) return "error";
	if (/yellow|orange/.test(palette)) return "warning";
	return "success";
}

/** A dashboard variable name from a Datadog one. */
export function variableName(name: string, taken: Set<string>): string {
	let base = name
		.toLowerCase()
		.replace(/[^a-z0-9_]/g, "_")
		.replace(/^[^a-z]+/, "")
		.slice(0, 28);
	if (!VAR_NAME.test(base)) base = "var";
	let out = base;
	for (let i = 2; taken.has(out); i++) out = `${base}_${i}`;
	taken.add(out);
	return out;
}

export function datadogVariables(raw: unknown, notes: string[]): { dd: DdVariable[]; ours: QdVariable[] } {
	const dd: DdVariable[] = [];
	const ours: QdVariable[] = [];
	const taken = new Set<string>();
	for (const tv of arr(raw).slice(0, 50)) {
		if (!isObj(tv)) continue;
		const name = str(tv.name, 80);
		if (!name) continue;
		const prefix = str(tv.prefix, 128) || null;
		const values = Array.from(
			new Set(
				[...arr(tv.available_values), ...arr(tv.defaults), tv.default]
					.map((v) => str(v, VARIABLE_LIMITS.valueLength).trim())
					.filter((v) => v && v !== "*")
			)
		).slice(0, VARIABLE_LIMITS.options);
		if (ours.length >= VARIABLE_LIMITS.variables || !values.length) {
			// Without listed values a custom variable has nothing to offer: its filters read as "all".
			dd.push({ name, prefix, ours: "" });
			notes.push(m().MIG_NOTE_VARIABLE_ALL(name));
			continue;
		}
		const ourName = variableName(name, taken);
		dd.push({ name, prefix, ours: ourName });
		ours.push({ name: ourName, label: name.slice(0, VARIABLE_LIMITS.labelLength), kind: "custom", values, multi: false, includeAll: true });
	}
	return { dd, ours };
}

type Flat = { def: Obj; layout: Obj | null; offsetX: number; offsetY: number; title: string };

function flatten(widgets: unknown, out: Flat[], offsetX = 0, offsetY = 0, depth = 0, prefix = ""): void {
	if (depth > 4) return;
	for (const w of arr(widgets)) {
		if (out.length >= 400) return;
		if (!isObj(w) || !isObj(w.definition)) continue;
		const def = w.definition;
		const layout = isObj(w.layout) ? w.layout : null;
		if (def.type === "group") {
			const gx = offsetX + (num(layout?.x) ?? 0);
			const gy = offsetY + (num(layout?.y) ?? 0);
			flatten(def.widgets, out, gx, gy, depth + 1, str(def.title, 80) || prefix);
			continue;
		}
		out.push({ def, layout, offsetX, offsetY, title: str(def.title, DASHBOARD_LIMITS.title) || prefix });
	}
}

function gridOf(f: Flat, placed: PanelItem[], ordered: boolean): GridPos {
	if (ordered && f.layout && num(f.layout.width) !== null) {
		const w = Math.max(GRID.minW, Math.min(GRID.cols, Math.round(num(f.layout.width) ?? GRID.defaultW)));
		const x = Math.max(0, Math.min(GRID.cols - w, Math.round(f.offsetX + (num(f.layout.x) ?? 0))));
		const y = Math.max(0, Math.round((f.offsetY + (num(f.layout.y) ?? 0)) * 4));
		const h = Math.max(GRID.minH, Math.min(GRID.maxH, Math.round((num(f.layout.height) ?? 2) * 4)));
		return { x, y, w, h };
	}
	return placeBelow(placed);
}

type Acc = { detected: Detected; custom: Set<string> };

function noteMetrics(metrics: string[], acc: Acc) {
	for (const name of metrics) {
		const family = metricFamily(name);
		if (family === "host") acc.detected.hostMetrics = true;
		else if (family === "container") acc.detected.containers = true;
		else if (family === "kubernetes") acc.detected.kubernetes = true;
		else if (family === "apm") acc.detected.apm = true;
		else if (family === "integration") {
			const prefix = name.split(".")[0];
			if (!acc.detected.integrations.includes(prefix)) acc.detected.integrations.push(prefix);
		} else if (acc.custom.size < 50) acc.custom.add(name);
	}
}

type QueryOutcome = { queries: MigratedQuery[]; formulas: MigratedFormula[]; notes: Note[]; reduce?: PanelOptions["reduce"]; unit?: Unit; thresholds: PanelOptions["thresholds"] };

function uniqueName(wanted: string, taken: Set<string>, fallback: string): string {
	let name = QUERY_NAME.test(wanted) && !taken.has(wanted) ? wanted : fallback;
	for (let i = 2; taken.has(name); i++) name = `${fallback}_${i}`;
	taken.add(name);
	return name;
}

function translateOne(text: string, name: string, variables: DdVariable[], notes: Note[], acc: Acc, refs?: Set<string>): MigratedQuery {
	try {
		const t = translateDatadogQuery(text, { variables, refs });
		notes.push(...t.notes);
		noteMetrics(t.metrics, acc);
		return { name, original: text, expr: t.expr };
	} catch (err) {
		if (err instanceof Unmapped) return { name, original: text, expr: null, reason: err.reason, aiCandidate: err.aiCandidate };
		throw err;
	}
}

/** A logs or spans query of the formulas-and-functions format. */
function eventQuery(q: Obj, source: "logs" | "spans", name: string, variables: DdVariable[], notes: Note[], acc: Acc): MigratedQuery {
	const search = isObj(q.search) ? str(q.search.query, 2_000) : "";
	const compute = isObj(q.compute) ? q.compute : {};
	const aggregation = str(compute.aggregation, 40) || "count";
	const groupBy = arr(q.group_by)
		.map((g) => (isObj(g) ? str(g.facet, 128) : ""))
		.filter(Boolean);
	const original = `${source}("${search}")${groupBy.length ? ` by {${groupBy.join(",")}}` : ""}.${aggregation}`;
	if (source === "logs") acc.detected.logs = true;
	else acc.detected.apm = true;
	if (aggregation !== "count") return { name, original, expr: null, reason: m().MIG_REASON_AGGREGATION(aggregation), aiCandidate: false };
	try {
		const ctx = newContext({ variables });
		const expr = countQuery(source, search, groupBy, ctx, true);
		notes.push(...ctx.notes);
		return { name, original, expr };
	} catch (err) {
		if (err instanceof Unmapped) return { name, original, expr: null, reason: err.reason, aiCandidate: err.aiCandidate };
		throw err;
	}
}

function requestsOf(def: Obj, variables: DdVariable[], acc: Acc): QueryOutcome {
	const out: QueryOutcome = { queries: [], formulas: [], notes: [], thresholds: [] };
	const taken = new Set<string>();
	const requests = Array.isArray(def.requests) ? def.requests : [];
	for (const r of requests) {
		if (!isObj(r)) continue;
		if (typeof r.q === "string") {
			for (const text of splitQueries(r.q)) out.queries.push(translateOne(text, uniqueName("", taken, `q${out.queries.length + 1}`), variables, out.notes, acc));
		} else if (Array.isArray(r.queries)) {
			// Formulas-and-functions: named queries, and formulas over them.
			const rename = new Map<string, string>();
			const own: MigratedQuery[] = [];
			for (const q of r.queries) {
				if (!isObj(q)) continue;
				const ddName = str(q.name, 64);
				const name = uniqueName(ddName, taken, `q${out.queries.length + own.length + 1}`);
				if (ddName) rename.set(ddName, name);
				const ds = str(q.data_source, 40) || "metrics";
				if (ds === "metrics") own.push(translateOne(str(q.query, 4_000), name, variables, out.notes, acc));
				else if (ds === "logs" || ds === "spans") own.push(eventQuery(q, ds, name, variables, out.notes, acc));
				else own.push({ name, original: str(q.query, 4_000) || ds, expr: null, reason: m().MIG_REASON_DATA_SOURCE(ds), aiCandidate: false });
				const aggregator = str(q.aggregator, 20);
				if (aggregator && REDUCERS[aggregator]) out.reduce = REDUCERS[aggregator];
			}
			const formulas = arr(r.formulas).filter(isObj);
			for (const f of formulas) {
				const text = str(f.formula, 2_000);
				let rewritten = text;
				// Query names in a formula become the engine's names.
				for (const [from, to] of rename) if (from !== to) rewritten = rewritten.replace(new RegExp(`\\b${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g"), to);
				const name = uniqueName(str(f.alias, 32).replace(/[^A-Za-z0-9_]/g, "_"), taken, `f${out.formulas.length + 1}`);
				try {
					const t = translateDatadogQuery(rewritten, { variables, refs: new Set(own.map((q) => q.name)) });
					out.notes.push(...t.notes);
					out.formulas.push({ name, original: text, expr: t.expr });
				} catch (err) {
					if (!(err instanceof Unmapped)) throw err;
					out.formulas.push({ name, original: text, expr: null, reason: err.reason });
				}
				const unit = isObj(f.number_format) && isObj(f.number_format.unit) ? str(f.number_format.unit.unit_name, 40) : "";
				if (unit && UNITS[unit]) out.unit = UNITS[unit];
			}
			// With formulas, Datadog shows the formulas and not the queries.
			for (const q of own) out.queries.push(formulas.length ? { ...q, hidden: true } : q);
		} else if (isObj(r.log_query) || isObj(r.apm_query)) {
			const source = isObj(r.log_query) ? "logs" : "spans";
			const q = (r.log_query ?? r.apm_query) as Obj;
			out.queries.push(eventQuery(q, source, uniqueName("", taken, `q${out.queries.length + 1}`), variables, out.notes, acc));
		} else {
			out.queries.push({ name: uniqueName("", taken, `q${out.queries.length + 1}`), original: JSON.stringify(Object.keys(r)).slice(0, 200), expr: null, reason: m().MIG_REASON_REQUEST_SHAPE, aiCandidate: false });
		}
		if (typeof r.aggregator === "string" && REDUCERS[r.aggregator]) out.reduce = REDUCERS[r.aggregator];
		for (const c of arr(r.conditional_formats)) {
			if (!isObj(c) || out.thresholds.length >= DASHBOARD_LIMITS.thresholds) continue;
			const value = num(c.value);
			if (value === null) continue;
			out.thresholds.push({ value, color: paletteColor(str(c.palette, 60)) });
		}
	}
	return out;
}

function statusOf(queries: MigratedQuery[], formulas: MigratedFormula[], notes: Note[]): { status: ItemStatus; reason?: string } {
	const visible = formulas.length ? formulas : queries;
	const failed = [...queries.filter((q) => !q.expr), ...formulas.filter((f) => !f.expr)];
	if (!queries.length) return { status: "unsupported", reason: m().MIG_REASON_NO_QUERIES };
	if (failed.length) return { status: "unsupported", reason: failed[0].reason ?? m().MIG_REASON_NO_QUERIES };
	if (!visible.length) return { status: "unsupported", reason: m().MIG_REASON_NO_QUERIES };
	if (queries.some((q) => q.ai)) return { status: "review" };
	return { status: notes.some((n) => n.approximate) ? "review" : "ok" };
}

/** A Datadog dashboard export as a dashboard plan. */
export function planDatadogDashboard(raw: Obj, index: number, detected: Detected): DashboardPlan {
	const notes: string[] = [];
	const key = `dd-${index}`;
	const { dd, ours } = datadogVariables(raw.template_variables, notes);
	const flat: Flat[] = [];
	flatten(raw.widgets, flat);
	const ordered = raw.layout_type !== "free";
	if (!ordered) notes.push(m().MIG_NOTE_FREE_LAYOUT);
	const acc: Acc = { detected, custom: new Set(detected.customMetrics) };
	const panels: PanelItem[] = [];
	flat.forEach((f, i) => {
		const type = str(f.def.type, 40) || "unknown";
		const id = `w${i + 1}`;
		const base = { id: `${key}/${id}`, title: f.title || m().MIG_UNTITLED_PANEL(i + 1), originalType: type, queries: [] as MigratedQuery[], formulas: [] as MigratedFormula[], options: {}, notes: [] as string[] };
		if (panels.length >= DASHBOARD_LIMITS.panels) {
			panels.push({ ...base, status: "unsupported", viz: null, grid: placeBelow(panels), reason: m().MIG_REASON_TOO_MANY_PANELS(DASHBOARD_LIMITS.panels) });
			return;
		}
		let reason: string | null = null;
		if (TEXT_WIDGETS.has(type)) reason = m().MIG_REASON_TEXT_WIDGET;
		else if (MONITOR_WIDGETS.has(type)) reason = m().MIG_REASON_MONITOR_WIDGET;
		else if (type === "hostmap") reason = m().MIG_REASON_HOSTMAP;
		else if (!VIZ[type]) reason = m().MIG_REASON_WIDGET_TYPE(type);
		const grid = gridOf(f, panels, ordered);
		if (reason) {
			panels.push({ ...base, status: "unsupported", viz: null, grid, reason });
			return;
		}
		const outcome = requestsOf(f.def, dd, acc);
		const qNotes = [...outcome.notes];
		if (type === "change") qNotes.push({ text: m().MIG_NOTE_CHANGE_WIDGET, approximate: true });
		let queries = outcome.queries;
		if (queries.length > DASHBOARD_LIMITS.queries) {
			queries = queries.slice(0, DASHBOARD_LIMITS.queries);
			qNotes.push({ text: m().MIG_NOTE_TOO_MANY_QUERIES(DASHBOARD_LIMITS.queries), approximate: true });
		}
		const formulas = outcome.formulas.slice(0, DASHBOARD_LIMITS.formulas);
		const requests = arr(f.def.requests).filter(isObj);
		let viz = VIZ[type];
		const display = requests.map((r) => str(r.display_type, 20));
		if (viz === "timeseries" && display.includes("bars")) viz = "bar";
		const options: Partial<PanelOptions> = {};
		if (viz === "timeseries" && display.includes("area")) options.stacked = true;
		if (outcome.reduce) options.reduce = outcome.reduce;
		if (outcome.unit) options.unit = outcome.unit;
		else if (queries.some((q) => /(^|:)system\.cpu\.|percent|pct/.test(q.original))) options.unit = "percent";
		if (outcome.thresholds.length) options.thresholds = outcome.thresholds;
		const precision = num(f.def.precision);
		if (precision !== null && Number.isInteger(precision) && precision >= 0 && precision <= 6) options.decimals = precision;
		if (type === "query_value" && outcome.reduce === "sum" && queries.some((q) => q.expr?.includes("increase("))) qNotes.push({ text: m().MIG_NOTE_TOTAL_COUNTS, approximate: true });
		const { status, reason: why } = statusOf(queries, formulas, qNotes);
		panels.push({
			...base,
			status,
			viz,
			queries,
			formulas,
			options,
			grid,
			notes: Array.from(new Set(qNotes.map((n) => n.text))),
			...(why ? { reason: why } : {}),
		});
	});
	detected.customMetrics = Array.from(acc.custom);
	return { key, source: "datadog", title: str(raw.title, DASHBOARD_LIMITS.title) || m().MIG_UNTITLED_DASHBOARD(index + 1), description: str(raw.description, DASHBOARD_LIMITS.description), panels, variables: ours, notes };
}

export { statusOf as panelStatus };
