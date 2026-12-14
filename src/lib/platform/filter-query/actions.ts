// SHIELD: shared filter bar — the extension point for actions built on the
// current query or an opened record: "Create alert rule from query" and "Add
// to dashboard" register here when they are built. Nothing is registered by
// default, so the bar and the detail panel show no extra actions.

import { useSyncExternalStore } from "react";
import type { SharedQuery } from "./state";

export type QueryActionPlacement = "filter-bar" | "detail-panel";

export type QueryActionContext = {
	query: SharedQuery;
	/** The record the detail panel shows, when the action is offered there. */
	record?: Record<string, unknown>;
};

export type QueryAction = {
	id: string;
	/** Already-translated text (from a messages file). */
	label: string;
	placements: readonly QueryActionPlacement[];
	isAvailable?: (context: QueryActionContext) => boolean;
	/** SHIELD: query actions — shown but not usable, with this reason (already translated), when it returns one. */
	disabledReason?: (context: QueryActionContext) => string | null;
	run: (context: QueryActionContext) => void;
};

const registry = new Map<string, QueryAction>();
// SHIELD: query actions — the bar and the panel render again when an action is added or removed.
const listeners = new Set<() => void>();
let version = 0;
const changed = () => {
	version += 1;
	listeners.forEach((listener) => listener());
};

/** Add an action; returns a function that removes it again. */
export function registerQueryAction(action: QueryAction): () => void {
	registry.set(action.id, action);
	changed();
	return () => {
		if (registry.get(action.id) === action) {
			registry.delete(action.id);
			changed();
		}
	};
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** The registry's version, which changes whenever an action is added or removed. */
export function useQueryActionsVersion(): number {
	return useSyncExternalStore(subscribe, () => version, () => 0);
}

/** The actions offered at a placement for this context, in the order they were registered. */
export function getQueryActions(placement: QueryActionPlacement, context: QueryActionContext): QueryAction[] {
	return Array.from(registry.values()).filter((a) => a.placements.includes(placement) && (a.isAvailable ? a.isAvailable(context) : true));
}
