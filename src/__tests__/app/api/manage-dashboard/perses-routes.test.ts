/**
 * @jest-environment node
 *
 * SHIELD: dashboards as code — the Perses routes: each is guarded by the
 * dashboard permission it needs (read to export, create to preview and
 * import, with a data source required), import is audited, bad files and ids
 * are a 400 with nothing written, the board is created through the native
 * import in the caller's own data source, and export answers a Perses file.
 */
jest.mock("@/lib/access/route-access", () => ({ withRouteAccess: jest.fn((_key: string, handler: unknown) => handler) }));
jest.mock("@/lib/audit/route", () => ({ withAudit: jest.fn((handler: unknown) => handler) }));
const mockImport = jest.fn();
const mockLayout = jest.fn();
jest.mock("@/lib/platform/manage-dashboard/board", () => ({
	importBoardLayout: (...a: unknown[]) => mockImport(...a),
	getBoardLayout: (...a: unknown[]) => mockLayout(...a),
}));

import { parse } from "yaml";
import * as Exporter from "@/app/api/manage-dashboard/board/[id]/layout/perses/route";
import * as Importer from "@/app/api/manage-dashboard/board/layout/perses/route";
import * as Preview from "@/app/api/manage-dashboard/board/layout/perses/preview/route";
import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";

const m = getMessage();
const BOARD = "11111111-2222-3333-4444-555555555555";
const post = (handler: unknown, body: string) => (handler as (r: Request, c: unknown) => Promise<Response>)(new Request("http://localhost/x", { method: "POST", body }), {});
const get = (id: string, query = "") => (Exporter.GET as unknown as (r: Request, c: unknown) => Promise<Response>)(new Request(`http://localhost/x${query}`), { params: { id } });

const DASHBOARD = JSON.stringify({
	kind: "Dashboard",
	metadata: { name: "checkout", project: "p" },
	spec: {
		display: { name: "Checkout" },
		panels: {
			calls: {
				kind: "Panel",
				spec: {
					display: { name: "Calls" },
					plugin: { kind: "TimeSeriesChart", spec: {} },
					queries: [{ kind: "TimeSeriesQuery", spec: { plugin: { kind: "ClickHouseTimeSeriesQuery", spec: { query: "SELECT toStartOfMinute(Timestamp) AS time, count() AS calls FROM otel_traces GROUP BY time" } } } }],
				},
			},
			cpu: {
				kind: "Panel",
				spec: { display: { name: "CPU" }, plugin: { kind: "TimeSeriesChart", spec: {} }, queries: [{ kind: "TimeSeriesQuery", spec: { plugin: { kind: "PrometheusTimeSeriesQuery", spec: { query: "rate(x[5m])" } } } }] },
			},
		},
		layouts: [{ kind: "Grid", spec: { items: [{ x: 0, y: 0, width: 12, height: 10, content: { $ref: "#/spec/panels/calls" } }] } }],
	},
});

beforeEach(() => {
	mockImport.mockReset().mockResolvedValue({ data: { id: BOARD } });
	mockLayout.mockReset();
});

it("guards each route with the dashboard permission it needs, and audits import", () => {
	const calls = (withRouteAccess as unknown as jest.Mock).mock.calls.map(([key, , options]) => [key, options]);
	expect(calls).toEqual([
		["dashboard.read", { requireDbConfig: true }],
		["dashboard.create", { requireDbConfig: true }],
		["dashboard.create", { requireDbConfig: true }],
	]);
	expect(withAudit as unknown as jest.Mock).toHaveBeenCalledTimes(1);
});

it("previews each panel and saves nothing", async () => {
	const res = await post(Preview.POST, DASHBOARD);
	expect(res.status).toBe(200);
	const { data } = await res.json();
	expect(data).toMatchObject({ title: "Checkout", importable: 1 });
	expect(data.panels.map((p: any) => [p.key, p.ok])).toEqual([
		["calls", true],
		["cpu", false],
	]);
	expect(data.panels[1].reason).toBe(m.PERSES_REASON_QUERY_KIND("PrometheusTimeSeriesQuery"));
	expect(data.payload).toBeUndefined();
	expect(mockImport).not.toHaveBeenCalled();
});

it("creates the board from the panels that map, through the native import", async () => {
	const res = await post(Importer.POST, DASHBOARD);
	expect(res.status).toBe(201);
	expect((await res.json()).data.id).toBe(BOARD);
	expect(mockImport).toHaveBeenCalledTimes(1);
	const [payload, databaseConfigId] = mockImport.mock.calls[0];
	expect(databaseConfigId).toBeUndefined();
	expect(Object.values(payload.widgets).map((w: any) => [w.title, w.type, w.properties.xAxis, w.properties.yAxis])).toEqual([["Calls", "LINE_CHART", "time", "calls"]]);
	expect(payload.layouts.lg).toEqual([{ i: "perses-0", x: 0, y: 0, w: 2, h: 2 }]);
});

it("answers 400 to a file that is not a Perses dashboard, or has nothing to import, and writes nothing", async () => {
	for (const body of ["", "kind: [", JSON.stringify({ kind: "Dashboard" }), "a: &a [1]\nb: *a\nkind: Dashboard\nspec: {}"]) {
		for (const handler of [Preview.POST, Importer.POST]) {
			const res = await post(handler, body);
			expect(res.status).toBe(400);
			expect((await res.json()).err).toMatch(/^This Perses dashboard cannot be imported/);
		}
	}
	const nothing = JSON.parse(DASHBOARD);
	delete nothing.spec.panels.calls;
	const res = await post(Importer.POST, JSON.stringify(nothing));
	expect(res.status).toBe(400);
	expect((await res.json()).err).toBe(m.PERSES_IMPORT_NOTHING);
	expect(mockImport).not.toHaveBeenCalled();
});

it("says so when the native import fails", async () => {
	mockImport.mockResolvedValue({ err: "Board create failed!" });
	const res = await post(Importer.POST, DASHBOARD);
	expect(res.status).toBe(500);
	expect((await res.json()).err).toBe(m.PERSES_IMPORT_FAILED);
});

it("exports a board as Perses YAML or JSON, and refuses a bad or unknown id", async () => {
	mockLayout.mockResolvedValue({
		data: {
			title: "Checkout",
			widgets: { w1: { id: "w1", title: "Calls", type: "LINE_CHART", properties: { xAxis: "time", yAxis: "calls" }, config: { query: "SELECT t AS time, n AS calls FROM x WHERE t >= parseDateTimeBestEffort('{{filter.timeLimit.start}}')" } } },
			layouts: { lg: [{ i: "w1", x: 1, y: 2, w: 2, h: 1 }] },
		},
	});
	const yaml = await get(BOARD);
	expect(yaml.status).toBe(200);
	expect(yaml.headers.get("Content-Disposition")).toBe('attachment; filename="checkout.perses.yaml"');
	expect(yaml.headers.get("X-Shield360-Not-Exported")).toBe("0");
	const doc = parse(await yaml.text());
	expect(doc.spec.layouts[0].spec.items[0]).toMatchObject({ x: 6, y: 10, width: 12, height: 5, content: { $ref: "#/spec/panels/calls" } });
	expect(doc.spec.panels.calls.spec.queries[0].spec.plugin.spec.query).toContain("'{start}'");
	expect(mockLayout).toHaveBeenCalledWith(BOARD);

	const json = await get(BOARD, "?format=json");
	expect(json.headers.get("Content-Type")).toMatch(/json/);
	const jsonText = await json.text();
	expect(JSON.parse(jsonText).kind).toBe("Dashboard");

	expect((await get("x' OR 1=1")).status).toBe(400);
	mockLayout.mockResolvedValue({ err: "Board data not found!" });
	expect((await get(BOARD)).status).toBe(404);
});
