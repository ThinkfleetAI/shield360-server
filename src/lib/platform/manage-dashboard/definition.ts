import getMessage from "@/constants/messages";
import { AlertError } from "@/lib/alerts/scope";
import { dataCollector } from "@/lib/platform/common";
import { consoleLog } from "@/utils/log";
import type { Widget } from "@/types/manage-dashboard";
import { deleteBoard, getBoardLayout, importBoardLayout, updateBoardLayout } from "./board";
import { normalizeImportedDashboard, toExportDashboardPayload } from "./board-format";
import { SHIELD360_BOARD_TABLE_NAME, SHIELD360_BOARD_WIDGET_TABLE_NAME } from "./table-details";
import { createWidget, deleteWidget } from "./widget";

// SHIELD: dashboards as code — a whole dashboard as one JSON document (the
// portable export format), read, created, replaced and removed in one
// database config. The Terraform provider manages dashboards through this.
//
// Every function takes the database config explicitly: the caller is placed
// by the route (a verified API key's own config, or the session's current
// one), never by an id in the request. A board another config holds is "not
// found" here, because each config's boards live in its own database.
//
// Replacing a dashboard keeps its id. Its widgets are created afresh, the
// layout is pointed at them, and the old widgets are removed unless another
// board still shows them.

const BOARD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SYNC = { mutations_sync: "2" } as const;

export const isBoardId = (v: unknown): v is string => typeof v === "string" && BOARD_ID.test(v);

function requireBoardId(id: unknown): string {
	if (!isBoardId(id)) throw new AlertError(getMessage().DASHBOARD_DEFINITION_NOT_FOUND, 404);
	return id.toLowerCase();
}

function failed(what: string, err: unknown): never {
	consoleLog(`Dashboard definition ${what} failed: ${String(err).slice(0, 300)}`);
	throw new AlertError(getMessage().DASHBOARD_DEFINITION_SAVE_FAILED, 500);
}

/** Whether the board exists in this config. A failed read is an error, never "gone". */
async function boardRow(id: string, databaseConfigId: string): Promise<{ isMainDashboard: boolean } | null> {
	const { data, err } = await dataCollector(
		{
			query: `SELECT is_main_dashboard AS isMainDashboard FROM ${SHIELD360_BOARD_TABLE_NAME} WHERE id = {id:UUID} LIMIT 1`,
			query_params: { id },
		},
		"query",
		databaseConfigId
	);
	if (err) {
		consoleLog(`Dashboard definition read failed: ${String(err).slice(0, 300)}`);
		throw new AlertError(getMessage().DASHBOARD_DEFINITION_READ_FAILED, 500);
	}
	const row = (data as { isMainDashboard?: boolean | number }[] | undefined)?.[0];
	return row ? { isMainDashboard: Boolean(row.isMainDashboard) } : null;
}

async function widgetIdsOf(boardId: string, databaseConfigId: string): Promise<string[]> {
	const { data, err } = await dataCollector(
		{
			query: `SELECT DISTINCT toString(widget_id) AS widgetId FROM ${SHIELD360_BOARD_WIDGET_TABLE_NAME} WHERE board_id = {id:UUID} LIMIT 1000`,
			query_params: { id: boardId },
		},
		"query",
		databaseConfigId
	);
	if (err) failed("widget read", err);
	return ((data as { widgetId: string }[]) || []).map((r) => r.widgetId);
}

/** Removes widgets that no board shows any more. */
async function removeUnusedWidgets(widgetIds: string[], databaseConfigId: string) {
	const ids = widgetIds.filter(isBoardId);
	if (!ids.length) return;
	const { data, err } = await dataCollector(
		{
			query: `SELECT DISTINCT toString(widget_id) AS widgetId FROM ${SHIELD360_BOARD_WIDGET_TABLE_NAME} WHERE widget_id IN {ids:Array(UUID)} LIMIT 1000`,
			query_params: { ids },
		},
		"query",
		databaseConfigId
	);
	// Leaving a widget behind is harmless; removing one still shown is not.
	if (err) return;
	const used = new Set(((data as { widgetId: string }[]) || []).map((r) => r.widgetId));
	for (const id of ids) if (!used.has(id)) await deleteWidget(id, databaseConfigId);
}

/** The dashboard as the portable export document. */
export async function readDashboardDefinition(rawId: unknown, databaseConfigId: string): Promise<{ id: string; definition: Record<string, unknown> }> {
	const id = requireBoardId(rawId);
	if (!(await boardRow(id, databaseConfigId))) throw new AlertError(getMessage().DASHBOARD_DEFINITION_NOT_FOUND, 404);
	const layout = await getBoardLayout(id, databaseConfigId);
	if (layout.err || !layout.data) {
		consoleLog(`Dashboard definition layout read failed: ${String(layout.err).slice(0, 300)}`);
		throw new AlertError(getMessage().DASHBOARD_DEFINITION_READ_FAILED, 500);
	}
	return { id, definition: toExportDashboardPayload(layout.data as unknown as Record<string, unknown>) };
}

/** A new dashboard from a document. */
export async function createDashboardDefinition(body: unknown, databaseConfigId: string) {
	const normalized = normalizeImportedDashboard(body);
	if ("err" in normalized) throw new AlertError(normalized.err, 400);
	const result = await importBoardLayout(body, databaseConfigId);
	if (result.err || !result.data) failed("create", result.err);
	return readDashboardDefinition(result.data.id, databaseConfigId);
}

/** Replaces a dashboard's whole content, keeping its id. */
export async function replaceDashboardDefinition(rawId: unknown, body: unknown, databaseConfigId: string) {
	const id = requireBoardId(rawId);
	const normalized = normalizeImportedDashboard(body);
	if ("err" in normalized) throw new AlertError(normalized.err, 400);
	if (!(await boardRow(id, databaseConfigId))) throw new AlertError(getMessage().DASHBOARD_DEFINITION_NOT_FOUND, 404);
	const doc = normalized.data;
	const previous = await widgetIdsOf(id, databaseConfigId);

	// New widgets first, so a failure leaves the dashboard as it was.
	const fresh = new Map<string, Widget>();
	for (const widget of Object.values(doc.widgets)) fresh.set(widget.id, { ...widget, id: crypto.randomUUID() });
	const created: string[] = [];
	for (const widget of Array.from(fresh.values())) {
		const result = await createWidget(widget, databaseConfigId);
		if (result.err) {
			for (const w of created) await deleteWidget(w, databaseConfigId);
			failed("widget create", result.err);
		}
		created.push(widget.id);
	}
	const lg = doc.layouts.lg.flatMap((item) => {
		const widget = fresh.get(item.i);
		return widget ? [{ ...item, i: widget.id }] : [];
	});
	const widgets = Object.fromEntries(Array.from(fresh.values()).map((w) => [w.id, w]));
	const layout = await updateBoardLayout(id, { layouts: { lg }, widgets }, databaseConfigId);
	if (layout.err) failed("layout", layout.err);

	const { err } = await dataCollector(
		{
			query: `ALTER TABLE ${SHIELD360_BOARD_TABLE_NAME} UPDATE title = {title:String}, description = {description:String}, is_pinned = {pinned:Bool}, tags = {tags:String}, variables = {variables:String}, updated_at = now() WHERE id = {id:UUID}`,
			query_params: {
				id,
				title: doc.title,
				description: doc.description,
				pinned: doc.isPinned,
				tags: JSON.stringify(doc.tags),
				variables: JSON.stringify(doc.variables),
			},
			clickhouse_settings: SYNC,
		},
		"exec",
		databaseConfigId
	);
	if (err) failed("update", err);

	await removeUnusedWidgets(previous, databaseConfigId);
	return readDashboardDefinition(id, databaseConfigId);
}

/** Removes a dashboard and the widgets only it showed. */
export async function deleteDashboardDefinition(rawId: unknown, databaseConfigId: string): Promise<{ id: string }> {
	const id = requireBoardId(rawId);
	if (!(await boardRow(id, databaseConfigId))) throw new AlertError(getMessage().DASHBOARD_DEFINITION_NOT_FOUND, 404);
	const previous = await widgetIdsOf(id, databaseConfigId);
	const result = await deleteBoard(id, databaseConfigId);
	if (result.err) failed("delete", result.err);
	await removeUnusedWidgets(previous, databaseConfigId);
	return { id };
}
