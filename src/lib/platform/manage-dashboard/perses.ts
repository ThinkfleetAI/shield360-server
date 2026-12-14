import { parseAllDocuments, stringify } from "yaml";
import getMessage from "@/constants/messages";
import { toExportDashboardPayload, type DashboardLayoutItem } from "./board-format";
import { fromPersesSql, outputColumns, toPersesSql, withoutSectionTags } from "./perses-sql";
import { parseVariables, type DashboardVariable } from "./variables";
import { MAX_WIDGET_SQL_LENGTH, validateWidgetSql } from "./widget-sql-safety";

// SHIELD: dashboards as code — Shield360 dashboards as Perses dashboards
// (perses.dev, the CNCF dashboard-as-code format Dash0 uses), and back.
//
//   kind: Dashboard
//   metadata: { name, project }
//   spec:
//     display: { name, description }
//     variables: [ListVariable with a StaticListVariable plugin]
//     panels: { <key>: { kind: Panel, spec: { display, plugin: { kind, spec }, queries } } }
//     layouts: [ { kind: Grid, spec: { items: [ { x, y, width, height, content: { $ref } } ] } } ]
//
// What maps, and how:
//   widget        Perses panel plugin
//   LINE_CHART    TimeSeriesChart
//   AREA_CHART    TimeSeriesChart with visual.areaOpacity
//   BAR_CHART     BarChart
//   PIE_CHART     PieChart
//   STAT_CARD     StatChart
//   TABLE         Table
//   MARKDOWN      Markdown (spec.text)
// Queries: a widget's ClickHouse SQL is a ClickHouseTimeSeriesQuery (perses/plugins
// clickhouse); the time range placeholders are swapped (perses-sql.ts).
// PromQL, TraceQL, LogQL and every other query language are not imported:
// Shield360 widgets run ClickHouse SQL and have no engine for them.
// Layout: Perses's grid is 24 columns with 30 px rows; Shield360's is 4 columns
// with 150 px rows, so x and width scale by 6 and y and height by 5.
//
// Perses checks each plugin's spec against a closed schema, so export writes
// only fields those schemas define. What a Shield360 widget has and Perses does
// not (a stat card's prefix, a chart's colors) is said in a note, not smuggled
// into the file. Parsing an import is strict and bounded like the alert rule
// files: one YAML or JSON document, no aliases, no duplicate keys, size and
// count caps.

export const PERSES_MAX_BYTES = 1024 * 1024;
export const PERSES_MAX_PANELS = 100;
const MAX_LAYOUT_ITEMS = 400;
const MAX_MARKDOWN = 50_000;
const COLS = 6;
const ROWS = 5;
const SHIELD_COLS = 4;
const DEFAULT_COLOR = "#F36C06";
const PALETTE = ["#F36C06", "#10b981", "#3b82f6", "#a855f7", "#eab308", "#ef4444"];
const CLICKHOUSE_QUERY = "ClickHouseTimeSeriesQuery";
const CLICKHOUSE_DATASOURCE = "ClickHouseDatasource";
const NAME = /^[a-zA-Z0-9_.-]+$/;
const TIME_LIKE = /(^|_)(time|timestamp|date|day|hour|minute|ts)($|_)/i;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** A DNS-friendly Perses name from a title. */
export function persesName(title: string, fallback: string): string {
	const slug = title
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 75)
		.replace(/-+$/, "");
	return slug && NAME.test(slug) ? slug : fallback;
}

// ------------------------------------------------------------------ export

export type PersesExport = { dashboard: Obj; notes: string[]; skipped: { title: string; reason: string }[] };

type WidgetLike = { id: string; title: string; description: string; type: string; properties: Obj; config: Obj };

function panelOf(widget: WidgetLike, notes: string[]): [string | null, Obj | null] {
	const m = getMessage();
	const title = widget.title || widget.id;
	const p = widget.properties || {};
	const display = { name: title, ...(widget.description ? { description: widget.description } : {}) };
	if (widget.type === "MARKDOWN") {
		return [null, { kind: "Panel", spec: { display, plugin: { kind: "Markdown", spec: { text: str(widget.config?.content) } }, queries: [] } }];
	}
	const sql = str(widget.config?.query);
	if (!sql.trim()) return [widget.config?.structuredQuery ? m.PERSES_EXPORT_STRUCTURED : m.PERSES_EXPORT_NO_QUERY, null];
	const external = typeof widget.config?.sourceId === "string" && widget.config.sourceId && !String(widget.config.sourceId).startsWith("builtin:");
	if (external) return [m.PERSES_EXPORT_STRUCTURED, null];
	const translated = toPersesSql(sql);
	if (translated.unfilled.length) notes.push(m.PERSES_EXPORT_NOTE_PLACEHOLDERS(title, translated.unfilled.join(", ")));

	let plugin: Obj;
	switch (widget.type) {
		case "LINE_CHART":
		case "AREA_CHART": {
			const x = str(p.xAxis);
			if (x && x !== "time") notes.push(m.PERSES_EXPORT_NOTE_TIME_COLUMN(title, x));
			const drawn = widget.type === "AREA_CHART" ? (Array.isArray(p.yAxes) ? p.yAxes.map((y) => str(isObj(y) ? y.key : "")) : []) : [str(p.yAxis)];
			const extra = (outputColumns(sql) || []).filter((c) => c !== x && !drawn.includes(c));
			if (extra.length) notes.push(m.PERSES_EXPORT_NOTE_ALL_SERIES(title, extra.join(", ")));
			plugin = { kind: "TimeSeriesChart", spec: widget.type === "AREA_CHART" ? { visual: { areaOpacity: 0.5, ...(p.stackId ? { stack: "all" } : {}) } } : {} };
			break;
		}
		case "BAR_CHART":
			notes.push(m.PERSES_EXPORT_NOTE_REDUCED(title, m.PERSES_KIND_LABELS.BarChart));
			plugin = { kind: "BarChart", spec: { calculation: "last" } };
			break;
		case "PIE_CHART":
			notes.push(m.PERSES_EXPORT_NOTE_REDUCED(title, m.PERSES_KIND_LABELS.PieChart));
			plugin = { kind: "PieChart", spec: { calculation: "last" } };
			break;
		case "STAT_CARD":
			if (p.prefix || p.suffix || p.trend) notes.push(m.PERSES_EXPORT_NOTE_STAT(title));
			plugin = { kind: "StatChart", spec: { calculation: "last" } };
			break;
		case "TABLE":
			plugin = { kind: "Table", spec: {} };
			break;
		default:
			return [m.PERSES_EXPORT_TYPE(widget.type), null];
	}
	const query = { kind: "TimeSeriesQuery", spec: { plugin: { kind: CLICKHOUSE_QUERY, spec: { datasource: { kind: CLICKHOUSE_DATASOURCE }, query: translated.sql } } } };
	return [null, { kind: "Panel", spec: { display, plugin, queries: [query] } }];
}

/** A board (getBoardLayout's output) as a Perses Dashboard resource. */
export function toPerses(boardLayout: Obj, project: string): PersesExport {
	const m = getMessage();
	const board = toExportDashboardPayload(boardLayout) as { title: string; description: string; layouts: { lg: DashboardLayoutItem[] }; widgets: Record<string, WidgetLike>; variables: DashboardVariable[] };
	const notes: string[] = [];
	const skipped: { title: string; reason: string }[] = [];
	const panels: Obj = {};
	const keyOf = new Map<string, string>();
	const taken = new Set<string>();
	for (const widget of Object.values(board.widgets)) {
		const [reason, panel] = panelOf(widget, notes);
		if (reason || !panel) {
			skipped.push({ title: widget.title || widget.id, reason: reason || "" });
			continue;
		}
		const base = persesName(widget.title || "", "panel").replace(/[.-]/g, "_");
		let key = base;
		for (let i = 2; taken.has(key); i++) key = `${base}_${i}`;
		taken.add(key);
		keyOf.set(widget.id, key);
		panels[key] = panel;
	}
	const items = board.layouts.lg
		.filter((item) => keyOf.has(item.i))
		.sort((a, b) => a.y - b.y || a.x - b.x)
		.map((item) => ({ x: item.x * COLS, y: item.y * ROWS, width: item.w * COLS, height: item.h * ROWS, content: { $ref: `#/spec/panels/${keyOf.get(item.i)}` } }));

	const variables: Obj[] = [];
	for (const v of board.variables) {
		if (v.kind !== "custom" || !v.values?.length) {
			notes.push(m.PERSES_EXPORT_NOTE_VARIABLE(v.name));
			continue;
		}
		variables.push({
			kind: "ListVariable",
			spec: { name: v.name, display: { name: v.label }, allowMultiple: v.multi, allowAllValue: v.includeAll, plugin: { kind: "StaticListVariable", spec: { values: v.values } } },
		});
	}

	const dashboard = {
		kind: "Dashboard",
		metadata: { name: persesName(board.title, "shield360-dashboard"), project },
		spec: {
			display: { name: board.title, ...(board.description ? { description: board.description } : {}) },
			duration: "1h",
			variables,
			panels,
			layouts: [{ kind: "Grid", spec: { items } }],
		},
	};
	return { dashboard, notes, skipped };
}

/** One line of a YAML comment: no line breaks or control characters a title could smuggle in. */
const commentLine = (text: string) => text.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").slice(0, 400);

/** The export as YAML, with what was not exported and every note in the comment at the top. */
export function persesYaml(out: PersesExport, now = new Date()): string {
	const m = getMessage();
	const lines = [
		m.PERSES_EXPORT_HEADER(now.toISOString()),
		m.PERSES_EXPORT_DATASOURCE,
		...(out.skipped.length ? [m.PERSES_EXPORT_SKIPPED_TITLE(out.skipped.length), ...out.skipped.map((s) => `  - ${s.title}: ${s.reason}`)] : []),
		...(out.notes.length ? [m.PERSES_EXPORT_NOTES_TITLE, ...out.notes.map((n) => `  - ${n}`)] : []),
	];
	return `${lines.map((l) => `# ${commentLine(l)}`).join("\n")}\n${stringify(out.dashboard, { aliasDuplicateObjects: false, lineWidth: 0 })}`;
}

// ------------------------------------------------------------------ import

export type PersesPanelPreview = { key: string; title: string; kind: string; ok: boolean; type?: string; reason?: string; notes: string[] };
export type PersesPreview = { title: string; panels: PersesPanelPreview[]; notes: string[]; importable: number };

type ImportWidget = { id: string; title: string; description: string; type: string; properties: Obj; config: Obj };

function readDocument(text: unknown): [string | null, Obj | null] {
	const m = getMessage();
	const bad = (reason: string): [string, null] => [m.PERSES_FILE_INVALID(reason), null];
	if (typeof text !== "string" || !text.trim()) return bad(m.PERSES_FILE_EMPTY);
	if (Buffer.byteLength(text, "utf8") > PERSES_MAX_BYTES) return bad(m.PERSES_FILE_TOO_LARGE(PERSES_MAX_BYTES / 1024));
	let root: unknown;
	try {
		const docs = parseAllDocuments(text, { uniqueKeys: true });
		if (!Array.isArray(docs) || docs.length !== 1) return bad(m.PERSES_FILE_ONE_DOCUMENT);
		const [doc] = docs;
		if (doc.errors.length) return bad(m.PERSES_FILE_NOT_YAML);
		root = doc.toJS({ maxAliasCount: 0 });
	} catch {
		return bad(m.PERSES_FILE_NOT_YAML);
	}
	if (!isObj(root) || root.kind !== "Dashboard" || !isObj(root.spec)) return bad(m.PERSES_FILE_NOT_DASHBOARD);
	return [null, root];
}

function mapPanel(key: string, panel: unknown, knownVariables: Set<string>): { preview: PersesPanelPreview; widget?: ImportWidget } {
	const m = getMessage();
	const spec = isObj(panel) && isObj(panel.spec) ? panel.spec : {};
	const display = isObj(spec.display) ? spec.display : {};
	const title = (str(display.name) || key).trim().slice(0, 200);
	const description = str(display.description).slice(0, 2_000);
	const plugin = isObj(spec.plugin) ? spec.plugin : {};
	const kind = str(plugin.kind);
	const pspec = isObj(plugin.spec) ? plugin.spec : {};
	const notes: string[] = [];
	const refuse = (reason: string) => ({ preview: { key, title, kind, ok: false, reason, notes: [] } });
	const widget = (type: string, properties: Obj, config: Obj) => ({
		preview: { key, title, kind, ok: true, type, notes },
		widget: { id: "", title, description, type, properties, config },
	});

	if (kind === "Markdown") {
		const text = str(pspec.text);
		if (text.length > MAX_MARKDOWN) return refuse(m.PERSES_REASON_TOO_LONG);
		return widget("MARKDOWN", { color: DEFAULT_COLOR }, { content: text });
	}
	const handled = ["TimeSeriesChart", "BarChart", "PieChart", "StatChart", "Table"];
	if (!handled.includes(kind)) return refuse(m.PERSES_REASON_KIND(kind || "?"));

	const queries = Array.isArray(spec.queries) ? spec.queries : [];
	if (queries.length !== 1) return refuse(queries.length ? m.PERSES_REASON_QUERIES(queries.length) : m.PERSES_REASON_NO_QUERY);
	const q = queries[0];
	const qPlugin = isObj(q) && isObj(q.spec) && isObj(q.spec.plugin) ? q.spec.plugin : {};
	const qKind = str(qPlugin.kind);
	if (qKind !== CLICKHOUSE_QUERY) return refuse(m.PERSES_REASON_QUERY_KIND(qKind || "?"));
	const qSpec = isObj(qPlugin.spec) ? qPlugin.spec : {};
	const rawSql = str(qSpec.query);
	if (!rawSql.trim()) return refuse(m.PERSES_REASON_NO_QUERY);
	if (rawSql.length > MAX_WIDGET_SQL_LENGTH) return refuse(m.PERSES_REASON_TOO_LONG);
	const { sql, unfilled } = fromPersesSql(rawSql, knownVariables);
	const check = validateWidgetSql(withoutSectionTags(sql));
	if (!check.valid) return refuse(m.PERSES_REASON_SQL(check.error || ""));
	if (unfilled.length) notes.push(m.PERSES_NOTE_VARIABLES_UNFILLED(unfilled.join(", ")));
	const ds = isObj(qSpec.datasource) ? str(qSpec.datasource.name) : "";
	if (ds) notes.push(m.PERSES_NOTE_DATASOURCE(ds));
	const columns = outputColumns(sql);
	if (!columns) return refuse(m.PERSES_REASON_COLUMNS);
	const config = { query: sql };
	const hasTime = columns.includes("time");

	switch (kind) {
		case "TimeSeriesChart": {
			// Perses charts the column named time. Without one, a time-like column (a Shield360
			// export's request_time) or else the first column is the x axis, and a note says so.
			const x = hasTime ? "time" : columns.find((c) => TIME_LIKE.test(c)) || columns[0];
			if (!hasTime) notes.push(m.PERSES_NOTE_NO_TIME(x));
			const series = columns.filter((c) => c !== x);
			if (!series.length) return refuse(m.PERSES_REASON_COLUMNS);
			const visual = isObj(pspec.visual) ? pspec.visual : {};
			const area = typeof visual.areaOpacity === "number" && visual.areaOpacity > 0;
			if (visual.display === "bar") notes.push(m.PERSES_NOTE_DRAWN_AS_LINES);
			if (series.length === 1 && !area) return widget("LINE_CHART", { xAxis: x, yAxis: series[0], color: DEFAULT_COLOR }, config);
			if (!area) notes.push(m.PERSES_NOTE_AREA);
			return widget(
				"AREA_CHART",
				{ xAxis: x, yAxes: series.map((key, i) => ({ key, color: PALETTE[i % PALETTE.length] })), color: DEFAULT_COLOR, ...(visual.stack ? { stackId: "stack" } : {}) },
				config
			);
		}
		case "BarChart":
		case "PieChart": {
			// Perses reduces each series over time; Shield360 draws one bar or slice per row.
			if (hasTime || columns.length < 2) return refuse(m.PERSES_REASON_ROWS(m.PERSES_KIND_LABELS[kind]));
			if (columns.length > 2) notes.push(m.PERSES_NOTE_EXTRA_COLUMNS(columns.slice(2).join(", ")));
			return kind === "BarChart"
				? widget("BAR_CHART", { xAxis: columns[0], yAxis: columns[1], color: DEFAULT_COLOR }, config)
				: widget("PIE_CHART", { labelPath: columns[0], valuePath: columns[1], color: DEFAULT_COLOR }, config);
		}
		case "StatChart": {
			if (hasTime) return refuse(m.PERSES_REASON_ROWS(m.PERSES_KIND_LABELS.StatChart));
			notes.push(m.PERSES_NOTE_STAT_FIRST_ROW(columns[0]));
			return widget("STAT_CARD", { value: `0.${columns[0]}`, color: DEFAULT_COLOR }, config);
		}
		default:
			return widget("TABLE", { color: DEFAULT_COLOR }, config);
	}
}

function variablesOf(spec: Obj, notes: string[]): DashboardVariable[] {
	const m = getMessage();
	const raw = Array.isArray(spec.variables) ? spec.variables : [];
	const out: DashboardVariable[] = [];
	for (const item of raw.slice(0, 50)) {
		const vspec = isObj(item) && isObj(item.spec) ? item.spec : {};
		const name = str(vspec.name);
		const plugin = isObj(vspec.plugin) ? vspec.plugin : {};
		const values = isObj(plugin.spec) && Array.isArray(plugin.spec.values) ? plugin.spec.values.map((v) => (isObj(v) ? str(v.value) : typeof v === "string" ? v : "")) : [];
		const candidate = {
			name,
			label: isObj(vspec.display) ? str(vspec.display.name) || name : name,
			kind: "custom",
			values,
			multi: vspec.allowMultiple === true,
			includeAll: vspec.allowAllValue === true,
		};
		const ok = isObj(item) && item.kind === "ListVariable" && plugin.kind === "StaticListVariable" && "variables" in (parseVariables([...out, candidate]) as object);
		if (!ok) {
			notes.push(m.PERSES_NOTE_VARIABLE_NOT_IMPORTED(name || "?"));
			continue;
		}
		const parsed = parseVariables([...out, candidate]) as { variables: DashboardVariable[] };
		out.splice(0, out.length, ...parsed.variables);
	}
	return out;
}

/** Each panel of a Perses dashboard as what it imports as, or why it cannot; and the board to create. */
export function previewPerses(text: unknown): [string | null, { preview: PersesPreview; payload: Obj } | null] {
	const m = getMessage();
	const [err, root] = readDocument(text);
	if (err || !root) return [err, null];
	const spec = root.spec as Obj;
	const display = isObj(spec.display) ? spec.display : {};
	const meta = isObj(root.metadata) ? root.metadata : {};
	const title = (str(display.name) || str(meta.name)).trim().slice(0, 200);
	if (!title) return [m.PERSES_FILE_INVALID(m.PERSES_FILE_NO_TITLE), null];
	const panelsRaw = isObj(spec.panels) ? spec.panels : {};
	const keys = Object.keys(panelsRaw);
	if (keys.length > PERSES_MAX_PANELS) return [m.PERSES_FILE_INVALID(m.PERSES_FILE_TOO_MANY(PERSES_MAX_PANELS)), null];
	if (!keys.length) return [m.PERSES_FILE_INVALID(m.PERSES_FILE_NO_PANELS), null];

	const notes: string[] = [];
	const variables = variablesOf(spec, notes);
	const known = new Set(variables.map((v) => v.name));
	const panels: PersesPanelPreview[] = [];
	const widgets: Record<string, ImportWidget> = {};
	keys.forEach((key, index) => {
		const { preview, widget } = mapPanel(key, panelsRaw[key], known);
		panels.push(preview);
		if (widget) widgets[key] = { ...widget, id: `perses-${index}` };
	});

	// Grids stack top to bottom; each item's position scales from 24 columns to 4.
	const lg: DashboardLayoutItem[] = [];
	const layouts = Array.isArray(spec.layouts) ? spec.layouts : [];
	if (layouts.length > 1) notes.push(m.PERSES_NOTE_SECTIONS(layouts.length));
	let offset = 0;
	let scaled = false;
	let count = 0;
	for (const layout of layouts) {
		const items = isObj(layout) && isObj(layout.spec) && Array.isArray(layout.spec.items) ? layout.spec.items : [];
		let bottom = offset;
		for (const item of items) {
			if (++count > MAX_LAYOUT_ITEMS) break;
			if (!isObj(item) || !isObj(item.content)) continue;
			const ref = /^#\/spec\/panels\/(.+)$/.exec(str(item.content.$ref));
			const target = ref ? widgets[ref[1]] : undefined;
			const nums = [item.x, item.y, item.width, item.height].map(Number);
			if (!target || !nums.every((n) => Number.isFinite(n) && n >= 0 && n < 10_000)) continue;
			const [x, y, w, h] = nums;
			if (x % COLS || w % COLS || y % ROWS || h % ROWS) scaled = true;
			const sw = Math.min(SHIELD_COLS, Math.max(1, Math.round(w / COLS)));
			const sx = Math.min(SHIELD_COLS - sw, Math.round(x / COLS));
			lg.push({ i: target.id, x: sx, y: Math.round((offset + y) / ROWS), w: sw, h: Math.max(1, Math.round(h / ROWS)) });
			bottom = Math.max(bottom, offset + y + h);
		}
		offset = bottom;
	}
	if (scaled) notes.push(m.PERSES_NOTE_SCALED);

	const byId: Record<string, ImportWidget> = {};
	for (const w of Object.values(widgets)) byId[w.id] = w;
	const payload = { title, description: str(display.description).slice(0, 2_000), tags: [], layouts: { lg }, widgets: byId, variables };
	return [null, { preview: { title, panels, notes, importable: Object.keys(byId).length }, payload }];
}
