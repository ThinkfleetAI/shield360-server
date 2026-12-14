// SHIELD: query actions — "Add to dashboard" on the server: the board (an
// existing one of the current project's database, or a new one), the panel's
// widget built from the checked clauses (./dashboard-panel.ts), and the
// widget's place on the board, below what is there. Reads and writes go to
// the caller's current database config, as every dashboard route's do.

import { randomUUID } from "crypto";
import getMessage from "@/constants/messages";
import { dataCollector } from "@/lib/platform/common";
import { createBoard, getBoardLayout } from "@/lib/platform/manage-dashboard/board";
import { createWidget } from "@/lib/platform/manage-dashboard/widget";
import { SHIELD360_BOARD_WIDGET_TABLE_NAME } from "@/lib/platform/manage-dashboard/table-details";
import { parseRuleFilterClauses } from "@/lib/alerts/rules/filter-clauses";
import type { Board, Widget } from "@/types/manage-dashboard";
import { buildQueryPanelWidget, nextPanelPosition, type PanelRequest } from "./dashboard-panel";

export type PanelOutcome = { status: number; err?: string; data?: { boardId: string; boardTitle: string; widgetId: string } };

export async function addQueryPanel(request: PanelRequest, description: string): Promise<PanelOutcome> {
	const m = getMessage();
	// What a saved query may keep: the same rules as a rule made from a query.
	const [clauseErr, clauses] = parseRuleFilterClauses(request.clauses, request.signal);
	if (clauseErr || !clauses) return { status: 400, err: clauseErr || m.QUERY_ACTION_PANEL_INVALID };

	let boardId: string;
	let boardTitle: string;
	let positions: { y?: unknown; h?: unknown }[] = [];
	if (request.board.kind === "existing") {
		const layout = await getBoardLayout(request.board.id);
		if (layout.err || !layout.data) return { status: 404, err: m.QUERY_ACTION_PANEL_BOARD_MISSING };
		boardId = layout.data.id;
		boardTitle = layout.data.title;
		positions = layout.data.layouts?.lg || [];
	} else {
		const created = await createBoard({
			title: request.board.title,
			description: "",
			parentId: null,
			isMainDashboard: false,
			isPinned: false,
			tags: [] as unknown as string,
		} as Board);
		if (created.err || !created.data) return { status: 500, err: m.QUERY_ACTION_PANEL_FAILED };
		boardId = created.data.id;
		boardTitle = request.board.title;
	}

	const widget = buildQueryPanelWidget(randomUUID(), request.signal, clauses, request.title, description);
	const saved = await createWidget(widget as unknown as Widget);
	if (saved.err) return { status: 500, err: m.QUERY_ACTION_PANEL_FAILED };

	const placed = await dataCollector(
		{
			table: SHIELD360_BOARD_WIDGET_TABLE_NAME,
			values: [{ board_id: boardId, widget_id: widget.id, position: JSON.stringify(nextPanelPosition(positions)) }],
		},
		"insert"
	);
	if (placed.err) return { status: 500, err: m.QUERY_ACTION_PANEL_FAILED };
	return { status: 200, data: { boardId, boardTitle, widgetId: widget.id } };
}
