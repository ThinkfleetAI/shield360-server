/**
 * @jest-environment node
 *
 * SHIELD: dashboards as code — Perses export and import: every seeded
 * Shield360 dashboard round-trips (types, chart columns, SQL, layout), panel
 * kinds and query languages Shield360 cannot run are refused with a reason,
 * hostile files are refused, and nothing outside the Perses schemas is
 * written into a plugin spec.
 */
import { readdirSync, readFileSync } from "fs";
import { join } from "path";
import { parse } from "yaml";
import getMessage from "@/constants/messages";
import { persesYaml, previewPerses, toPerses, PERSES_MAX_BYTES } from "@/lib/platform/manage-dashboard/perses";
import { fromPersesSql, outputColumns, toPersesSql } from "@/lib/platform/manage-dashboard/perses-sql";

const m = getMessage();
const SEEDS = join(__dirname, "../../../../clickhouse/seed-data");
const seedFiles = readdirSync(SEEDS).filter((f) => f.startsWith("shield360-dashboard-") && f.endsWith(".json"));

const dashboard = (panels: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
	JSON.stringify({
		kind: "Dashboard",
		metadata: { name: "d", project: "p" },
		spec: {
			display: { name: "Imported" },
			panels,
			layouts: [{ kind: "Grid", spec: { items: Object.keys(panels).map((k, i) => ({ x: (i % 4) * 6, y: Math.floor(i / 4) * 5, width: 6, height: 5, content: { $ref: `#/spec/panels/${k}` } })) } }],
			...extra,
		},
	});
const ch = (query: string) => [{ kind: "TimeSeriesQuery", spec: { plugin: { kind: "ClickHouseTimeSeriesQuery", spec: { datasource: { kind: "ClickHouseDatasource" }, query } } } }];
const panel = (kind: string, spec: Record<string, unknown>, queries: unknown[], name = "P") => ({ kind: "Panel", spec: { display: { name }, plugin: { kind, spec }, queries } });

describe("SQL", () => {
	it("swaps the time range placeholders both ways and lists what neither side fills", () => {
		const sql = "SELECT 1 AS x WHERE t >= parseDateTimeBestEffort('{{filter.timeLimit.start}}') AND t <= parseDateTimeBestEffort('{{ filter.timeLimit.end }}') AND e = '{{filter.environment_filter}}'";
		const out = toPersesSql(sql);
		expect(out.sql).toContain("'{start}'");
		expect(out.sql).toContain("'{end}'");
		expect(out.unfilled).toEqual(["filter.environment_filter"]);
		const back = fromPersesSql(out.sql, new Set(["service"]));
		expect(back.sql).toContain("'{{filter.timeLimit.start}}'");
		expect(fromPersesSql("SELECT 1 AS x WHERE s = '$service' AND m = '${model}' -- $comment", new Set(["service"])).unfilled).toEqual(["model"]);
	});

	it("names the outermost SELECT's columns, and refuses to guess", () => {
		expect(outputColumns("WITH parseDateTimeBestEffort('{start}') AS s SELECT toStartOfMinute(Timestamp) AS time, count() AS calls, avg(x) `avg ms`, ServiceName FROM otel_traces WHERE Timestamp >= s GROUP BY time")).toBeNull();
		expect(outputColumns("WITH parseDateTimeBestEffort('{start}') AS s SELECT toStartOfMinute(Timestamp) AS time, count() AS calls, avg(x) AS `avg ms`, t.ServiceName FROM otel_traces AS t GROUP BY time")).toEqual(["time", "calls", "avg ms", "ServiceName"]);
		expect(outputColumns("SELECT a, (SELECT max(b) FROM t2) AS m, 'x, y' AS lit FROM t")).toEqual(["a", "m", "lit"]);
		expect(outputColumns("SELECT * FROM t")).toBeNull();
		expect(outputColumns("SELECT count() FROM t")).toBeNull();
		expect(outputColumns("SELECT 'unterminated FROM t")).toBeNull();
	});
});

describe("export", () => {
	it.each(seedFiles)("round-trips the seeded %s through Perses", (file) => {
		const seed = JSON.parse(readFileSync(join(SEEDS, file), "utf8"));
		const out = toPerses(seed, "shield360");
		expect(out.skipped).toEqual([]);
		const yaml = persesYaml(out, new Date("2026-11-10T00:00:00Z"));
		const parsed = parse(yaml);
		expect(parsed.kind).toBe("Dashboard");
		const [err, result] = previewPerses(yaml);
		expect(err).toBeNull();
		expect(result!.preview.panels.filter((p) => !p.ok)).toEqual([]);
		const original = Object.values(seed.widgets as Record<string, any>);
		const imported = Object.values(result!.payload.widgets as Record<string, any>);
		expect(imported).toHaveLength(original.length);
		const byTitle = new Map(imported.map((w) => [w.title, w]));
		for (const w of original) {
			const back = byTitle.get(w.title);
			// A line chart whose query returns more columns than it draws comes back as an area chart of all of
			// them, which is what Perses draws; the export said so in a note.
			const widened = w.type === "LINE_CHART" && out.notes.some((n) => n.startsWith(`${w.title}: Perses draws every column`));
			expect([w.title, back.type]).toEqual([w.title, widened ? "AREA_CHART" : w.type]);
			expect(back.config.query).toBe(w.config.query);
			if (widened) expect(back.properties.yAxes.map((y: any) => y.key)).toContain(w.properties.yAxis);
			else if (w.type === "BAR_CHART" || w.type === "LINE_CHART") expect([back.properties.xAxis, back.properties.yAxis]).toEqual([w.properties.xAxis, w.properties.yAxis]);
			if (w.type === "PIE_CHART") expect([back.properties.labelPath, back.properties.valuePath]).toEqual([w.properties.labelPath, w.properties.valuePath]);
			if (w.type === "STAT_CARD") expect(back.properties.value.split(".")[1]).toBe(String(w.properties.value).split(".")[1]);
			if (w.type === "AREA_CHART") {
				// Perses draws every column; the export notes the ones this chart left out, and import draws them all.
				const keys = back.properties.yAxes.map((y: any) => y.key);
				expect(back.properties.xAxis).toBe(w.properties.xAxis);
				expect(keys).toEqual(expect.arrayContaining(w.properties.yAxes.map((y: any) => y.key)));
				const extra = keys.filter((k: string) => !w.properties.yAxes.some((y: any) => y.key === k));
				if (extra.length) expect(out.notes).toContain(m.PERSES_EXPORT_NOTE_ALL_SERIES(w.title, extra.join(", ")));
			}
		}
		const layout = (seed.layouts.lg as any[]).map((l) => [original.find((w) => w.id === l.i)!.title, l.x, l.y, l.w, l.h]).sort();
		const back = (result!.payload.layouts as any).lg.map((l: any) => [imported.find((w) => w.id === l.i)!.title, l.x, l.y, l.w, l.h]).sort();
		expect(back).toEqual(layout);
	});

	it("writes only fields the Perses panel schemas define, and says what it cannot carry", () => {
		const seed = JSON.parse(readFileSync(join(SEEDS, seedFiles[0]), "utf8"));
		const out = toPerses(seed, "shield360");
		const allowed: Record<string, string[]> = { TimeSeriesChart: ["visual"], BarChart: ["calculation"], PieChart: ["calculation"], StatChart: ["calculation"], Table: [], Markdown: ["text"] };
		for (const p of Object.values((out.dashboard.spec as any).panels) as any[]) {
			expect(Object.keys(p.spec.plugin.spec).every((k) => allowed[p.spec.plugin.kind].includes(k))).toBe(true);
			for (const q of p.spec.queries) expect(Object.keys(q.spec.plugin.spec).sort()).toEqual(["datasource", "query"]);
		}
		expect(out.notes.length).toBeGreaterThan(0);
	});

	it("lists widgets it cannot export, and keeps titles from breaking out of the header comment", () => {
		const out = toPerses(
			{
				title: "T",
				widgets: {
					a: { id: "a", title: "External\nkind: Hacked", type: "LINE_CHART", properties: {}, config: { sourceId: "src_1", structuredQuery: { query: {} } } },
					b: { id: "b", title: "Gauge", type: "GAUGE", properties: {}, config: { query: "SELECT 1 AS x" } },
					c: { id: "c", title: "Notes", type: "MARKDOWN", properties: {}, config: { content: "# Hi" } },
				},
				layouts: { lg: [] },
				variables: [{ name: "team", label: "Team", kind: "custom", values: ["a", "b"], multi: true, includeAll: false }, { name: "service", label: "Service", kind: "service", multi: false, includeAll: true }],
			},
			"shield360"
		);
		expect(out.skipped.map((s) => s.reason)).toEqual([m.PERSES_EXPORT_STRUCTURED, m.PERSES_EXPORT_TYPE("GAUGE")]);
		expect((out.dashboard.spec as any).variables).toEqual([
			{ kind: "ListVariable", spec: { name: "team", display: { name: "Team" }, allowMultiple: true, allowAllValue: false, plugin: { kind: "StaticListVariable", spec: { values: ["a", "b"] } } } },
		]);
		expect(out.notes).toContain(m.PERSES_EXPORT_NOTE_VARIABLE("service"));
		const yaml = persesYaml(out);
		expect(yaml.split("\n").filter((l) => /^kind:/.test(l))).toEqual(["kind: Dashboard"]);
	});
});

describe("import", () => {
	it("maps each panel kind, and refuses what Shield360 cannot run", () => {
		const text = dashboard({
			latency: panel("TimeSeriesChart", {}, ch("SELECT toStartOfMinute(Timestamp) AS time, quantile(0.95)(Duration) / 1e6 AS p95 FROM otel_traces WHERE Timestamp >= parseDateTimeBestEffort('{start}') GROUP BY time ORDER BY time")),
			tokens: panel("TimeSeriesChart", { visual: { areaOpacity: 0.3, stack: "all" } }, ch("SELECT t AS time, a AS input, b AS output FROM x")),
			models: panel("BarChart", { calculation: "last" }, ch("SELECT m AS model, count() AS n FROM x GROUP BY model")),
			share: panel("PieChart", { calculation: "last" }, ch("SELECT p AS provider, count() AS n, 1 AS z FROM x GROUP BY provider")),
			total: panel("StatChart", { calculation: "last" }, ch("SELECT count() AS calls FROM otel_traces")),
			rows: panel("Table", {}, ch("SELECT * FROM otel_traces LIMIT 10")),
			rows2: panel("Table", {}, ch("SELECT SpanName AS name FROM otel_traces LIMIT 10")),
			text: panel("Markdown", { text: "# Runbook" }, []),
			prom: panel("TimeSeriesChart", {}, [{ kind: "TimeSeriesQuery", spec: { plugin: { kind: "PrometheusTimeSeriesQuery", spec: { query: "rate(x[5m])" } } } }]),
			gauge: panel("GaugeChart", { calculation: "last" }, ch("SELECT 1 AS x")),
			two: panel("TimeSeriesChart", {}, [...ch("SELECT 1 AS time, 2 AS y"), ...ch("SELECT 1 AS time, 2 AS y")]),
			drop: panel("Table", {}, ch("SELECT 1 AS x; DROP TABLE otel_traces")),
			fmt: panel("Table", {}, ch("SELECT 1 AS x FORMAT JSON")),
			barTime: panel("BarChart", { calculation: "last" }, ch("SELECT t AS time, n AS v FROM x")),
		});
		const [err, result] = previewPerses(text);
		expect(err).toBeNull();
		const by = Object.fromEntries(result!.preview.panels.map((p) => [p.key, p]));
		expect(by.latency).toMatchObject({ ok: true, type: "LINE_CHART" });
		expect(by.tokens).toMatchObject({ ok: true, type: "AREA_CHART" });
		expect(by.models).toMatchObject({ ok: true, type: "BAR_CHART" });
		expect(by.share).toMatchObject({ ok: true, type: "PIE_CHART", notes: [m.PERSES_NOTE_EXTRA_COLUMNS("z")] });
		expect(by.total).toMatchObject({ ok: true, type: "STAT_CARD", notes: [m.PERSES_NOTE_STAT_FIRST_ROW("calls")] });
		expect(by.rows).toMatchObject({ ok: false, reason: m.PERSES_REASON_COLUMNS });
		expect(by.rows2).toMatchObject({ ok: true, type: "TABLE" });
		expect(by.text).toMatchObject({ ok: true, type: "MARKDOWN" });
		expect(by.prom).toMatchObject({ ok: false, reason: m.PERSES_REASON_QUERY_KIND("PrometheusTimeSeriesQuery") });
		expect(by.gauge).toMatchObject({ ok: false, reason: m.PERSES_REASON_KIND("GaugeChart") });
		expect(by.two).toMatchObject({ ok: false, reason: m.PERSES_REASON_QUERIES(2) });
		expect(by.drop.ok).toBe(false);
		expect(by.drop.reason).toMatch(/^Its SQL is not allowed/);
		expect(by.fmt.ok).toBe(false);
		expect(by.barTime).toMatchObject({ ok: false, reason: m.PERSES_REASON_ROWS(m.PERSES_KIND_LABELS.BarChart) });
		expect(result!.preview.importable).toBe(7);
		const widgets = Object.values(result!.payload.widgets as Record<string, any>);
		expect(widgets.find((w) => w.title === "P" && w.type === "LINE_CHART").config.query).toContain("'{{filter.timeLimit.start}}'");
		expect(widgets.find((w) => w.type === "AREA_CHART").properties).toMatchObject({ xAxis: "time", yAxes: [{ key: "input" }, { key: "output" }], stackId: "stack" });
	});

	it("imports static list variables and notes the rest", () => {
		const text = dashboard(
			{ a: panel("Table", {}, ch("SELECT s AS service FROM x WHERE s = '$team' AND m = '$region'")) },
			{
				variables: [
					{ kind: "ListVariable", spec: { name: "team", display: { name: "Team" }, allowMultiple: false, plugin: { kind: "StaticListVariable", spec: { values: ["core", { value: "edge", label: "Edge" }] } } } },
					{ kind: "ListVariable", spec: { name: "region", plugin: { kind: "PrometheusLabelValuesVariable", spec: { labelName: "region" } } } },
					{ kind: "TextVariable", spec: { name: "q", value: "x" } },
				],
			}
		);
		const [, result] = previewPerses(text);
		expect(result!.payload.variables).toEqual([{ name: "team", label: "Team", kind: "custom", values: ["core", "edge"], multi: false, includeAll: false }]);
		expect(result!.preview.notes).toEqual([m.PERSES_NOTE_VARIABLE_NOT_IMPORTED("region"), m.PERSES_NOTE_VARIABLE_NOT_IMPORTED("q")]);
		expect(result!.preview.panels[0].notes).toContain(m.PERSES_NOTE_VARIABLES_UNFILLED("region"));
	});

	it("stacks grid sections and scales positions, saying so", () => {
		const text = JSON.stringify({
			kind: "Dashboard",
			metadata: { name: "d" },
			spec: {
				panels: { a: panel("Markdown", { text: "a" }, []), b: panel("Markdown", { text: "b" }, []) },
				layouts: [
					{ kind: "Grid", spec: { display: { title: "One" }, items: [{ x: 0, y: 0, width: 24, height: 10, content: { $ref: "#/spec/panels/a" } }] } },
					{ kind: "Grid", spec: { items: [{ x: 8, y: 0, width: 8, height: 7, content: { $ref: "#/spec/panels/b" } }, { x: 0, y: 0, width: 1, height: 1, content: { $ref: "#/spec/panels/missing" } }] } },
				],
			},
		});
		const [, result] = previewPerses(text);
		expect(result!.preview.title).toBe("d");
		expect((result!.payload.layouts as any).lg).toEqual([
			{ i: "perses-0", x: 0, y: 0, w: 4, h: 2 },
			{ i: "perses-1", x: 1, y: 2, w: 1, h: 1 },
		]);
		expect(result!.preview.notes).toEqual([m.PERSES_NOTE_SECTIONS(2), m.PERSES_NOTE_SCALED]);
	});

	it.each([
		["empty", "", m.PERSES_FILE_EMPTY],
		["too large", `kind: Dashboard\n#${"x".repeat(PERSES_MAX_BYTES)}`, m.PERSES_FILE_TOO_LARGE(1024)],
		["not YAML", "kind: [", m.PERSES_FILE_NOT_YAML],
		["two documents", "kind: Dashboard\n---\nkind: Dashboard", m.PERSES_FILE_ONE_DOCUMENT],
		["duplicate keys", "kind: Dashboard\nkind: Dashboard", m.PERSES_FILE_NOT_YAML],
		["an alias bomb", `a: &a ["x","x","x","x","x","x","x","x"]\nb: &b [*a,*a,*a,*a,*a,*a,*a,*a]\nc: &c [*b,*b,*b,*b,*b,*b,*b,*b]\nkind: Dashboard\nspec: { panels: { p: *c } }`, m.PERSES_FILE_NOT_YAML],
		["not a dashboard", "kind: Datasource\nspec: {}", m.PERSES_FILE_NOT_DASHBOARD],
		["untitled", "kind: Dashboard\nspec: { panels: {} }", m.PERSES_FILE_NO_TITLE],
		["without panels", "kind: Dashboard\nmetadata: { name: x }\nspec: { panels: {} }", m.PERSES_FILE_NO_PANELS],
		["too many panels", dashboard(Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`p${i}`, panel("Markdown", { text: "x" }, [])]))), m.PERSES_FILE_TOO_MANY(100)],
		["deeply nested", `kind: Dashboard\nspec: ${"[".repeat(5000)}${"]".repeat(5000)}`, null],
	])("refuses a file that is %s", (_label, text, reason) => {
		const [err, result] = previewPerses(text);
		expect(result).toBeNull();
		if (reason) expect(err).toBe(m.PERSES_FILE_INVALID(reason));
		else expect(err).toEqual(expect.any(String));
	});
});
