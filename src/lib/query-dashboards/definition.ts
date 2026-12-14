import getMessage from "@/constants/messages";
import { BUILDER_OPS, builderToPromQl, type BuilderFilter } from "@/lib/query/builder";
import { QueryDashboardError } from "@/lib/query-dashboards/errors";
import { isRangeId, type RangeId } from "@/lib/query-dashboards/time";
import { parseVariables, substituteVariables, type QdVariable, type VariableSelection } from "@/lib/query-dashboards/variables";

// SHIELD: query dashboards — what a dashboard is: panels on a 12-column grid,
// each a "query" widget whose definition is exactly the query engine's request
// body (named queries in PromQL or the builder's form, formulas, fill; see
// lib/query/run.ts) without the time window, which the dashboard supplies.
//
// This module checks a definition's shape and options and converts between
// the stored form and the editor's rows. The engine's own validator runs on
// the server before a save (validate.ts). Pure and client-safe.

// SHIELD: more panel types — bar gauge, top list, histogram, state timeline
// and scatter draw query answers like the first seven; text (sanitized
// markdown) and the logs and traces lists are panels of their own kind,
// with no engine query.
export const QUERY_VIZ_TYPES = ["timeseries", "bar", "stat", "gauge", "table", "pie", "heatmap", "bargauge", "toplist", "histogram", "state", "scatter"] as const;
export const VIZ_TYPES = [...QUERY_VIZ_TYPES, "text", "logs", "traces"] as const;
export type VizType = (typeof VIZ_TYPES)[number];
export type QueryVizType = (typeof QUERY_VIZ_TYPES)[number];

/** query: an engine query drawn as a chart; text: markdown; list: recent log lines or traces. */
export type PanelKind = "query" | "text" | "list";
export const kindOfViz = (viz: VizType): PanelKind => (viz === "text" ? "text" : viz === "logs" || viz === "traces" ? "list" : "query");
export const isQueryViz = (viz: VizType): viz is QueryVizType => kindOfViz(viz) === "query";
/** The visualizations a panel of a kind may switch between. */
export const vizChoicesFor = (kind: PanelKind): readonly VizType[] => (kind === "query" ? QUERY_VIZ_TYPES : kind === "list" ? (["logs", "traces"] as const) : (["text"] as const));

export const UNITS = ["none", "percent", "seconds", "milliseconds", "bytes", "usd", "reqps", "nanoseconds", "count"] as const;
export type Unit = (typeof UNITS)[number];

export const REDUCERS = ["last", "avg", "sum", "min", "max"] as const;
export type Reducer = (typeof REDUCERS)[number];

export const THRESHOLD_COLORS = ["success", "warning", "error"] as const;
export type ThresholdColor = (typeof THRESHOLD_COLORS)[number];

/** SHIELD: value mappings — show a value (or a range of values) as words, optionally in a color. */
export type ValueMapping =
	| { type: "value"; value: number; text: string; color: ThresholdColor | null }
	| { type: "range"; from: number | null; to: number | null; text: string; color: ThresholdColor | null };

export const LEGEND_PLACEMENTS = ["bottom", "right", "hidden"] as const;
export type LegendPlacement = (typeof LEGEND_PLACEMENTS)[number];

/** SHIELD: logs and traces list panels — what the list shows (the existing Engineering reads). */
export type ListSpec = {
	/** service.name; empty is every service. */
	service: string;
	/** Logs: text the body contains. */
	search: string;
	/** Logs: severities to show; empty is all. */
	severities: string[];
	/** Traces: ok, error or any. */
	status: "any" | "ok" | "error";
	limit: number;
};
export const LIST_SEVERITIES = ["TRACE", "DEBUG", "INFO", "WARN", "ERROR", "FATAL"] as const;
export const DEFAULT_LIST: ListSpec = Object.freeze({ service: "", search: "", severities: [], status: "any", limit: 20 }) as ListSpec;

export type PromQlQuery = { name: string; type: "promql"; expr: string; hidden?: boolean };
export type BuilderQuery = {
	name: string;
	type: "builder";
	source: string;
	filters: BuilderFilter[];
	fn: string | null;
	range: string;
	aggregate: string | null;
	by: string[];
	hidden?: boolean;
};
export type EngineQuery = PromQlQuery | BuilderQuery;
export type EngineFormula = { name: string; expr: string; fill: "none" | "zero" | "previous"; hidden?: boolean };

/** The engine request a panel stands for, without its time window. */
export type PanelQuery = { queries: EngineQuery[]; formulas: EngineFormula[]; step?: number };

export type PanelOptions = {
	unit: Unit;
	/** How stat, gauge, bar, pie and table reduce a series to one number. */
	reduce: Reducer;
	decimals: number | null;
	/** Gauge bounds. */
	min: number | null;
	max: number | null;
	/** Series names: "{{service}}" is the series' service label; empty is every label. */
	legend: string;
	/** Time series: stacked areas instead of lines. */
	stacked: boolean;
	/** Colors on every numeric panel: the color of the highest threshold the value reaches. */
	thresholds: { value: number; color: ThresholdColor }[];
	/** SHIELD: value mappings, applied before the unit on every numeric panel. */
	mappings: ValueMapping[];
	/** SHIELD: legend options — where the series legend goes on time series, scatter and pie. */
	legendPlacement: LegendPlacement;
	/** SHIELD: histogram — how many buckets (when the series are not already `le` buckets). */
	buckets: number | null;
	/** SHIELD: top list and bar gauge — how many rows. */
	limit: number | null;
};

export type GridPos = { x: number; y: number; w: number; h: number };

export type Panel = {
	id: string;
	title: string;
	description: string;
	/** The widget type: an engine query, markdown text or a logs/traces list (follows `viz`). */
	type: PanelKind;
	viz: VizType;
	query: PanelQuery;
	options: PanelOptions;
	/** The panel's own time range; null follows the dashboard's. */
	timeOverride: RangeId | null;
	grid: GridPos;
	/** SHIELD: text panels — markdown, shown sanitized (no raw HTML). */
	markdown?: string;
	/** SHIELD: logs and traces list panels. */
	list?: ListSpec;
};

export type DashboardDefinition = { version: 1; time: RangeId; panels: Panel[]; variables: QdVariable[] };

export const DASHBOARD_LIMITS = Object.freeze({
	panels: 40,
	title: 120,
	description: 500,
	legend: 120,
	thresholds: 5,
	/** The stored definition, as JSON. */
	bytes: 256_000,
	queries: 8,
	formulas: 8,
	exprLength: 4_000,
	mappings: 10,
	mappingText: 60,
	markdown: 8_000,
	listSearch: 200,
	listLimit: 100,
	buckets: 100,
	topLimit: 50,
});

export const GRID = Object.freeze({ cols: 12, rowHeight: 28, minW: 2, minH: 4, maxH: 40, defaultW: 6, defaultH: 9 });

export const DEFAULT_OPTIONS: PanelOptions = Object.freeze({
	unit: "none",
	reduce: "last",
	decimals: null,
	min: null,
	max: null,
	legend: "",
	stacked: false,
	thresholds: [],
	mappings: [],
	legendPlacement: "bottom",
	buckets: null,
	limit: null,
}) as PanelOptions;

const PANEL_ID = /^[A-Za-z0-9_-]{1,40}$/;
const NAME = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const TEXT = /^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/;
const QUERY_KEYS = new Set(["name", "type", "expr", "hidden", "source", "filters", "fn", "range", "aggregate", "by"]);
const FORMULA_KEYS = new Set(["name", "expr", "fill", "hidden"]);

const m = () => getMessage();
const bad = (message: string, panel?: string) => new QueryDashboardError(400, "definition", message, panel);

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function text(value: unknown, max: number, fallback = ""): string {
	if (value === undefined || value === null) return fallback;
	if (typeof value !== "string" || value.length > max || !TEXT.test(value)) throw bad(m().QD_TEXT_INVALID(max));
	return value.trim();
}

const finite = (value: unknown): number | null => (value === null || value === undefined || value === "" ? null : typeof value === "number" && Number.isFinite(value) ? value : NaN);

function int(value: unknown, min: number, max: number): number {
	if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw bad(m().QD_GRID_INVALID);
	return value;
}

/** A panel query's shape (the engine checks the PromQL itself on the server). */
export function parsePanelQuery(input: unknown, panel?: string): PanelQuery {
	if (!isObject(input)) throw bad(m().QD_PANEL_QUERY_INVALID, panel);
	for (const key of Object.keys(input)) if (!["queries", "formulas", "step"].includes(key)) throw bad(m().QD_UNKNOWN_FIELD(key.slice(0, 40)), panel);
	if (!Array.isArray(input.queries) || !input.queries.length || input.queries.length > DASHBOARD_LIMITS.queries) throw bad(m().QD_PANEL_QUERY_INVALID, panel);
	const formulasRaw = input.formulas ?? [];
	if (!Array.isArray(formulasRaw) || formulasRaw.length > DASHBOARD_LIMITS.formulas) throw bad(m().QD_PANEL_QUERY_INVALID, panel);
	const names = new Set<string>();
	const named = (value: unknown) => {
		if (typeof value !== "string" || !NAME.test(value) || names.has(value)) throw bad(m().QD_PANEL_QUERY_NAMES, panel);
		names.add(value);
		return value;
	};
	const queries = input.queries.map((raw): EngineQuery => {
		if (!isObject(raw)) throw bad(m().QD_PANEL_QUERY_INVALID, panel);
		for (const key of Object.keys(raw)) if (!QUERY_KEYS.has(key)) throw bad(m().QD_UNKNOWN_FIELD(key.slice(0, 40)), panel);
		const name = named(raw.name);
		const hidden = raw.hidden === true;
		if (raw.type === "builder") {
			const filters = Array.isArray(raw.filters) ? raw.filters : [];
			const q: BuilderQuery = {
				name,
				type: "builder",
				source: typeof raw.source === "string" ? raw.source : "",
				filters: filters.map((f) => {
					const filter = (isObject(f) ? f : {}) as Record<string, unknown>;
					const op = (BUILDER_OPS as readonly unknown[]).includes(filter.op) ? (filter.op as BuilderFilter["op"]) : "=";
					return { label: typeof filter.label === "string" ? filter.label : "", op, value: typeof filter.value === "string" ? filter.value : "" };
				}),
				fn: typeof raw.fn === "string" && raw.fn ? raw.fn : null,
				range: typeof raw.range === "string" ? raw.range : "",
				aggregate: typeof raw.aggregate === "string" && raw.aggregate ? raw.aggregate : null,
				by: Array.isArray(raw.by) ? raw.by.filter((l): l is string => typeof l === "string") : [],
				...(hidden ? { hidden } : {}),
			};
			// The builder's own check: a form that is not one is refused here.
			try {
				builderToPromQl(q);
			} catch (err) {
				throw bad(`${name}: ${err instanceof Error ? err.message : m().QD_PANEL_QUERY_INVALID}`, panel);
			}
			return q;
		}
		if (raw.type !== undefined && raw.type !== "promql") throw bad(m().QD_PANEL_QUERY_INVALID, panel);
		if (typeof raw.expr !== "string" || !raw.expr.trim() || raw.expr.length > DASHBOARD_LIMITS.exprLength) throw bad(m().QD_PANEL_QUERY_EMPTY(name), panel);
		return { name, type: "promql", expr: raw.expr, ...(hidden ? { hidden } : {}) };
	});
	const formulas = formulasRaw.map((raw): EngineFormula => {
		if (!isObject(raw)) throw bad(m().QD_PANEL_QUERY_INVALID, panel);
		for (const key of Object.keys(raw)) if (!FORMULA_KEYS.has(key)) throw bad(m().QD_UNKNOWN_FIELD(key.slice(0, 40)), panel);
		const name = named(raw.name);
		if (typeof raw.expr !== "string" || !raw.expr.trim() || raw.expr.length > DASHBOARD_LIMITS.exprLength) throw bad(m().QD_PANEL_QUERY_EMPTY(name), panel);
		const fill = raw.fill ?? "none";
		if (fill !== "none" && fill !== "zero" && fill !== "previous") throw bad(m().QD_PANEL_QUERY_INVALID, panel);
		return { name, expr: raw.expr, fill, ...(raw.hidden === true ? { hidden: true } : {}) };
	});
	let step: number | undefined;
	if (input.step !== undefined && input.step !== null) {
		if (typeof input.step !== "number" || !Number.isInteger(input.step) || input.step < 1 || input.step > 86_400) throw bad(m().QD_PANEL_QUERY_INVALID, panel);
		step = input.step;
	}
	return { queries, formulas, ...(step ? { step } : {}) };
}

function parseOptions(input: unknown, panel: string): PanelOptions {
	const o = isObject(input) ? input : {};
	const unit = (UNITS as readonly unknown[]).includes(o.unit) ? (o.unit as Unit) : "none";
	const reduce = (REDUCERS as readonly unknown[]).includes(o.reduce) ? (o.reduce as Reducer) : "last";
	const decimals = finite(o.decimals);
	const min = finite(o.min);
	const max = finite(o.max);
	if ([decimals, min, max].some((x) => Number.isNaN(x))) throw bad(m().QD_OPTIONS_INVALID, panel);
	if (decimals !== null && (!Number.isInteger(decimals) || decimals < 0 || decimals > 6)) throw bad(m().QD_OPTIONS_INVALID, panel);
	if (min !== null && max !== null && min >= max) throw bad(m().QD_OPTIONS_INVALID, panel);
	const thresholdsRaw = Array.isArray(o.thresholds) ? o.thresholds : [];
	if (thresholdsRaw.length > DASHBOARD_LIMITS.thresholds) throw bad(m().QD_OPTIONS_INVALID, panel);
	const thresholds = thresholdsRaw.map((t) => {
		const value = isObject(t) ? finite(t.value) : NaN;
		const color = isObject(t) && (THRESHOLD_COLORS as readonly unknown[]).includes(t.color) ? (t.color as ThresholdColor) : null;
		if (value === null || Number.isNaN(value) || !color) throw bad(m().QD_OPTIONS_INVALID, panel);
		return { value, color };
	});
	const mappingsRaw = o.mappings === undefined || o.mappings === null ? [] : o.mappings;
	if (!Array.isArray(mappingsRaw) || mappingsRaw.length > DASHBOARD_LIMITS.mappings) throw bad(m().QD_OPTIONS_INVALID, panel);
	const mappings = mappingsRaw.map((raw): ValueMapping => {
		if (!isObject(raw)) throw bad(m().QD_OPTIONS_INVALID, panel);
		const label = text(raw.text, DASHBOARD_LIMITS.mappingText);
		if (!label) throw bad(m().QD_OPTIONS_INVALID, panel);
		const color = raw.color === undefined || raw.color === null ? null : (THRESHOLD_COLORS as readonly unknown[]).includes(raw.color) ? (raw.color as ThresholdColor) : undefined;
		if (color === undefined) throw bad(m().QD_OPTIONS_INVALID, panel);
		if (raw.type === "value") {
			const value = finite(raw.value);
			if (value === null || Number.isNaN(value)) throw bad(m().QD_OPTIONS_INVALID, panel);
			return { type: "value", value, text: label, color };
		}
		if (raw.type === "range") {
			const from = finite(raw.from);
			const to = finite(raw.to);
			if (Number.isNaN(from) || Number.isNaN(to) || (from === null && to === null) || (from !== null && to !== null && from > to)) throw bad(m().QD_OPTIONS_INVALID, panel);
			return { type: "range", from, to, text: label, color };
		}
		throw bad(m().QD_OPTIONS_INVALID, panel);
	});
	const legendPlacement = o.legendPlacement === undefined ? "bottom" : (LEGEND_PLACEMENTS as readonly unknown[]).includes(o.legendPlacement) ? (o.legendPlacement as LegendPlacement) : null;
	if (!legendPlacement) throw bad(m().QD_OPTIONS_INVALID, panel);
	const buckets = finite(o.buckets);
	if (Number.isNaN(buckets) || (buckets !== null && (!Number.isInteger(buckets) || buckets < 2 || buckets > DASHBOARD_LIMITS.buckets))) throw bad(m().QD_OPTIONS_INVALID, panel);
	const limit = finite(o.limit);
	if (Number.isNaN(limit) || (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > DASHBOARD_LIMITS.topLimit))) throw bad(m().QD_OPTIONS_INVALID, panel);
	return {
		unit,
		reduce,
		decimals,
		min,
		max,
		legend: text(o.legend, DASHBOARD_LIMITS.legend),
		stacked: o.stacked === true,
		thresholds: thresholds.sort((a, b) => a.value - b.value),
		mappings,
		legendPlacement,
		buckets,
		limit,
	};
}

/** SHIELD: logs and traces list panels — what the list reads; checked here, read through the existing routes. */
export function parseListSpec(input: unknown, panel: string): ListSpec {
	const o = isObject(input) ? input : {};
	for (const key of Object.keys(o)) if (!["service", "search", "severities", "status", "limit"].includes(key)) throw bad(m().QD_UNKNOWN_FIELD(key.slice(0, 40)), panel);
	const service = text(o.service, 200);
	const search = text(o.search, DASHBOARD_LIMITS.listSearch);
	const severitiesRaw = o.severities ?? [];
	if (!Array.isArray(severitiesRaw) || severitiesRaw.some((s) => !(LIST_SEVERITIES as readonly unknown[]).includes(s))) throw bad(m().QD_OPTIONS_INVALID, panel);
	const status = o.status === undefined ? "any" : o.status === "any" || o.status === "ok" || o.status === "error" ? o.status : null;
	if (!status) throw bad(m().QD_OPTIONS_INVALID, panel);
	const limit = o.limit === undefined ? DEFAULT_LIST.limit : o.limit;
	if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > DASHBOARD_LIMITS.listLimit) throw bad(m().QD_OPTIONS_INVALID, panel);
	return { service, search, severities: Array.from(new Set(severitiesRaw as string[])), status, limit };
}

export function parsePanel(input: unknown): Panel {
	if (!isObject(input)) throw bad(m().QD_PANEL_INVALID);
	const id = typeof input.id === "string" && PANEL_ID.test(input.id) ? input.id : null;
	if (!id) throw bad(m().QD_PANEL_INVALID);
	const viz = (VIZ_TYPES as readonly unknown[]).includes(input.viz) ? (input.viz as VizType) : null;
	if (!viz) throw bad(m().QD_PANEL_VIZ_INVALID, id);
	const g = isObject(input.grid) ? input.grid : null;
	if (!g) throw bad(m().QD_GRID_INVALID, id);
	const w = int(g.w, GRID.minW, GRID.cols);
	const grid = { x: int(g.x, 0, GRID.cols - w), y: int(g.y, 0, 10_000), w, h: int(g.h, GRID.minH, GRID.maxH) };
	const timeOverride = input.timeOverride === null || input.timeOverride === undefined ? null : isRangeId(input.timeOverride) ? input.timeOverride : undefined;
	if (timeOverride === undefined) throw bad(m().QD_OPTIONS_INVALID, id);
	// SHIELD: more panel types — the kind follows the visualization; a stated kind must agree.
	const kind = kindOfViz(viz);
	if (input.type !== undefined && input.type !== kind) throw bad(m().QD_PANEL_TYPE_INVALID, id);
	const base = {
		id,
		title: text(input.title, DASHBOARD_LIMITS.title),
		description: text(input.description, DASHBOARD_LIMITS.description),
		viz,
		options: parseOptions(input.options, id),
		timeOverride,
		grid,
	};
	if (kind === "text") {
		const markdown = text(input.markdown, DASHBOARD_LIMITS.markdown);
		return { ...base, type: "text", query: { queries: [], formulas: [] }, markdown };
	}
	if (kind === "list") return { ...base, type: "list", query: { queries: [], formulas: [] }, list: parseListSpec(input.list, id) };
	return { ...base, type: "query", query: parsePanelQuery(input.query, id) };
}

/** A whole definition's shape. Throws a 400 QueryDashboardError naming what is wrong. */
export function parseDefinition(input: unknown): DashboardDefinition {
	if (input === undefined || input === null) return emptyDefinition();
	if (!isObject(input)) throw bad(m().QD_DEFINITION_INVALID);
	for (const key of Object.keys(input)) if (!["version", "time", "panels", "variables"].includes(key)) throw bad(m().QD_UNKNOWN_FIELD(key.slice(0, 40)));
	if (input.version !== undefined && input.version !== 1) throw bad(m().QD_DEFINITION_INVALID);
	const time = input.time === undefined ? "1h" : isRangeId(input.time) ? input.time : null;
	if (!time) throw bad(m().QD_DEFINITION_INVALID);
	const panelsRaw = input.panels ?? [];
	if (!Array.isArray(panelsRaw)) throw bad(m().QD_DEFINITION_INVALID);
	if (panelsRaw.length > DASHBOARD_LIMITS.panels) throw new QueryDashboardError(400, "limit", m().QD_TOO_MANY_PANELS(DASHBOARD_LIMITS.panels));
	const panels = panelsRaw.map(parsePanel);
	const ids = new Set<string>();
	for (const p of panels) {
		if (ids.has(p.id)) throw bad(m().QD_PANEL_DUPLICATE_ID, p.id);
		ids.add(p.id);
	}
	return { version: 1, time, panels, variables: parseVariables(input.variables) };
}

export const emptyDefinition = (): DashboardDefinition => ({ version: 1, time: "1h", panels: [], variables: [] });

/** A new panel id, unique on the dashboard. */
export function newPanelId(existing: Iterable<string>, random: () => number = Math.random): string {
	const taken = new Set(existing);
	for (let i = 0; i < 100; i++) {
		const id = `p-${Math.floor(random() * 36 ** 6)
			.toString(36)
			.padStart(6, "0")}`;
		if (!taken.has(id)) return id;
	}
	return `p-${Date.now().toString(36)}`;
}

/** The first free spot for a panel of this size: below everything, at the left. */
export function placeBelow(panels: readonly Pick<Panel, "grid">[], w: number = GRID.defaultW, h: number = GRID.defaultH): GridPos {
	const bottom = panels.reduce((y, p) => Math.max(y, p.grid.y + p.grid.h), 0);
	// Beside the last row's panels when there is room.
	const lastRow = panels.filter((p) => p.grid.y + p.grid.h === bottom);
	const right = lastRow.reduce((x, p) => Math.max(x, p.grid.x + p.grid.w), 0);
	const top = lastRow.reduce((y, p) => Math.min(y, p.grid.y), bottom);
	if (lastRow.length && right + w <= GRID.cols) return { x: right, y: top, w, h };
	return { x: 0, y: bottom, w, h };
}

/** A copy of a panel, with a new id, placed below the dashboard. */
export function duplicatePanel(panels: readonly Panel[], id: string, copyTitle: (title: string) => string): Panel | null {
	const source = panels.find((p) => p.id === id);
	if (!source) return null;
	return {
		...structuredCloneSafe(source),
		id: newPanelId(panels.map((p) => p.id)),
		title: copyTitle(source.title).slice(0, DASHBOARD_LIMITS.title),
		grid: placeBelow(panels, source.grid.w, source.grid.h),
	};
}

const structuredCloneSafe = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** A layout from the grid applied to the panels (positions only; unknown ids ignored). */
export function applyLayout(panels: readonly Panel[], layout: readonly { i: string; x: number; y: number; w: number; h: number }[]): Panel[] {
	const byId = new Map(layout.map((l) => [l.i, l]));
	return panels.map((p) => {
		const l = byId.get(p.id);
		if (!l) return p;
		const w = Math.max(GRID.minW, Math.min(GRID.cols, Math.round(l.w)));
		const grid = { x: Math.max(0, Math.min(GRID.cols - w, Math.round(l.x))), y: Math.max(0, Math.round(l.y)), w, h: Math.max(GRID.minH, Math.min(GRID.maxH, Math.round(l.h))) };
		return grid.x === p.grid.x && grid.y === p.grid.y && grid.w === p.grid.w && grid.h === p.grid.h ? p : { ...p, grid };
	});
}

/** Keyboard moves and resizes: one grid cell per key press, kept on the grid. */
export function nudge(grid: GridPos, key: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown", resize: boolean): GridPos {
	if (resize) {
		const w = key === "ArrowLeft" ? grid.w - 1 : key === "ArrowRight" ? grid.w + 1 : grid.w;
		const h = key === "ArrowUp" ? grid.h - 1 : key === "ArrowDown" ? grid.h + 1 : grid.h;
		const width = Math.max(GRID.minW, Math.min(GRID.cols - grid.x, w));
		return { ...grid, w: width, h: Math.max(GRID.minH, Math.min(GRID.maxH, h)) };
	}
	const x = key === "ArrowLeft" ? grid.x - 1 : key === "ArrowRight" ? grid.x + 1 : grid.x;
	const y = key === "ArrowUp" ? grid.y - 1 : key === "ArrowDown" ? grid.y + 1 : grid.y;
	return { ...grid, x: Math.max(0, Math.min(GRID.cols - grid.w, x)), y: Math.max(0, y) };
}

// ── The editor's rows ──────────────────────────────────────────────────────

export type BuilderState = { source: string; fn: string; range: string; aggregate: string; by: string; filters: BuilderFilter[] };
export type QueryRow = { name: string; mode: "builder" | "promql"; expr: string; builder: BuilderState; hidden: boolean };
export type FormulaRow = { name: string; expr: string; fill: "none" | "zero" | "previous"; hidden: boolean };

const splitBy = (by: string) =>
	by
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);

/** An editor row as the engine's query. */
export function rowToQuery(row: QueryRow): EngineQuery {
	const hidden = row.hidden ? { hidden: true } : {};
	if (row.mode === "promql") return { name: row.name, type: "promql", expr: row.expr, ...hidden };
	const b = row.builder;
	return { name: row.name, type: "builder", source: b.source, filters: b.filters, fn: b.fn || null, range: b.range, aggregate: b.aggregate || null, by: splitBy(b.by), ...hidden };
}

/** A stored query as an editor row. */
export function queryToRow(q: EngineQuery, defaultRange = "5m"): QueryRow {
	if (q.type === "promql") return { name: q.name, mode: "promql", expr: q.expr, builder: { source: "", fn: "", range: defaultRange, aggregate: "sum", by: "", filters: [] }, hidden: q.hidden === true };
	return {
		name: q.name,
		mode: "builder",
		expr: "",
		builder: { source: q.source, fn: q.fn ?? "", range: q.range || defaultRange, aggregate: q.aggregate ?? "", by: q.by.join(", "), filters: q.filters.map((f) => ({ ...f })) },
		hidden: q.hidden === true,
	};
}

export const formulaToRow = (f: EngineFormula): FormulaRow => ({ name: f.name, expr: f.expr, fill: f.fill, hidden: f.hidden === true });
export const rowToFormula = (f: FormulaRow): EngineFormula => ({ name: f.name, expr: f.expr, fill: f.fill, ...(f.hidden ? { hidden: true } : {}) });

/** The PromQL an engine query stands for. */
export const promqlOf = (q: EngineQuery): string => (q.type === "promql" ? q.expr : builderToPromQl(q));

/**
 * The engine request for one panel over a window, with the dashboard's
 * variables written into its PromQL (variables.ts). Builder queries are sent
 * as the PromQL they stand for, which the engine parses and checks the same way.
 */
export function panelRequest(
	query: PanelQuery,
	window: { start: number; end: number; step: number },
	variables: readonly QdVariable[] = [],
	selection: VariableSelection = {},
	options: Record<string, readonly string[]> = {}
) {
	return {
		start: window.start,
		end: window.end,
		step: query.step ?? window.step,
		queries: query.queries.map((q) => ({ name: q.name, type: "promql" as const, expr: substituteVariables(promqlOf(q), variables, selection, options), ...(q.hidden ? { hidden: true } : {}) })),
		formulas: query.formulas.map((f) => ({ name: f.name, expr: f.expr, fill: f.fill, ...(f.hidden ? { hidden: true } : {}) })),
	};
}


/** SHIELD: drill-down (E17) — a panel's query as a URL value (base64url JSON), for "Open in Query". Pure. */
export function encodePanelQueryParam(q: PanelQuery): string {
	const json = JSON.stringify(q);
	const b64 = typeof btoa === "function" ? btoa(unescape(encodeURIComponent(json))) : Buffer.from(json, "utf8").toString("base64");
	return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The panel query a `?panel=` value carries, validated as a stored one is; null when it is not one. Pure. */
export function decodePanelQueryParam(value: string | null | undefined): PanelQuery | null {
	if (!value || value.length > 16_000 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
	try {
		const b64 = value.replace(/-/g, "+").replace(/_/g, "/");
		const json = typeof atob === "function" ? decodeURIComponent(escape(atob(b64))) : Buffer.from(b64, "base64").toString("utf8");
		return parsePanelQuery(JSON.parse(json));
	} catch {
		return null;
	}
}
