// SHIELD: faceted lists — counts per facet value over a list already loaded
// (one read, no query per facet), for the facet sidebar of long security
// lists (components/common/facet-sidebar.tsx). Pure.
//
// Each facet's counts apply every other facet's selection but not its own, so
// a count says how many rows choosing that value would show. One value per
// facet is selected at a time; an item may carry several values for a facet
// (a CVE affects several apps) or none (counted in no value).

export type FacetDef<T> = {
	key: string;
	/** The facet's values for one item ([] when it has none). */
	valuesOf: (item: T) => readonly string[];
	/** Values in this order first (severity, status); the rest by count, then name. */
	order?: readonly string[];
	/** Show values with no rows from `order` too (count 0). */
	keepEmpty?: boolean;
};

export type FacetSelection = Readonly<Record<string, string | undefined>>;
export type FacetValueCount = { value: string; count: number };
export type FacetCounts = Record<string, { total: number; values: FacetValueCount[] }>;

/** Whether an item matches every facet's selection, except `skip`'s. */
export function matchesFacets<T>(item: T, defs: readonly FacetDef<T>[], selection: FacetSelection, skip?: string): boolean {
	for (const def of defs) {
		if (def.key === skip) continue;
		const want = selection[def.key];
		if (want !== undefined && !def.valuesOf(item).includes(want)) return false;
	}
	return true;
}

/** The items that match every selection. */
export function filterByFacets<T>(items: readonly T[], defs: readonly FacetDef<T>[], selection: FacetSelection): T[] {
	return items.filter((item) => matchesFacets(item, defs, selection));
}

/** Counts for each facet; `total` is the items that match the other facets' selections. */
export function facetCounts<T>(items: readonly T[], defs: readonly FacetDef<T>[], selection: FacetSelection): FacetCounts {
	const out: FacetCounts = {};
	for (const def of defs) {
		const counts = new Map<string, number>();
		let total = 0;
		for (const item of items) {
			if (!matchesFacets(item, defs, selection, def.key)) continue;
			total += 1;
			for (const v of Array.from(new Set(def.valuesOf(item)))) counts.set(v, (counts.get(v) ?? 0) + 1);
		}
		const order = def.order ?? [];
		if (def.keepEmpty) for (const v of order) if (!counts.has(v)) counts.set(v, 0);
		const selected = selection[def.key];
		if (selected !== undefined && !counts.has(selected)) counts.set(selected, 0);
		const rank = (v: string) => {
			const i = order.indexOf(v);
			return i < 0 ? order.length : i;
		};
		const values = Array.from(counts.entries())
			.map(([value, count]) => ({ value, count }))
			.sort((a, b) => rank(a.value) - rank(b.value) || b.count - a.count || a.value.localeCompare(b.value));
		out[def.key] = { total, values };
	}
	return out;
}

/** The selection with one facet's value toggled: choosing the selected value clears it. */
export function toggleFacet(selection: FacetSelection, key: string, value: string): Record<string, string | undefined> {
	const next: Record<string, string | undefined> = { ...selection };
	if (next[key] === value) delete next[key];
	else next[key] = value;
	return next;
}

export const RECENT_WINDOW_MS = 24 * 60 * 60 * 1000;
/** The value of the time facet for an item seen in the last 24 hours. */
export const RECENT_VALUE = "24h";

/** A time facet: "24h" for an item whose time is within the last 24 hours of `now`; none otherwise or when the time does not parse. */
export function recentValues(at: string | null | undefined, now: Date): readonly string[] {
	if (!at) return [];
	const t = Date.parse(at.includes("T") || at.endsWith("Z") ? at : `${at.replace(" ", "T")}Z`);
	if (!Number.isFinite(t)) return [];
	const age = now.getTime() - t;
	return age >= 0 && age <= RECENT_WINDOW_MS ? [RECENT_VALUE] : [];
}
