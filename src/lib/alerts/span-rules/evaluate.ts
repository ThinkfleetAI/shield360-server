import { consoleLog } from "@/utils/log";
import type { SpanCondition } from "./fields";
import { groupOf, numberField, signalFromTraceRow, signalMatches, type SpanSignal } from "./match";
import { recordSpanMatches, spanRulesFor, type CollectorSpanRule, type SpanMatch } from "./record";

// SHIELD: span rules, checked by the platform on the telemetry it writes
// (every tenant but the bundled collector's; lib/platform/otlp/write.ts).
// The collector's processor does the same for the bundled database in Go
// (alerts.go), with the same caps.
//
// Bounded work: at most MAX_SPANS_PER_BATCH spans of a batch are checked
// against at most 50 rules, and at most MAX_GROUPS_PER_RULE groups of one
// rule are reported per batch. Fails open: anything that goes wrong here is
// logged and the telemetry is written regardless.

export const MAX_SPANS_PER_BATCH = 5_000;
export const MAX_GROUPS_PER_RULE = 100;
/** How long a config's rules are reused before they are read again. */
export const RULE_CACHE_MS = 10_000;

const cache = new Map<string, { at: number; rules: CollectorSpanRule[] }>();

/** For tests. */
export function resetSpanRuleCache() {
	cache.clear();
}

async function rulesOf(databaseConfigId: string, now: number): Promise<CollectorSpanRule[]> {
	const hit = cache.get(databaseConfigId);
	if (hit && now - hit.at < RULE_CACHE_MS) return hit.rules;
	const rules = await spanRulesFor([databaseConfigId]);
	if (cache.size > 5_000) cache.clear();
	cache.set(databaseConfigId, { at: now, rules });
	return rules;
}

/** The value a match reports: the first numeric condition's field on the span, when there is one. */
function valueOf(signal: SpanSignal, conditions: SpanCondition[]): number | null {
	const numeric = conditions.find((c) => c.op === "gt" || c.op === "gte" || c.op === "lt" || c.op === "lte");
	if (!numeric) return null;
	return numberField(signal, numeric.field) ?? null;
}

/** The matches in these spans, aggregated per rule and group. Pure. */
export function matchSpans(databaseConfigId: string, signals: SpanSignal[], rules: CollectorSpanRule[]): SpanMatch[] {
	const byKey = new Map<string, SpanMatch>();
	const groupsPerRule = new Map<string, number>();
	for (const signal of signals.slice(0, MAX_SPANS_PER_BATCH)) {
		for (const rule of rules) {
			if (!signalMatches(signal, rule.conditions)) continue;
			const group = groupOf(signal, rule.groupBy);
			const key = `${rule.id}\u0000${JSON.stringify(group)}`;
			const value = valueOf(signal, rule.conditions);
			const existing = byKey.get(key);
			if (existing) {
				existing.count += 1;
				if (value !== null && (existing.value === null || value > existing.value)) existing.value = value;
				continue;
			}
			const groups = groupsPerRule.get(rule.id) || 0;
			if (groups >= MAX_GROUPS_PER_RULE) continue;
			groupsPerRule.set(rule.id, groups + 1);
			byKey.set(key, { ruleId: rule.id, databaseConfigId, group, count: 1, value, traceId: signal.traceId || undefined, spanId: signal.spanId || undefined });
		}
	}
	return Array.from(byKey.values());
}

/**
 * Checks trace rows just written to `databaseConfigId` against its span rules
 * and raises what matched. Never throws.
 */
export async function evaluateSpanRulesForRows(databaseConfigId: string, rows: Record<string, unknown>[], now = Date.now()): Promise<void> {
	try {
		if (!rows.length) return;
		const rules = await rulesOf(databaseConfigId, now);
		if (!rules.length) return;
		const signals = rows.slice(0, MAX_SPANS_PER_BATCH).map(signalFromTraceRow);
		const matches = matchSpans(databaseConfigId, signals, rules);
		for (let i = 0; i < matches.length; i += 100) {
			await recordSpanMatches(matches.slice(i, i + 100), { databaseConfigId });
		}
	} catch (err) {
		consoleLog(`Span rules were not checked for a batch: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
	}
}
