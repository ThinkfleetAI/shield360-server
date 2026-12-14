import { isApmRange, RANGE_MS } from "@/lib/apm/shared";
import { costIdsOf, type EntityCostKind } from "./entity-cost-shared";

// SHIELD: cost behind everything — what an entity cost request may ask for:
// a kind its workspace serves, ids of that kind (one list page at most), and
// a window: the page's range, an explicit from/to (one trace's panel), or a
// number of days (the AI inventory). Anything else is a 400.

/** The longest from/to window a request may name. */
export const MAX_COST_WINDOW_MS = 7 * 86_400_000;
export const COST_DAYS = [1, 7, 30] as const;
const CLOCK_SKEW_MS = 5 * 60_000;

export type CostWindowInput = { start: Date; end: Date; range: string | null };

/** The window from `range=`, `from=`/`to=` or `days=`; null when none is valid. Without any, `fallback` (a range). */
export function costWindowOf(params: URLSearchParams, now: Date, fallback = "1h"): CostWindowInput | null {
	const range = params.get("range");
	const from = params.get("from");
	const to = params.get("to");
	const days = params.get("days");
	const given = [range !== null, from !== null || to !== null, days !== null].filter(Boolean).length;
	if (given > 1) return null;
	if (from !== null || to !== null) {
		const start = new Date(from ?? "");
		const end = new Date(to ?? "");
		if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start >= end) return null;
		if (end.getTime() - start.getTime() > MAX_COST_WINDOW_MS || end.getTime() > now.getTime() + CLOCK_SKEW_MS) return null;
		return { start, end, range: null };
	}
	if (days !== null) {
		const n = Number(days);
		if (!(COST_DAYS as readonly number[]).includes(n)) return null;
		return { start: new Date(now.getTime() - n * 86_400_000), end: now, range: `${n}d` };
	}
	const r = range ?? fallback;
	if (!isApmRange(r)) return null;
	return { start: new Date(now.getTime() - RANGE_MS[r]), end: now, range: r };
}

export type ParsedCostRequest<K extends EntityCostKind> = { kind: K; ids: string[]; window: CostWindowInput; service: string | null };

/** A request's kind (one of `kinds`), ids and window; null when anything is wrong. */
export function parseCostRequest<K extends EntityCostKind>(url: string, kinds: readonly K[], now = new Date(), fallback?: string): ParsedCostRequest<K> | null {
	const params = new URL(url).searchParams;
	const kind = params.get("kind");
	if (!kind || !(kinds as readonly string[]).includes(kind)) return null;
	const ids = costIdsOf(kind as K, params.getAll("id"));
	if (!ids) return null;
	const window = costWindowOf(params, now, fallback);
	if (!window) return null;
	const service = params.get("service");
	// eslint-disable-next-line no-control-regex
	if (service !== null && (!service || service.length > 256 || /[\u0000-\u001f\u007f]/.test(service))) return null;
	return { kind: kind as K, ids, window, service };
}
