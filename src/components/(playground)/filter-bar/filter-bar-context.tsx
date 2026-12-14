"use client";

// SHIELD: shared filter bar — the clauses in the filter store, for the bar,
// the hover +/- on values, column quick filters and the detail panel. A list
// mounts <FilterBarProvider signal=…>; outside one, values render as plain
// text (no actions), so shared components stay usable anywhere.

import { createContext, useCallback, useContext, useMemo, type ReactNode } from "react";
import { useRootStore } from "@/store";
import { getFilterDetails, getUpdateFilter } from "@/selectors/filter";
import { getCurrentProjectEnvironment } from "@/selectors/project";
import { applyValueFilter, valueFilterState, type FilterClause, type FilterScope, type FilterSignal } from "@/lib/platform/filter-query/model";
import { timeFromStore, type SharedQuery } from "@/lib/platform/filter-query/state";

export type ValueTarget = { scope: FilterScope; key: string; value: string };

export type FilterBarApi = {
	signal: FilterSignal;
	clauses: FilterClause[];
	setClauses: (next: FilterClause[]) => void;
	applyValue: (target: ValueTarget, mode: "include" | "exclude") => void;
	stateOf: (target: ValueTarget) => "include" | "exclude" | null;
	/** The list's request body for counts: range, filters, environment. */
	countBody: () => Record<string, unknown>;
	/** The shared query, for actions built on it. */
	query: SharedQuery;
};

const FilterBarContext = createContext<FilterBarApi | null>(null);

const EMPTY: FilterClause[] = [];

/** Copy clauses on write: the store merges into its old arrays in place. */
const copy = (clauses: FilterClause[]) => clauses.map((c) => ({ scope: c.scope, key: c.key, op: c.op, values: [...c.values] }));

export function useFilterBarState(signal: FilterSignal): FilterBarApi {
	const filter = useRootStore(getFilterDetails);
	const updateFilter = useRootStore(getUpdateFilter);
	const environment = useRootStore(getCurrentProjectEnvironment) || undefined;
	const clauses = (filter.selectedConfig?.filterClauses as FilterClause[] | undefined) || EMPTY;

	const setClauses = useCallback((next: FilterClause[]) => updateFilter("selectedConfig", { filterClauses: copy(next) }), [updateFilter]);
	const applyValue = useCallback(
		(target: ValueTarget, mode: "include" | "exclude") => setClauses(applyValueFilter(clauses, target, mode)),
		[clauses, setClauses]
	);
	const stateOf = useCallback((target: ValueTarget) => valueFilterState(clauses, target), [clauses]);
	const countBody = useCallback(() => {
		return {
			timeLimit: filter.timeLimit,
			selectedConfig: filter.selectedConfig,
			...(environment ? { environment } : {}),
		};
	}, [environment, filter.selectedConfig, filter.timeLimit]);
	const query = useMemo<SharedQuery>(() => ({ signal, clauses, time: timeFromStore(filter.timeLimit) }), [clauses, filter.timeLimit, signal]);
	return useMemo(() => ({ signal, clauses, setClauses, applyValue, stateOf, countBody, query }), [signal, clauses, setClauses, applyValue, stateOf, countBody, query]);
}

export function FilterBarProvider({ signal, children }: { signal: FilterSignal; children: ReactNode }) {
	const api = useFilterBarState(signal);
	return <FilterBarContext.Provider value={api}>{children}</FilterBarContext.Provider>;
}

/** The bar's state, or null outside a list that has one. */
export function useFilterBar(): FilterBarApi | null {
	return useContext(FilterBarContext);
}
