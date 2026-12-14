/**
 * @jest-environment node
 *
 * SHIELD: dashboards as code — reading, creating, replacing and removing a
 * whole dashboard in one database config. Every ClickHouse call names the
 * caller's config; a missing board is a 404 but a failed read is a 500 (so
 * Terraform never forgets a dashboard because a read failed); a replace
 * keeps the id, and old widgets go only when no other board shows them.
 */
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn() }));
jest.mock("@/lib/platform/manage-dashboard/board", () => ({
	getBoardLayout: jest.fn(),
	importBoardLayout: jest.fn(),
	updateBoardLayout: jest.fn(),
	deleteBoard: jest.fn(),
}));
jest.mock("@/lib/platform/manage-dashboard/widget", () => ({ createWidget: jest.fn(), deleteWidget: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
// AlertError comes from the alerts scope module, which loads the session stack.
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => null) }));
jest.mock("@/lib/db-config", () => ({ getDBConfigByUser: jest.fn(async () => null) }));

import { dataCollector } from "@/lib/platform/common";
import { deleteBoard, getBoardLayout, importBoardLayout, updateBoardLayout } from "@/lib/platform/manage-dashboard/board";
import { createWidget, deleteWidget } from "@/lib/platform/manage-dashboard/widget";
import {
	createDashboardDefinition,
	deleteDashboardDefinition,
	readDashboardDefinition,
	replaceDashboardDefinition,
} from "@/lib/platform/manage-dashboard/definition";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const BOARD = "0b0e0f00-0000-4000-8000-000000000001";
const OLD_W = "0b0e0f00-0000-4000-8000-0000000000a1";
const SHARED_W = "0b0e0f00-0000-4000-8000-0000000000a2";
const CFG = "cfg_b";

const doc = {
	title: "Checkout",
	description: "Health",
	tags: ["checkout"],
	widgets: { errors: { id: "errors", title: "Errors", type: "STAT_CARD", config: { query: "SELECT 1" } } },
	layouts: { lg: [{ i: "errors", x: 0, y: 0, w: 3, h: 2 }] },
};

/** Answers the module's own queries: the board row, its widgets, and which widgets are still shown. */
function database({ board = true, readFails = false, stillShown = [SHARED_W] }: { board?: boolean; readFails?: boolean; stillShown?: string[] } = {}) {
	mocked(dataCollector).mockImplementation(async ({ query }: { query: string }, type: string) => {
		if (type === "exec") return { data: { query_id: "q" } };
		if (readFails) return { err: "Code: 210. Connection refused" };
		if (query.includes("is_main_dashboard AS isMainDashboard")) return { data: board ? [{ isMainDashboard: false }] : [] };
		if (query.includes("WHERE board_id = {id:UUID}")) return { data: [{ widgetId: OLD_W }, { widgetId: SHARED_W }] };
		if (query.includes("WHERE widget_id IN")) return { data: stillShown.map((widgetId) => ({ widgetId })) };
		return { data: [] };
	});
}

beforeEach(() => {
	jest.clearAllMocks();
	database();
	mocked(getBoardLayout).mockResolvedValue({ data: { title: "Checkout", widgets: {}, layouts: { lg: [] } } });
	mocked(importBoardLayout).mockResolvedValue({ data: { id: BOARD } });
	mocked(updateBoardLayout).mockResolvedValue({ data: "ok", err: null });
	mocked(deleteBoard).mockResolvedValue({ data: "ok" });
	mocked(createWidget).mockResolvedValue({ data: {} });
	mocked(deleteWidget).mockResolvedValue({ data: {} });
});

it("reads in the caller's config only", async () => {
	const result = await readDashboardDefinition(BOARD, CFG);
	expect(result.id).toBe(BOARD);
	expect(result.definition).toEqual(expect.objectContaining({ formatVersion: 2, title: "Checkout" }));
	expect(mocked(dataCollector).mock.calls.every(([, , cfg]) => cfg === CFG)).toBe(true);
	expect(mocked(getBoardLayout).mock.calls[0]).toEqual([BOARD, CFG]);
	// The id is bound, never spliced into the SQL.
	expect(mocked(dataCollector).mock.calls[0][0]).toEqual(expect.objectContaining({ query_params: { id: BOARD } }));
});

it("is 404 for an unknown or malformed id, and 500 when the read itself fails", async () => {
	await expect(readDashboardDefinition("x'; DROP TABLE shield360_board --", CFG)).rejects.toMatchObject({ status: 404 });
	expect(dataCollector).not.toHaveBeenCalled();
	database({ board: false });
	await expect(readDashboardDefinition(BOARD, CFG)).rejects.toMatchObject({ status: 404 });
	database({ readFails: true });
	await expect(readDashboardDefinition(BOARD, CFG)).rejects.toMatchObject({ status: 500 });
});

it("creates through the import path in the caller's config, and refuses a document without a title", async () => {
	await createDashboardDefinition(doc, CFG);
	expect(mocked(importBoardLayout).mock.calls[0]).toEqual([doc, CFG]);
	await expect(createDashboardDefinition({ widgets: {} }, CFG)).rejects.toMatchObject({ status: 400 });
	await expect(createDashboardDefinition([], CFG)).rejects.toMatchObject({ status: 400 });
	expect(importBoardLayout).toHaveBeenCalledTimes(1);
});

it("replaces the content in place: fresh widgets, the layout pointed at them, the row updated with bound values", async () => {
	await replaceDashboardDefinition(BOARD, doc, CFG);
	const created = mocked(createWidget).mock.calls.map(([w, cfg]) => [w.id, w.title, cfg]);
	expect(created).toHaveLength(1);
	const [newId, title, cfg] = created[0];
	expect(newId).not.toBe("errors");
	expect([title, cfg]).toEqual(["Errors", CFG]);
	const [boardId, layout, layoutCfg] = mocked(updateBoardLayout).mock.calls[0];
	expect([boardId, layoutCfg]).toEqual([BOARD, CFG]);
	expect(layout.layouts.lg).toEqual([{ i: newId, x: 0, y: 0, w: 3, h: 2 }]);
	const update = mocked(dataCollector).mock.calls.find(([p, type]) => type === "exec" && p.query.startsWith("ALTER TABLE"));
	expect(update?.[0].query_params).toEqual(expect.objectContaining({ id: BOARD, title: "Checkout", tags: '["checkout"]' }));
	expect(update?.[0].clickhouse_settings).toEqual({ mutations_sync: "2" });
	expect(update?.[0].query).not.toContain("Checkout");
	// The old widget only this board showed goes; the one another board still shows stays.
	expect(mocked(deleteWidget).mock.calls).toEqual([[OLD_W, CFG]]);
});

it("leaves the dashboard as it was when a widget cannot be created", async () => {
	mocked(createWidget).mockResolvedValueOnce({ data: {} }).mockResolvedValueOnce({ err: "insert failed" });
	const two = { ...doc, widgets: { ...doc.widgets, b: { id: "b", title: "B", type: "TABLE" } }, layouts: { lg: [...doc.layouts.lg, { i: "b", x: 3, y: 0, w: 3, h: 2 }] } };
	await expect(replaceDashboardDefinition(BOARD, two, CFG)).rejects.toMatchObject({ status: 500 });
	expect(updateBoardLayout).not.toHaveBeenCalled();
	// The one widget made before the failure is removed again.
	expect(mocked(deleteWidget).mock.calls).toHaveLength(1);
});

it("does not replace a board the caller's config does not hold", async () => {
	database({ board: false });
	await expect(replaceDashboardDefinition(BOARD, doc, CFG)).rejects.toMatchObject({ status: 404 });
	expect(createWidget).not.toHaveBeenCalled();
});

it("deletes the board and the widgets only it showed", async () => {
	await expect(deleteDashboardDefinition(BOARD, CFG)).resolves.toEqual({ id: BOARD });
	expect(mocked(deleteBoard).mock.calls[0]).toEqual([BOARD, CFG]);
	expect(mocked(deleteWidget).mock.calls).toEqual([[OLD_W, CFG]]);
	database({ board: false });
	await expect(deleteDashboardDefinition(BOARD, CFG)).rejects.toMatchObject({ status: 404 });
});

it("keeps every widget when it cannot tell which are still shown", async () => {
	mocked(dataCollector).mockImplementation(async ({ query }: { query: string }, type: string) => {
		if (type === "exec") return { data: { query_id: "q" } };
		if (query.includes("is_main_dashboard AS isMainDashboard")) return { data: [{ isMainDashboard: false }] };
		if (query.includes("WHERE board_id = {id:UUID}")) return { data: [{ widgetId: OLD_W }] };
		return { err: "timeout" };
	});
	await deleteDashboardDefinition(BOARD, CFG);
	expect(deleteWidget).not.toHaveBeenCalled();
});
