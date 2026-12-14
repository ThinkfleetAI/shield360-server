/**
 * @jest-environment node
 *
 * SHIELD: more panel types — the server-side validator accepts each new
 * panel type and refuses what is wrong with it (options, mappings, legend,
 * buckets, limits, markdown, list filters, a stated kind that disagrees with
 * the visualization); text and list panels carry no engine query; the pure
 * helpers behind the new visualizations.
 */
jest.mock("@/lib/platform/common", () => ({ connectorReadDataCollector: jest.fn(), dataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
import { DEFAULT_OPTIONS, QUERY_VIZ_TYPES, parseDefinition, vizChoicesFor, type Panel } from "@/lib/query-dashboards/definition";
import { validateDefinition } from "@/lib/query-dashboards/validate";
import { displayValue, formatValue, histogramBins, mapValue, rankSeries, scatterPoints, stateSegments, type NamedSeries } from "@/lib/query-dashboards/format";
import { mappingsFromText, mappingsToText } from "@/lib/query-dashboards/mappings-text";
import { listRequest, listRows, safeMarkdownUrl } from "@/lib/query-dashboards/list";
import { isQueryDashboardError } from "@/lib/query-dashboards/errors";

const query = { queries: [{ name: "A", type: "promql", expr: 'sum(rate(http_requests_total{service="api"}[5m]))' }], formulas: [] };
const grid = { x: 0, y: 0, w: 6, h: 8 };
const panel = (over: Record<string, unknown>) => ({ id: "p1", title: "T", viz: "timeseries", query, options: {}, grid, ...over });
const def = (p: Record<string, unknown>) => ({ version: 1, time: "1h", panels: [p] });
const refused = (input: unknown) => {
	try {
		validateDefinition(input);
	} catch (err) {
		return isQueryDashboardError(err) ? err.status : "other";
	}
	return null;
};

describe("new query visualizations", () => {
	it.each(["bargauge", "toplist", "histogram", "state", "scatter"])("accepts %s through the engine validator", (viz) => {
		const out = validateDefinition(def(panel({ viz })));
		expect(out.panels[0]).toMatchObject({ viz, type: "query" });
		expect(out.panels[0].options).toMatchObject({ mappings: [], legendPlacement: "bottom", buckets: null, limit: null });
	});

	it("still runs every query through the engine", () => {
		expect(refused(def(panel({ viz: "toplist", query: { queries: [{ name: "A", type: "promql", expr: "sum(" }], formulas: [] } })))).toBe(400);
	});

	it("checks value mappings, legend placement, buckets and row limits", () => {
		const good = validateDefinition(
			def(
				panel({
					viz: "state",
					options: {
						mappings: [
							{ type: "value", value: 1, text: "Up", color: "success" },
							{ type: "range", from: null, to: 0.5, text: "Down", color: "error" },
						],
						legendPlacement: "right",
						thresholds: [{ value: 0.9, color: "warning" }],
					},
				})
			)
		);
		expect(good.panels[0].options.mappings).toHaveLength(2);
		expect(good.panels[0].options.legendPlacement).toBe("right");
		expect(refused(def(panel({ options: { mappings: [{ type: "value", value: "x", text: "a" }] } })))).toBe(400);
		expect(refused(def(panel({ options: { mappings: [{ type: "range", from: 5, to: 1, text: "a" }] } })))).toBe(400);
		expect(refused(def(panel({ options: { mappings: [{ type: "range", from: null, to: null, text: "a" }] } })))).toBe(400);
		expect(refused(def(panel({ options: { mappings: [{ type: "value", value: 1, text: "" }] } })))).toBe(400);
		expect(refused(def(panel({ options: { mappings: [{ type: "value", value: 1, text: "a", color: "purple" }] } })))).toBe(400);
		expect(refused(def(panel({ options: { mappings: Array.from({ length: 11 }, (_, i) => ({ type: "value", value: i, text: "a" })) } })))).toBe(400);
		expect(refused(def(panel({ options: { legendPlacement: "top" } })))).toBe(400);
		expect(refused(def(panel({ viz: "histogram", options: { buckets: 1 } })))).toBe(400);
		expect(refused(def(panel({ viz: "histogram", options: { buckets: 101 } })))).toBe(400);
		expect(refused(def(panel({ viz: "toplist", options: { limit: 0 } })))).toBe(400);
		expect(refused(def(panel({ viz: "toplist", options: { limit: 51 } })))).toBe(400);
	});

	it("keeps old dashboards valid (no new options stored)", () => {
		const old = parseDefinition(def({ id: "p1", type: "query", title: "", viz: "stat", query, options: { unit: "percent", thresholds: [] }, grid }));
		expect(old.panels[0].options).toEqual({ ...DEFAULT_OPTIONS, unit: "percent" });
	});
});

describe("text panels", () => {
	it("hold markdown and no query", () => {
		const out = validateDefinition(def({ id: "t1", viz: "text", markdown: "# Runbook\n\n- [Status](https://status.example.com)", grid }));
		expect(out.panels[0]).toMatchObject({ type: "text", markdown: "# Runbook\n\n- [Status](https://status.example.com)", query: { queries: [], formulas: [] } });
	});
	it("drop a query sent with them, refuse long markdown and a disagreeing kind", () => {
		expect(validateDefinition(def({ id: "t1", viz: "text", markdown: "x", query, grid })).panels[0].query.queries).toEqual([]);
		expect(refused(def({ id: "t1", viz: "text", markdown: "x".repeat(8_001), grid }))).toBe(400);
		expect(refused(def({ id: "t1", viz: "text", type: "query", markdown: "x", grid }))).toBe(400);
		expect(refused(def({ id: "t1", viz: "text", markdown: "a\u0000b", grid }))).toBe(400);
	});
	it("show only web and mail links", () => {
		expect(safeMarkdownUrl("https://status.example.com/a")).toBe("https://status.example.com/a");
		expect(safeMarkdownUrl("mailto:oncall@example.com")).toBe("mailto:oncall@example.com");
		for (const bad of ["javascript:alert(1)", " JaVaScRiPt:alert(1)", "data:text/html,<b>x</b>", "/settings", "//evil.example.com", "vbscript:x", "https://a b"]) expect(safeMarkdownUrl(bad)).toBe("");
	});
});

describe("logs and traces list panels", () => {
	it("hold their filters and no query", () => {
		const out = validateDefinition(def({ id: "l1", viz: "logs", list: { service: "api", search: "timeout", severities: ["ERROR", "FATAL"], limit: 50 }, grid }));
		expect(out.panels[0]).toMatchObject({ type: "list", list: { service: "api", search: "timeout", severities: ["ERROR", "FATAL"], status: "any", limit: 50 }, query: { queries: [], formulas: [] } });
		expect(validateDefinition(def({ id: "l2", viz: "traces", list: { status: "error" }, grid })).panels[0].list).toMatchObject({ status: "error", limit: 20 });
	});
	it("refuse unknown fields, severities, statuses and limits", () => {
		expect(refused(def({ id: "l1", viz: "logs", list: { sql: "SELECT 1" }, grid }))).toBe(400);
		expect(refused(def({ id: "l1", viz: "logs", list: { severities: ["LOUD"] }, grid }))).toBe(400);
		expect(refused(def({ id: "l1", viz: "traces", list: { status: "maybe" }, grid }))).toBe(400);
		expect(refused(def({ id: "l1", viz: "logs", list: { limit: 101 }, grid }))).toBe(400);
		expect(refused(def({ id: "l1", viz: "logs", list: { search: "x".repeat(201) }, grid }))).toBe(400);
	});
	it("ask the existing reads for the list", () => {
		const w = { start: Date.parse("2026-11-18T00:00:00Z"), end: Date.parse("2026-11-18T01:00:00Z") };
		expect(listRequest("logs", { service: "api", search: "timeout", severities: ["ERROR"], status: "any", limit: 10 }, w)).toEqual({
			timeLimit: { start: "2026-11-18T00:00:00.000Z", end: "2026-11-18T01:00:00.000Z", type: "CUSTOM" },
			limit: 10,
			offset: 0,
			sorting: { type: "Timestamp", direction: "desc" },
			selectedConfig: { serviceNames: ["api"], severities: ["ERROR"], search: "timeout" },
		});
		expect(listRequest("traces", { service: "", search: "", severities: [], status: "any", limit: 5 }, w).selectedConfig).toEqual({ statuses: ["ok", "error"] });
		expect(listRows("traces", [{ SpanId: "s", Timestamp: "t", ServiceName: "api", SpanName: "GET /", Duration: 2_500_000, StatusCode: "STATUS_CODE_ERROR" }])[0]).toMatchObject({ primary: "GET /", secondary: "2.5 ms", tone: "error" });
		expect(listRows("logs", [{ rowId: "r", SeverityText: "warn", Body: "slow" }])[0]).toMatchObject({ primary: "slow", tone: "warning" });
		expect(listRows("logs", "nope")).toEqual([]);
	});
	it("switch only between list kinds", () => {
		expect(vizChoicesFor("list")).toEqual(["logs", "traces"]);
		expect(vizChoicesFor("query")).toEqual(QUERY_VIZ_TYPES);
	});
});

const s = (name: string, values: (number | null)[], labels: Record<string, string> = {}): NamedSeries => ({ key: name, name, labels, values });

describe("visualization helpers", () => {
	const opts = { ...DEFAULT_OPTIONS, unit: "percent" as const, thresholds: [{ value: 90, color: "warning" as const }], mappings: [{ type: "value" as const, value: 0, text: "Down", color: "error" as const }] };
	it("maps values before formatting them, then thresholds", () => {
		expect(mapValue(0, opts.mappings)?.text).toBe("Down");
		expect(displayValue(0, opts)).toEqual({ text: "Down", color: "error" });
		expect(displayValue(95, opts)).toEqual({ text: "95.0%", color: "warning" });
		expect(displayValue(null, opts)).toEqual({ text: "—", color: null });
	});
	it("formats the new units", () => {
		expect(formatValue(2_500_000, "nanoseconds")).toBe("2.5 ms");
		expect(formatValue(42, "count")).toBe("42");
	});
	it("ranks series for top lists", () => {
		expect(rankSeries([s("a", [1, 2]), s("b", [9]), s("c", [null])], "last", 5).map((r) => r.name)).toEqual(["b", "a"]);
	});
	it("bins plain values and turns cumulative le buckets into per-bucket counts", () => {
		const bins = histogramBins([s("a", [0, 1, 2, 3, 4, 5, 6, 7, 8, 10])], 5);
		expect(bins.map((b) => b.count)).toEqual([2, 2, 2, 2, 2]);
		const le = histogramBins([s("le=0.1", [5], { le: "0.1" }), s("le=0.5", [8], { le: "0.5" }), s("le=+Inf", [10], { le: "+Inf" })], 20);
		expect(le.map((b) => [b.label, b.count])).toEqual([
			["≤ 0.1", 5],
			["≤ 0.5", 3],
			["> 0.5", 2],
		]);
		expect(histogramBins([s("a", [3, 3])], 10)).toEqual([{ label: "3", from: 3, to: 3, count: 2 }]);
	});
	it("merges equal states into runs", () => {
		const segs = stateSegments([0, 10, 20, 30], [0, 0, 95, null], opts);
		expect(segs.map((x) => [x.start, x.end, x.text])).toEqual([
			[0, 20, "Down"],
			[20, 30, "95.0%"],
			[30, 40, "—"],
		]);
	});
	it("pairs two series for the scatter plot", () => {
		expect(scatterPoints([s("x", [1, 2, null]), s("y", [10, 20, 30])], [100, 200, 300])).toEqual([
			{ x: 1, y: 10, t: 100 },
			{ x: 2, y: 20, t: 200 },
		]);
		expect(scatterPoints([s("x", [1])], [1])).toEqual([]);
	});
	it("round-trips the mapping lines", () => {
		const parsed = mappingsFromText("1 = Up success\n0 = Down error\n0..99.5 = Degraded warning\n100.. = Healthy\n..-1 = Negative");
		expect(parsed.bad).toBeNull();
		expect(parsed.mappings[2]).toEqual({ type: "range", from: 0, to: 99.5, text: "Degraded", color: "warning" });
		expect(parsed.mappings[3]).toEqual({ type: "range", from: 100, to: null, text: "Healthy", color: null });
		expect(mappingsFromText(mappingsToText(parsed.mappings)).mappings).toEqual(parsed.mappings);
		expect(mappingsFromText("what").bad).toBe("what");
	});
});

// Type-level: a panel may carry markdown or a list.
const _typed: Panel = { id: "x", title: "", description: "", type: "text", viz: "text", query: { queries: [], formulas: [] }, options: DEFAULT_OPTIONS, timeOverride: null, grid, markdown: "" };
void _typed;
