import getMessage from "@/constants/messages";
import { clauseApplies, MAX_FILTER_CLAUSES, parseFilterClauses, type FilterClause } from "@/lib/platform/filter-query/model";
import { allowedPersonalAttributes, isPersonalAttributeKey, isWellFormedAttributeKey } from "@/lib/alerts/span-rules/attributes";

// SHIELD: query actions — "Create alert rule" from the filter bar. A windowed
// log or span rule (log_health, span_health) may carry the bar's own clauses
// (`params.clauses`) beside its conditions, so the rule counts exactly what
// the list showed. They are checked here as strictly as a list route checks
// them (lib/platform/filter-query/model.ts), and then for what a rule may
// keep: every clause must apply to the rule's signal; attribute and resource
// keys must be well formed and not sensitive (no prompt, token or secret
// keys), and keys that identify people only where SHIELD360_SIGNAL_ATTRIBUTES
// lists them, as for a condition; message text is searched for (contains),
// never stored whole. At reading time the clauses are compiled by the same
// compiler the lists use (lib/platform/filter-query/sql.ts), every key and
// value a bound parameter.

type Result<T> = [string | null, T | null];

export type RuleClauseSignal = "logs" | "traces";

export function parseRuleFilterClauses(raw: unknown, signal: RuleClauseSignal, env: Record<string, string | undefined> = process.env): Result<FilterClause[]> {
	const m = getMessage();
	if (raw === undefined || raw === null) return [null, []];
	const parsed = parseFilterClauses(raw);
	if (!parsed.ok || parsed.clauses.length > MAX_FILTER_CLAUSES) return [m.ALERT_RULE_INVALID_FILTER_CLAUSES, null];
	const personal = allowedPersonalAttributes(env);
	for (const clause of parsed.clauses) {
		if (!clauseApplies(clause, signal)) return [m.ALERT_RULE_INVALID_FILTER_CLAUSES, null];
		if (clause.scope !== "field") {
			if (!isWellFormedAttributeKey(clause.key)) return [m.ALERT_RULE_INVALID_FILTER_CLAUSE_KEY(clause.key), null];
			if (isPersonalAttributeKey(clause.key) && !personal.has(clause.key)) return [m.ALERT_RULE_INVALID_FILTER_CLAUSE_KEY(clause.key), null];
		}
		if (clause.scope === "field" && clause.key === "body" && clause.op !== "contains" && clause.op !== "not_contains") {
			return [m.ALERT_RULE_INVALID_FILTER_CLAUSES, null];
		}
	}
	return [null, parsed.clauses];
}
