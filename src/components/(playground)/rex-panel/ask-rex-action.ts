"use client";

// SHIELD: Rex panel — "Ask Rex about this" in the detail side panel's action
// slot, through the shared query-action registry. Kept in its own file: other
// actions (alert rules, dashboards) register beside it from theirs. It hands
// the panel the record's ids only (itemFromRecord), never its body.

import getMessage from "@/constants/messages";
import { itemFromRecord } from "@/lib/platform/chat/rex-context";
import { registerQueryAction } from "@/lib/platform/filter-query/actions";
import { openRexPanel } from "./rex-panel-store";

export const ASK_REX_ACTION_ID = "rex.ask-about-this";

/** Register the action; returns the function that removes it. */
export function registerAskRexAction(open: typeof openRexPanel = openRexPanel): () => void {
	return registerQueryAction({
		id: ASK_REX_ACTION_ID,
		label: getMessage().REX_PANEL_ASK_ABOUT_THIS,
		placements: ["detail-panel"],
		isAvailable: ({ query, record }) => !!itemFromRecord(query.signal, record),
		run: ({ query, record }) => open({ item: itemFromRecord(query.signal, record), query }),
	});
}
