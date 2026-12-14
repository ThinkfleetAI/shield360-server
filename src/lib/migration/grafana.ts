import getMessage from "@/constants/messages";
import { isQueryError } from "@/lib/query/errors";
import { parsePromQl } from "@/lib/query/promql/parse";
import type { Expr, Matcher } from "@/lib/query/promql/ast";
import { DASHBOARD_LIMITS, GRID, placeBelow, type GridPos, type PanelOptions, type ThresholdColor, type Unit, type VizType } from "@/lib/query-dashboards/definition";
import { VARIABLE_LIMITS, type QdVariable } from "@/lib/query-dashboards/variables";
import { variableName } from "@/lib/migration/datadog-dashboard";
import { eachGrouping, eachSelector, printExpr } from "@/lib/migration/promql-text";
import type { DashboardPlan, Detected, ItemStatus, MigratedQuery, PanelItem } from "@/lib/migration/types";

// SHIELD: migration — a Grafana dashboard's JSON model as a query dashboard.
//
// Prometheus targets are PromQL already, so most map one to one: Grafana's
// interval macros ($__rate_interval, $__interval) become a fixed window,
// variables in a matcher's value ({job=~"$job"}) become dashboard variables
// (label_values(metric, label) → a query variable; custom and constant ones
// → custom variables), and the result goes through the engine's own parser.
// node_exporter metrics are renamed to the OpenTelemetry hostmetrics ones
// the collector sends (node_cpu_seconds_total{mode} → system_cpu_time{state});
// anything else keeps its name, which the collector's Prometheus receiver
// keeps too. A query the parser refuses (label_replace, group_left, or,
// subqueries…) is listed with the parser's reason and may be offered to the
// AI. Loki and other data sources are listed as unsupported. Pure.

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown, max = 500): string => (typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").slice(0, max) : "");
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const m = () => getMessage();

const VIZ: Record<string, VizType> = {
	timeseries: "timeseries",
	graph: "timeseries",
	stat: "stat",
	singlestat: "stat",
	gauge: "gauge",
	bargauge: "bar",
	barchart: "bar",
	table: "table",
	"table-old": "table",
	piechart: "pie",
	"grafana-piechart-panel": "pie",
	heatmap: "heatmap",
};
const TEXT_PANELS = new Set(["text", "news", "dashlist", "welcome", "annolist", "alertlist", "gettingstarted"]);
const UNITS: Record<string, Unit> = { percent: "percent", percentunit: "percent", bytes: "bytes", decbytes: "bytes", s: "seconds", ms: "milliseconds", currencyUSD: "usd", reqps: "reqps" };
const REDUCE: Record<string, PanelOptions["reduce"]> = { lastNotNull: "last", last: "last", mean: "avg", sum: "sum", min: "min", max: "max" };

/** node_exporter → OpenTelemetry hostmetrics: the metric, its labels, and fixed matchers. */
const NODE_EXPORTER: Record<string, { metric: string; labels?: Record<string, string>; fixed?: Record<string, string> }> = {
	node_cpu_seconds_total: { metric: "system_cpu_time", labels: { mode: "state" } },
	node_load1: { metric: "system_cpu_load_average_1m" },
	node_load5: { metric: "system_cpu_load_average_5m" },
	node_load15: { metric: "system_cpu_load_average_15m" },
	node_memory_MemFree_bytes: { metric: "system_memory_usage", fixed: { state: "free" } },
	node_memory_Cached_bytes: { metric: "system_memory_usage", fixed: { state: "cached" } },
	node_memory_Buffers_bytes: { metric: "system_memory_usage", fixed: { state: "buffered" } },
	node_filesystem_avail_bytes: { metric: "system_filesystem_usage", fixed: { state: "free" } },
	node_filesystem_free_bytes: { metric: "system_filesystem_usage", fixed: { state: "free" } },
	node_network_receive_bytes_total: { metric: "system_network_io", fixed: { direction: "receive" } },
	node_network_transmit_bytes_total: { metric: "system_network_io", fixed: { direction: "transmit" } },
	node_disk_read_bytes_total: { metric: "system_disk_io", fixed: { direction: "read" } },
	node_disk_written_bytes_total: { metric: "system_disk_io", fixed: { direction: "write" } },
};
const NODE_LABELS: Record<string, string> = { instance: "host.name", mountpoint: "mountpoint", fstype: "type" };
const CPU_MODES: Record<string, string> = { iowait: "wait" };

const MACROS: [RegExp, string][] = [
	[/\$__rate_interval|\$\{__rate_interval\}/g, "5m"],
	[/\$__interval_ms|\$\{__interval_ms\}/g, "60000"],
	[/\$__interval|\$\{__interval\}/g, "1m"],
	[/\$__range|\$\{__range\}/g, "1h"],
	[/\$__auto|\$\{__auto\}/g, "5m"],
];

type GVar = { name: string; ours: string | null; constant?: string };

/** Grafana's templating list as dashboard variables. */
export function grafanaVariables(raw: unknown, notes: string[]): { vars: GVar[]; ours: QdVariable[] } {
	const vars: GVar[] = [];
	const ours: QdVariable[] = [];
	const taken = new Set<string>();
	for (const v of arr(raw).slice(0, 50)) {
		if (!isObj(v)) continue;
		const name = str(v.name, 80);
		const type = str(v.type, 20);
		if (!name) continue;
		const current = isObj(v.current) ? (Array.isArray(v.current.value) ? str(v.current.value[0], 200) : str(v.current.value, 200)) : "";
		if (type === "constant" || type === "interval" || type === "textbox") {
			const value = type === "interval" ? "5m" : str(v.query, 200) || current;
			vars.push({ name, ours: null, constant: value });
			if (type !== "interval") notes.push(m().MIG_NOTE_GRAFANA_CONSTANT(name, value));
			continue;
		}
		if (type === "datasource" || type === "adhoc") {
			vars.push({ name, ours: null, constant: "" });
			continue;
		}
		const multi = v.multi === true;
		const includeAll = v.includeAll === true;
		if (ours.length >= VARIABLE_LIMITS.variables) {
			vars.push({ name, ours: null });
			notes.push(m().MIG_NOTE_VARIABLE_ALL(name));
			continue;
		}
		if (type === "custom") {
			const values = str(v.query, 4_000)
				.split(",")
				// "text : value" offers the value.
				.map((x) => {
					const t = x.trim();
					const at = t.indexOf(" : ");
					return at >= 0 ? t.slice(at + 3).trim() : t;
				})
				.filter((x) => x && x.length <= VARIABLE_LIMITS.valueLength)
				.slice(0, VARIABLE_LIMITS.options);
			if (!values.length) {
				vars.push({ name, ours: null });
				notes.push(m().MIG_NOTE_VARIABLE_ALL(name));
				continue;
			}
			const ourName = variableName(name, taken);
			vars.push({ name, ours: ourName });
			ours.push({ name: ourName, label: (str(v.label, 60) || name).slice(0, VARIABLE_LIMITS.labelLength), kind: "custom", values: Array.from(new Set(values)), multi, includeAll });
			continue;
		}
		if (type === "query") {
			const q = typeof v.query === "string" ? v.query : isObj(v.query) ? str(v.query.query, 2_000) : "";
			const lv = /^\s*label_values\(\s*([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{[^}]*\})?\s*,\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\)\s*$/.exec(q);
			if (lv) {
				const ourName = variableName(name, taken);
				const target = NODE_EXPORTER[lv[1]];
				vars.push({ name, ours: ourName });
				ours.push({ name: ourName, label: (str(v.label, 60) || name).slice(0, VARIABLE_LIMITS.labelLength), kind: "query", source: target?.metric ?? lv[1], labelKey: lv[2], multi, includeAll });
				continue;
			}
		}
		vars.push({ name, ours: null });
		notes.push(m().MIG_NOTE_VARIABLE_ALL(name));
	}
	return { vars, ours };
}

/** Grafana macros and variables written out, ready for the engine's parser. */
export function preprocessGrafana(expr: string, vars: readonly GVar[], notes: string[]): string {
	let out = expr;
	for (const [re, value] of MACROS) out = out.replace(re, value);
	// ${var:format} and [[var]] are $var.
	out = out.replace(/\$\{([A-Za-z0-9_]+)(?::[a-z]+)?\}/g, "$$$1").replace(/\[\[([A-Za-z0-9_]+)\]\]/g, "$$$1");
	// Longest names first, so $job_name is not read as $job.
	for (const v of [...vars].sort((a, b) => b.name.length - a.name.length)) {
		const ref = new RegExp(`\\$${v.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9_])`, "g");
		if (!ref.test(out)) continue;
		if (v.ours) out = out.replace(ref, `$${v.ours}`);
		else if (v.constant !== undefined) out = out.replace(ref, v.constant);
		else {
			// No variable to choose from: a matcher on it reads as "all".
			out = out.replace(new RegExp(`,?\\s*[A-Za-z_][A-Za-z0-9_]*\\s*=~\\s*"\\$${v.name}"\\s*,?`, "g"), (s) => (s.startsWith(",") && s.endsWith(",") ? "," : ""));
			if (ref.test(out)) out = out.replace(ref, ".*");
			notes.push(m().MIG_NOTE_VARIABLE_ALL(v.name));
		}
	}
	return out.replace(/\{\s*,/g, "{").replace(/,\s*\}/g, "}").replace(/\{\s*\}/g, "");
}

/** node_exporter names renamed to hostmetrics ones, in the tree. */
function renameNodeExporter(tree: Expr, notes: string[]): boolean {
	let renamed = false;
	const groupings: string[][] = [];
	eachSelector(tree, (sel) => {
		const target = NODE_EXPORTER[sel.metric];
		if (!target) return;
		renamed = true;
		notes.push(m().MIG_NOTE_NODE_EXPORTER(sel.metric, target.metric));
		sel.metric = target.metric;
		const labels = { ...NODE_LABELS, ...(target.labels ?? {}) };
		sel.matchers = [
			...Object.entries(target.fixed ?? {}).map(([label, value]): Matcher => ({ label, op: "=", value })),
			...sel.matchers
				.filter((x) => x.label !== "job")
				.map((x) => ({ ...x, label: labels[x.label] ?? x.label, value: x.label === "mode" && CPU_MODES[x.value] ? CPU_MODES[x.value] : x.value })),
		];
	});
	if (renamed) {
		eachGrouping(tree, (g) => groupings.push(g));
		for (const g of groupings) for (let i = 0; i < g.length; i++) g[i] = NODE_LABELS[g[i]] ?? (g[i] === "mode" ? "state" : g[i]);
	}
	return renamed;
}

/** One Grafana Prometheus target as engine PromQL. */
export function translateGrafanaExpr(expr: string, vars: readonly GVar[]): { expr: string | null; notes: string[]; reason?: string; aiCandidate?: boolean } {
	const notes: string[] = [];
	const pre = preprocessGrafana(expr, vars, notes);
	let tree: Expr;
	try {
		// Variables are matcher values; the parser sees them as text.
		tree = parsePromQl(pre);
	} catch (err) {
		return { expr: null, notes, reason: m().MIG_REASON_PROMQL(isQueryError(err) ? err.message : m().QUERY_MALFORMED), aiCandidate: true };
	}
	const renamed = renameNodeExporter(tree, notes);
	if (/_total\b/.test(pre) && !renamed) notes.push(m().MIG_NOTE_PROM_TOTAL);
	return { expr: renamed ? printExpr(tree) : pre.trim(), notes };
}

function thresholdsOf(fieldConfig: Obj): PanelOptions["thresholds"] {
	const steps = isObj(fieldConfig.thresholds) ? arr(fieldConfig.thresholds.steps) : [];
	const out: PanelOptions["thresholds"] = [];
	for (const s of steps) {
		if (!isObj(s) || out.length >= DASHBOARD_LIMITS.thresholds) continue;
		const value = num(s.value);
		if (value === null) continue;
		const color = str(s.color, 40);
		const c: ThresholdColor = /red/.test(color) ? "error" : /yellow|orange/.test(color) ? "warning" : "success";
		out.push({ value, color: c });
	}
	return out;
}

/** Every panel, rows opened (collapsed rows keep theirs in `panels`), old `rows` too. */
function flatPanels(raw: Obj): Obj[] {
	const out: Obj[] = [];
	const visit = (list: unknown, depth: number) => {
		for (const p of arr(list)) {
			if (!isObj(p) || out.length >= 400) continue;
			if (p.type === "row") {
				if (depth < 3) visit(p.panels, depth + 1);
				continue;
			}
			out.push(p);
		}
	};
	visit(raw.panels, 0);
	for (const row of arr(raw.rows)) if (isObj(row)) visit(row.panels, 1);
	return out;
}

function gridOf(p: Obj, placed: PanelItem[]): GridPos {
	const g = isObj(p.gridPos) ? p.gridPos : null;
	if (!g || num(g.w) === null) return placeBelow(placed);
	// Grafana's grid has 24 columns of 30 px rows; ours has 12 of 28 px.
	const w = Math.max(GRID.minW, Math.min(GRID.cols, Math.round((num(g.w) ?? 12) / 2)));
	const x = Math.max(0, Math.min(GRID.cols - w, Math.round((num(g.x) ?? 0) / 2)));
	const y = Math.max(0, Math.round(num(g.y) ?? 0));
	const h = Math.max(GRID.minH, Math.min(GRID.maxH, Math.round(num(g.h) ?? 8)));
	return { x, y, w, h };
}

function datasourceType(target: Obj, panel: Obj): string {
	const ds = isObj(target.datasource) ? target.datasource : isObj(panel.datasource) ? panel.datasource : null;
	const type = ds ? str(ds.type, 40) : typeof panel.datasource === "string" ? str(panel.datasource, 80).toLowerCase() : "";
	if (type) return type.includes("loki") ? "loki" : type.includes("prometheus") || type.includes("mimir") || type.includes("thanos") ? "prometheus" : type;
	return typeof target.expr === "string" ? "prometheus" : "unknown";
}

/** A Grafana dashboard JSON model as a dashboard plan. */
export function planGrafanaDashboard(input: Obj, index: number, detected: Detected): DashboardPlan {
	const raw = isObj(input.dashboard) ? input.dashboard : input;
	const key = `gf-${index}`;
	const notes: string[] = [];
	const { vars, ours } = grafanaVariables(isObj(raw.templating) ? raw.templating.list : undefined, notes);
	const panels: PanelItem[] = [];
	flatPanels(raw).forEach((p, i) => {
		const type = str(p.type, 60) || "unknown";
		const id = `p${num(p.id) ?? i + 1}`.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || `p${i + 1}`;
		const base = { id: `${key}/${id}-${i}`, title: str(p.title, DASHBOARD_LIMITS.title) || m().MIG_UNTITLED_PANEL(i + 1), originalType: type, queries: [] as MigratedQuery[], formulas: [], options: {}, notes: [] as string[] };
		const grid = gridOf(p, panels);
		if (panels.length >= DASHBOARD_LIMITS.panels) return void panels.push({ ...base, status: "unsupported", viz: null, grid, reason: m().MIG_REASON_TOO_MANY_PANELS(DASHBOARD_LIMITS.panels) });
		if (TEXT_PANELS.has(type)) return void panels.push({ ...base, status: "unsupported", viz: null, grid, reason: m().MIG_REASON_TEXT_WIDGET });
		const viz = VIZ[type];
		if (!viz) return void panels.push({ ...base, status: "unsupported", viz: null, grid, reason: m().MIG_REASON_WIDGET_TYPE(type) });
		const panelNotes: string[] = [];
		const queries: MigratedQuery[] = [];
		const taken = new Set<string>();
		for (const t of arr(p.targets).filter(isObj).slice(0, DASHBOARD_LIMITS.queries)) {
			const refId = str(t.refId, 32).replace(/[^A-Za-z0-9_]/g, "");
			let name = /^[A-Za-z]/.test(refId) ? refId : `q${queries.length + 1}`;
			for (let n = 2; taken.has(name); n++) name = `q${queries.length + 1}_${n}`;
			taken.add(name);
			const original = str(t.expr, 4_000);
			const hidden = t.hide === true ? { hidden: true } : {};
			const ds = datasourceType(t, p);
			if (ds === "loki") {
				detected.logs = true;
				queries.push({ name, original, expr: null, reason: m().MIG_REASON_LOGQL, aiCandidate: true, ...hidden });
				continue;
			}
			if (ds !== "prometheus" || !original) {
				queries.push({ name, original: original || ds, expr: null, reason: m().MIG_REASON_DATA_SOURCE(ds), aiCandidate: false, ...hidden });
				continue;
			}
			const t2 = translateGrafanaExpr(original, vars);
			panelNotes.push(...t2.notes);
			if (/node_|system_/.test(original)) detected.hostMetrics = true;
			queries.push({ name, original, expr: t2.expr, ...(t2.reason ? { reason: t2.reason, aiCandidate: t2.aiCandidate } : {}), ...hidden });
		}
		if (arr(p.targets).length > DASHBOARD_LIMITS.queries) panelNotes.push(m().MIG_NOTE_TOO_MANY_QUERIES(DASHBOARD_LIMITS.queries));
		const fieldConfig = isObj(p.fieldConfig) && isObj(p.fieldConfig.defaults) ? p.fieldConfig.defaults : {};
		const options: Partial<PanelOptions> = {};
		const unit = str(fieldConfig.unit, 40);
		if (UNITS[unit]) options.unit = UNITS[unit];
		if (unit === "percentunit") panelNotes.push(m().MIG_NOTE_PERCENT_UNIT);
		const decimals = num(fieldConfig.decimals);
		if (decimals !== null && Number.isInteger(decimals) && decimals >= 0 && decimals <= 6) options.decimals = decimals;
		const min = num(fieldConfig.min);
		const max = num(fieldConfig.max);
		if (min !== null && max !== null && min < max) Object.assign(options, { min, max });
		const thresholds = thresholdsOf(fieldConfig);
		if (thresholds.length) options.thresholds = thresholds;
		const calcs = isObj(p.options) && isObj(p.options.reduceOptions) ? arr(p.options.reduceOptions.calcs) : [];
		const reduce = REDUCE[str(calcs[0], 20)];
		if (reduce) options.reduce = reduce;
		const legend = arr(p.targets).filter(isObj).map((t) => str(t.legendFormat, 120)).find(Boolean);
		if (legend && legend !== "__auto") options.legend = legend.slice(0, DASHBOARD_LIMITS.legend);
		const stacked = isObj(fieldConfig.custom) && isObj(fieldConfig.custom.stacking) && fieldConfig.custom.stacking.mode && fieldConfig.custom.stacking.mode !== "none";
		if (stacked || p.stack === true) options.stacked = true;
		const failed = queries.filter((q) => !q.expr);
		let status: ItemStatus = "ok";
		let reason: string | undefined;
		if (!queries.length) {
			status = "unsupported";
			reason = m().MIG_REASON_NO_QUERIES;
		} else if (failed.length) {
			status = "unsupported";
			reason = failed[0].reason;
		} else if (panelNotes.some((n) => n === m().MIG_NOTE_PERCENT_UNIT)) status = "review";
		panels.push({ ...base, status, viz: type === "graph" && p.bars === true ? "bar" : viz, queries, options, grid, notes: Array.from(new Set(panelNotes)), ...(reason ? { reason } : {}) });
	});
	return { key, source: "grafana", title: str(raw.title, DASHBOARD_LIMITS.title) || m().MIG_UNTITLED_DASHBOARD(index + 1), description: str(raw.description, DASHBOARD_LIMITS.description), panels, variables: ours, notes };
}
