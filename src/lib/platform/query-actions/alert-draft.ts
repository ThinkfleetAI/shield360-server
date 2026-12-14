// SHIELD: query actions — "Create alert rule" from the current query. The
// filter bar opens Alerts → Rules with the shared query state in the link
// (the same `fq`/`tr` encoding the lists use, plus `from=query` and the
// signal); the rules page turns it into a new rule's form here, so the link
// carries only clauses and a range, never rule parameters. Nothing is saved
// until the person saves the form, and the server checks the rule again.
//
// The rule is the windowed count over the query's clauses: a log count rule
// (log_health, log_count) for logs, a span count rule (span_health,
// request_count) for spans. The window is the query's range when it is a
// custom one of an hour or less, otherwise the longest window a rule may use.

import { partitionClauses, type FilterClause } from "@/lib/platform/filter-query/model";
import { decodeQueryState, hrefWithQueryState, type QueryState, type QueryTime } from "@/lib/platform/filter-query/state";
import { SPAN_RULE_LIMITS } from "@/lib/alerts/span-rules/fields";

export const ALERT_PREFILL_PATH = "/alerts/rules";
export const ALERT_PREFILL_FROM = "query";
export const QUERY_ACTION_SIGNALS = ["logs", "traces"] as const;
export type QueryActionSignal = (typeof QUERY_ACTION_SIGNALS)[number];
export const isQueryActionSignal = (v: unknown): v is QueryActionSignal => typeof v === "string" && (QUERY_ACTION_SIGNALS as readonly string[]).includes(v);

export type QueryRuleDraft = {
	name: string;
	type: "log_health" | "span_health";
	severity: "warning";
	cooldownMinutes: number;
	params: Record<string, unknown>;
};

/** The rule's window (seconds) for the query's range. */
export function ruleWindowSeconds(time: QueryTime | null): number {
	const max = SPAN_RULE_LIMITS.maxWindowSec;
	if (!time || time.type !== "CUSTOM" || !time.start || !time.end) return max;
	const seconds = Math.round((new Date(time.end).getTime() - new Date(time.start).getTime()) / 1000);
	if (!Number.isFinite(seconds)) return max;
	return Math.min(max, Math.max(SPAN_RULE_LIMITS.minWindowSec, seconds));
}

/** A new rule's form values from a query. Clauses the signal does not have are left out. */
export function ruleDraftFromQuery(signal: QueryActionSignal, state: QueryState, name: string): QueryRuleDraft {
	const clauses: FilterClause[] = partitionClauses(state.clauses, signal).active;
	const windowSec = ruleWindowSeconds(state.time);
	const common = { operator: "gt", threshold: 0, windowSec, groupBy: [], conditions: [], minSamples: 0, clauses };
	return {
		name,
		type: signal === "logs" ? "log_health" : "span_health",
		severity: "warning",
		cooldownMinutes: 15,
		params: { ...common, metric: signal === "logs" ? "log_count" : "request_count" },
	};
}

/** The rules page link that opens the form prefilled from this query. */
export function alertPrefillHref(signal: QueryActionSignal, state: QueryState): string {
	return hrefWithQueryState(`${ALERT_PREFILL_PATH}?from=${ALERT_PREFILL_FROM}&signal=${signal}`, state);
}

/** The query a rules-page link carries, or null when it carries none (checked as strictly as a list link). */
export function queryFromPrefillParams(params: URLSearchParams): { signal: QueryActionSignal; state: QueryState } | null {
	if (params.get("from") !== ALERT_PREFILL_FROM) return null;
	const signal = params.get("signal");
	if (!isQueryActionSignal(signal)) return null;
	return { signal, state: decodeQueryState(params) };
}
