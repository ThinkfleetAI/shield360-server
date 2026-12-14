// SHIELD: query actions — the rules page's side of "Create alert rule": the
// query the link carries (lib/platform/query-actions/alert-draft.ts) as a new
// rule's form values. The link's parameters are then taken off the address,
// so going back or reloading does not open the form again.

import getMessage from "@/constants/messages";
import { partitionClauses } from "@/lib/platform/filter-query/model";
import { queryFromPrefillParams, ruleDraftFromQuery, type QueryRuleDraft } from "@/lib/platform/query-actions/alert-draft";
import { clauseLabel } from "@/components/(playground)/filter-bar/labels";

const MAX_NAME = 120;

export function queryRuleName(signal: "logs" | "traces", labels: string[]): string {
	const m = getMessage();
	const name = m.QUERY_ACTION_ALERT_NAME(signal, labels.join("; "));
	return name.length > MAX_NAME ? `${name.slice(0, MAX_NAME - 1)}…` : name;
}

/** The draft from these parameters, or null when they carry no query. */
export function queryRuleDraftFromParams(params: URLSearchParams): QueryRuleDraft | null {
	const query = queryFromPrefillParams(params);
	if (!query) return null;
	const labels = partitionClauses(query.state.clauses, query.signal).active.map(clauseLabel);
	return ruleDraftFromQuery(query.signal, query.state, queryRuleName(query.signal, labels));
}

export function queryRuleDraftFromLocation(): QueryRuleDraft | null {
	if (typeof window === "undefined") return null;
	const draft = queryRuleDraftFromParams(new URLSearchParams(window.location.search));
	if (draft) {
		try {
			window.history.replaceState(window.history.state, "", window.location.pathname);
		} catch {
			// The form is open either way.
		}
	}
	return draft;
}
