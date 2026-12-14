// SHIELD: shared filter bar — how a field and a clause read in the UI.

import getMessage from "@/constants/messages";
import type { FilterClause, FilterScope } from "@/lib/platform/filter-query/model";

export function fieldLabel(scope: FilterScope, key: string): string {
	if (scope === "field") return getMessage().FILTER_BAR_FIELD_LABELS[key] || key;
	return key;
}

export function opLabel(op: string): string {
	return getMessage().FILTER_BAR_OP_LABELS[op] || op;
}

/** "Service is checkout, cart"; values are shortened past a few. */
export function clauseLabel(clause: FilterClause): string {
	const head = `${fieldLabel(clause.scope, clause.key)} ${opLabel(clause.op)}`;
	if (!clause.values.length) return head;
	const shown = clause.values.slice(0, 3).join(", ");
	return clause.values.length > 3 ? `${head} ${shown} +${clause.values.length - 3}` : `${head} ${shown}`;
}
