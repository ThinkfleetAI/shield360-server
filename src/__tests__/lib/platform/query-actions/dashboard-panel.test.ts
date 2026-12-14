// SHIELD: query actions — "Add to dashboard": the panel's query is built from
// checked clauses only (no SQL), placed below the board's panels, on an
// existing board or a new one.
const mockCreateBoard = jest.fn();
const mockLayout = jest.fn();
const mockCreateWidget = jest.fn();
const mockCollector = jest.fn();

jest.mock("@/lib/platform/manage-dashboard/board", () => ({
	createBoard: (...a: unknown[]) => mockCreateBoard(...a),
	getBoardLayout: (...a: unknown[]) => mockLayout(...a),
}));
jest.mock("@/lib/platform/manage-dashboard/widget", () => ({ createWidget: (...a: unknown[]) => mockCreateWidget(...a) }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: (...a: unknown[]) => mockCollector(...a) }));

import { buildQueryPanelWidget, nextPanelPosition, parsePanelRequest, PANEL_WIDGET_TYPE } from "@/lib/platform/query-actions/dashboard-panel";
import { addQueryPanel } from "@/lib/platform/query-actions/dashboard-panel-server";
import type { FilterClause } from "@/lib/platform/filter-query/model";

const BOARD = "0b9a4d6c-4c1e-4c4a-9d8e-0f3a1c2b3d4e";
const service: FilterClause = { scope: "field", key: "service", op: "is", values: ["checkout"] };
const status: FilterClause = { scope: "attribute", key: "http.response.status_code", op: "is_not", values: ["200"] };

beforeEach(() => {
	mockCreateBoard.mockReset().mockResolvedValue({ data: { id: "new-board" } });
	mockLayout.mockReset().mockResolvedValue({ data: { id: BOARD, title: "Checkout", layouts: { lg: [{ y: 0, h: 2 }, { y: 2, h: 3 }] } } });
	mockCreateWidget.mockReset().mockImplementation(async (w: unknown) => ({ data: w }));
	mockCollector.mockReset().mockResolvedValue({ data: "ok" });
});

describe("parsePanelRequest", () => {
	const good = { signal: "logs", clauses: [service], title: " Checkout logs ", board: { kind: "existing", id: BOARD } };

	it("accepts clauses, a title and a board, trimmed", () => {
		expect(parsePanelRequest(good)).toEqual({ ok: true, value: { signal: "logs", clauses: [service], title: "Checkout logs", board: { kind: "existing", id: BOARD } } });
		expect(parsePanelRequest({ ...good, board: { kind: "new", title: "Triage" } })).toEqual(expect.objectContaining({ ok: true }));
	});

	it.each([
		["a body that is not an object", "x", "body"],
		["a metrics signal", { ...good, signal: "metrics" }, "signal"],
		["SQL text", { ...good, clauses: "SELECT count() FROM otel_logs" }, "clauses"],
		["a malformed clause", { ...good, clauses: [{ scope: "field", key: "service", op: "like", values: ["%"] }] }, "clauses"],
		["a value the store would escape", { ...good, clauses: [{ ...service, values: ["it's"] }] }, "clause_value"],
		["a long title", { ...good, title: "x".repeat(121) }, "title"],
		["a control character", { ...good, title: "a\nb" }, "title"],
		["an id that is not a uuid", { ...good, board: { kind: "existing", id: "1' OR '1" } }, "board"],
		["a new board with no name", { ...good, board: { kind: "new", title: "" } }, "board"],
		["an unknown board kind", { ...good, board: { kind: "any" } }, "board"],
	])("refuses %s", (_name, body, error) => {
		expect(parsePanelRequest(body)).toEqual({ ok: false, error });
	});
});

describe("the panel", () => {
	it("is a count over time built from the clauses, never SQL", () => {
		const widget = buildQueryPanelWidget("w1", "traces", [service, status], "Spans", "d");
		expect(widget.type).toBe(PANEL_WIDGET_TYPE);
		expect(widget.properties).toEqual(expect.objectContaining({ xAxis: "label", yAxis: "count" }));
		expect(widget.config).toEqual({
			signal: "traces",
			structuredQuery: { mode: "timeseries", query: { signal: "traces", filterClauses: [service, status], aggregations: [{ fn: "count", as: "count" }] } },
		});
		expect(JSON.stringify(widget.config)).not.toMatch(/SELECT|FROM/i);
		expect(widget.config).not.toHaveProperty("query");
	});

	it("goes below the board's panels", () => {
		expect(nextPanelPosition([])).toEqual({ x: 0, y: 0, w: 2, h: 2 });
		expect(nextPanelPosition([{ y: 0, h: 2 }, { y: 2, h: 3 }, { y: "x", h: 1 }])).toEqual({ x: 0, y: 5, w: 2, h: 2 });
	});
});

describe("addQueryPanel", () => {
	it("adds the widget to an existing board, below what is there", async () => {
		const out = await addQueryPanel({ signal: "logs", clauses: [service], title: "Checkout logs", board: { kind: "existing", id: BOARD } }, "desc");
		expect(out).toEqual({ status: 200, data: { boardId: BOARD, boardTitle: "Checkout", widgetId: expect.any(String) } });
		expect(mockCreateBoard).not.toHaveBeenCalled();
		const widget = mockCreateWidget.mock.calls[0][0];
		expect(widget.config.structuredQuery.query.filterClauses).toEqual([service]);
		expect(mockCollector).toHaveBeenCalledWith(
			{ table: "shield360_board_widget", values: [{ board_id: BOARD, widget_id: widget.id, position: JSON.stringify({ x: 0, y: 5, w: 2, h: 2 }) }] },
			"insert"
		);
	});

	it("creates a new board first", async () => {
		const out = await addQueryPanel({ signal: "traces", clauses: [], title: "Spans", board: { kind: "new", title: "Triage" } }, "desc");
		expect(mockCreateBoard).toHaveBeenCalledWith(expect.objectContaining({ title: "Triage", isMainDashboard: false }));
		expect(out.data?.boardId).toBe("new-board");
	});

	it("answers 404 for a board this database does not hold, and saves nothing", async () => {
		mockLayout.mockResolvedValue({ err: "not found" });
		const out = await addQueryPanel({ signal: "logs", clauses: [], title: "x", board: { kind: "existing", id: BOARD } }, "d");
		expect(out.status).toBe(404);
		expect(mockCreateWidget).not.toHaveBeenCalled();
	});

	it("refuses a clause a saved query may not keep", async () => {
		const out = await addQueryPanel({ signal: "logs", clauses: [{ scope: "attribute", key: "user.email", op: "exists", values: [] }], title: "x", board: { kind: "existing", id: BOARD } }, "d");
		expect(out.status).toBe(400);
		expect(mockCreateWidget).not.toHaveBeenCalled();
	});
});
