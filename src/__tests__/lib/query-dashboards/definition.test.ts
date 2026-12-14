/**
 * @jest-environment node
 *
 * SHIELD: query dashboards — a panel is the query engine's request; a
 * definition's shape is checked here and each panel goes through the engine's
 * own validator before it is saved. Layouts survive a save as they were
 * arranged, and the starter dashboards are valid and read only their own
 * workspace's sources.
 */
jest.mock("@/lib/platform/common", () => ({ connectorReadDataCollector: jest.fn(), dataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));

import { applyLayout, duplicatePanel, nudge, parseDefinition, placeBelow, panelRequest, GRID, DEFAULT_OPTIONS, type Panel } from "@/lib/query-dashboards/definition";
import { QueryDashboardError } from "@/lib/query-dashboards/errors";
import { starterDashboard } from "@/lib/query-dashboards/starters";
import { validateDefinition } from "@/lib/query-dashboards/validate";
import { parsePromQl } from "@/lib/query/promql/parse";
import { selectorsOf } from "@/lib/query/promql/ast";
import { staticSource } from "@/lib/query/sources";
import { WORKSPACE_IDS } from "@/lib/workspaces/catalog";

const panel = (over: Partial<Panel> & Record<string, unknown> = {}): Panel =>
	({
		id: "p1",
		title: "Errors",
		description: "",
		type: "query",
		viz: "timeseries",
		query: { queries: [{ name: "A", type: "promql", expr: 'sum(rate(spans_total{status="error"}[5m]))' }], formulas: [] },
		options: { ...DEFAULT_OPTIONS },
		timeOverride: null,
		grid: { x: 0, y: 0, w: 6, h: 9 },
		...over,
	}) as Panel;

const refused = (fn: () => unknown): QueryDashboardError => {
	try {
		fn();
	} catch (err) {
		if (err instanceof QueryDashboardError) return err;
		throw err;
	}
	throw new Error("expected a refusal");
};

describe("panel definitions", () => {
	it("accepts the engine's request shape: PromQL and builder queries, formulas and fill", () => {
		const def = validateDefinition({
			version: 1,
			time: "6h",
			panels: [
				panel({
					query: {
						queries: [
							{ name: "A", type: "promql", expr: 'sum(rate(spans_total{status="error"}[5m]))', hidden: true },
							{ name: "B", type: "builder", source: "spans_total", filters: [{ label: "kind", op: "=", value: "server" }], fn: "rate", range: "5m", aggregate: "sum", by: [], hidden: true },
						],
						formulas: [{ name: "F1", expr: "A / B * 100", fill: "zero" }],
					},
				}),
			],
			variables: [],
		});
		expect(def.panels[0].query.formulas[0]).toEqual({ name: "F1", expr: "A / B * 100", fill: "zero" });
		expect(def.panels[0].query.queries[1]).toMatchObject({ type: "builder", source: "spans_total" });
	});

	it.each([
		["an unknown top-level field", { panels: [], tenant: "other" }],
		["an unknown panel query field", { panels: [panel({ query: { queries: [{ name: "A", expr: "x", databaseConfigId: "db2" }], formulas: [] } as never })] }],
		["a visualization that does not exist", { panels: [panel({ viz: "sankey" as never })] }],
		["a panel outside the grid", { panels: [panel({ grid: { x: 10, y: 0, w: 6, h: 9 } })] }],
		["two panels with one id", { panels: [panel(), panel()] }],
		["no queries", { panels: [panel({ query: { queries: [], formulas: [] } })] }],
		["duplicate query names", { panels: [panel({ query: { queries: [{ name: "A", type: "promql", expr: "x" }], formulas: [{ name: "A", expr: "A", fill: "none" }] } })] }],
		["a bad fill policy", { panels: [panel({ query: { queries: [{ name: "A", type: "promql", expr: "x" }], formulas: [{ name: "F", expr: "A", fill: "linear" as never }] } })] }],
		["a builder form that is not one", { panels: [panel({ query: { queries: [{ name: "A", type: "builder", source: "spans_total", filters: [], fn: "predict_linear", range: "5m", aggregate: null, by: [] }], formulas: [] } })] }],
		["a gauge whose minimum is not below its maximum", { panels: [panel({ options: { ...DEFAULT_OPTIONS, min: 10, max: 5 } })] }],
		["a text field with control characters", { panels: [panel({ title: "a\u0000b" })] }],
	])("refuses %s with a 400", (_, def) => {
		const err = refused(() => validateDefinition(def));
		expect(err.status).toBe(400);
	});

	it("runs each panel through the engine's PromQL parser and names the panel it refuses", () => {
		const err = refused(() => validateDefinition({ panels: [panel(), panel({ id: "p2", title: "Sub", query: { queries: [{ name: "A", type: "promql", expr: "rate(spans_total[5m:1m])" }], formulas: [] } })] }));
		expect(err).toMatchObject({ status: 400, code: "panel", panel: "p2" });
		expect(err.message).toContain("subqueries");
		const syntax = refused(() => validateDefinition({ panels: [panel({ query: { queries: [{ name: "A", type: "promql", expr: "sum(rate(" }], formulas: [] } })] }));
		expect(syntax.code).toBe("panel");
		const formula = refused(() => validateDefinition({ panels: [panel({ query: { queries: [{ name: "A", type: "promql", expr: "spans_total" }], formulas: [{ name: "F1", expr: "A +", fill: "none" }] } })] }));
		expect(formula.message).toContain("F1");
	});

	it("refuses more panels than a dashboard holds", () => {
		const panels = Array.from({ length: 41 }, (_, i) => panel({ id: `p${i}` }));
		expect(refused(() => validateDefinition({ panels })).code).toBe("limit");
	});

	it("refuses a query that uses a variable the dashboard does not define", () => {
		const err = refused(() => validateDefinition({ panels: [panel({ query: { queries: [{ name: "A", type: "promql", expr: 'sum(rate(spans_total{service="$service"}[5m]))' }], formulas: [] } })] }));
		expect(err.status).toBe(400);
		expect(err.message).toContain("$service");
		expect(() =>
			validateDefinition({
				panels: [panel({ query: { queries: [{ name: "A", type: "promql", expr: 'sum(rate(spans_total{service="$service"}[5m]))' }], formulas: [] } })],
				variables: [{ name: "service", label: "Service", kind: "custom", values: ["checkout"], multi: false, includeAll: true }],
			})
		).not.toThrow();
	});
});

describe("layout", () => {
	it("keeps the positions the grid reports, clamped to the grid, and ignores unknown ids", () => {
		const panels = [panel(), panel({ id: "p2", grid: { x: 6, y: 0, w: 6, h: 9 } })];
		const moved = applyLayout(panels, [
			{ i: "p2", x: 0, y: 9, w: 12, h: 12 },
			{ i: "p1", x: 11, y: 0, w: 6, h: 1 },
			{ i: "ghost", x: 0, y: 0, w: 1, h: 1 },
		]);
		expect(moved.map((p) => [p.id, p.grid])).toEqual([
			["p1", { x: 6, y: 0, w: 6, h: GRID.minH }],
			["p2", { x: 0, y: 9, w: 12, h: 12 }],
		]);
		// A position that did not change keeps the same object (no spurious unsaved change).
		expect(applyLayout(panels, [{ i: "p1", ...panels[0].grid }])[0]).toBe(panels[0]);
		// What is saved reads back the same.
		const saved = validateDefinition({ panels: moved });
		expect(saved.panels.map((p) => p.grid)).toEqual(moved.map((p) => p.grid));
	});

	it("moves and resizes one cell per key press, staying on the grid", () => {
		const g = { x: 0, y: 0, w: 6, h: 9 };
		expect(nudge(g, "ArrowLeft", false)).toEqual(g);
		expect(nudge(g, "ArrowRight", false)).toEqual({ ...g, x: 1 });
		expect(nudge({ ...g, x: 6 }, "ArrowRight", false)).toEqual({ ...g, x: 6 });
		expect(nudge(g, "ArrowDown", true)).toEqual({ ...g, h: 10 });
		expect(nudge({ ...g, w: GRID.minW }, "ArrowLeft", true).w).toBe(GRID.minW);
		expect(nudge({ ...g, x: 6 }, "ArrowRight", true).w).toBe(6);
	});

	it("places a new or duplicated panel beside the last row, or below it", () => {
		const panels = [panel()];
		expect(placeBelow(panels)).toEqual({ x: 6, y: 0, w: 6, h: 9 });
		expect(placeBelow([...panels, panel({ id: "p2", grid: { x: 6, y: 0, w: 6, h: 9 } })])).toEqual({ x: 0, y: 9, w: 6, h: 9 });
		const copy = duplicatePanel(panels, "p1", (t) => `${t} (copy)`);
		expect(copy).toMatchObject({ title: "Errors (copy)", grid: { x: 6, y: 0 } });
		expect(copy?.id).not.toBe("p1");
		expect(copy?.query).toEqual(panels[0].query);
		expect(copy?.query).not.toBe(panels[0].query);
	});
});

describe("panel requests", () => {
	it("sends builder queries as the PromQL they stand for, with the dashboard's window and the panel's own step", () => {
		const body = panelRequest(
			{ queries: [{ name: "A", type: "builder", source: "rasp_events_total", filters: [], fn: "increase", range: "1h", aggregate: "sum", by: ["attack"] }], formulas: [], step: 600 },
			{ start: 1, end: 2, step: 60 }
		);
		expect(body).toEqual({ start: 1, end: 2, step: 600, queries: [{ name: "A", type: "promql", expr: "sum by (attack) (increase(rasp_events_total[1h]))" }], formulas: [] });
	});
});

describe("starter dashboards", () => {
	it.each(WORKSPACE_IDS)("the %s starter passes the engine's validator and reads only its own workspace's sources", (workspace) => {
		const starter = starterDashboard(workspace);
		const def = validateDefinition(starter.definition);
		expect(def.panels.length).toBeGreaterThanOrEqual(4);
		for (const p of def.panels) {
			for (const q of p.query.queries) {
				const expr = q.type === "promql" ? q.expr : "";
				for (const { sel } of selectorsOf(parsePromQl(expr))) expect(staticSource(sel.metric)?.workspace).toBe(workspace);
			}
		}
	});

	it("keeps billed and estimated cost in separate panels", () => {
		const def = starterDashboard("finance").definition;
		for (const p of def.panels) {
			const text = JSON.stringify(p.query);
			expect(text.includes("vendor_billed_cost_total") && text.includes("ai_usage_cost_usd_total")).toBe(false);
		}
	});

	it("reads back a stored definition the same way it was saved", () => {
		const def = starterDashboard("security").definition;
		expect(parseDefinition(JSON.parse(JSON.stringify(def)))).toEqual(def);
	});
});
