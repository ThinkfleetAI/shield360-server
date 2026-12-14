import type { SpamFilterCondition, SpamFilterRule, SpamFilterSeverity, SpamFilterSignal } from "@/lib/platform/spam-filters/model";
import { SEVERITY_RANGES } from "@/lib/platform/spam-filters/model";

// SHIELD: spam filters — the collector's side, as an extension point.
//
// Rules are enforced by the platform at ingest, which every SDK export and
// every enrolled machine's export passes through, and so does whatever is
// forwarded to the bundled collector. They are not yet pushed to collectors,
// so telemetry a customer's collector sends straight to a collector's OTLP
// port is not filtered there. Three reasons, all to be settled before this is
// wired into lib/platform/ingest/sync.ts:
//
// 1. The pushed OpAMP configuration is deliberately only the shield360enrich
//    processor's section (collector-config.ts): it never touches
//    service.pipelines. A filter processor is only run once a pipeline lists
//    it, so pushing one means either shipping collector images whose
//    pipelines already name `filter/shield360_spam` (an empty filter is a
//    no-op), or widening what the push may change.
// 2. The image has filterprocessor but not probabilistic_sampler, so only
//    enforcing "drop" rules translate; "sample" and monitor-mode rules stay
//    platform-only, as does the guard that keeps records with shield360.*
//    security attributes.
// 3. Counters (matched, dropped) come from the platform; a collector that
//    drops first would need its own counts reported back over OpAMP.
//
// What this renders is the filterprocessor section for the enforcing drop
// rules, in OTTL, every value a quoted string literal (validated values only:
// model.ts refuses control characters), so it is ready when the push is.

const SECTION = "filter/shield360_spam";

/** An OTTL string literal; JSON string syntax is a subset of it. */
const lit = (v: string) => JSON.stringify(v);
/** A YAML single-quoted scalar. */
const yamlQuote = (v: string) => `'${v.replace(/'/g, "''")}'`;
/** A regular expression matching `v` literally (RE2 syntax). */
const literalRegex = (v: string) => v.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

function path(c: SpamFilterCondition, signal: SpamFilterSignal): string {
	switch (c.field) {
		case "service.name":
			return `resource.attributes["service.name"]`;
		case "resource_attribute":
			return `resource.attributes[${lit(c.key || "")}]`;
		case "span.name":
		case "metric.name":
			return "name";
		case "http.route":
			return `attributes["http.route"]`;
		case "url.path":
			return `attributes["url.path"]`;
		case "span_attribute":
		case "log_attribute":
			return `attributes[${lit(c.key || "")}]`;
		case "body":
			return signal === "logs" ? "body" : "nil";
		default:
			return "nil";
	}
}

export function ottlCondition(c: SpamFilterCondition, signal: SpamFilterSignal): string {
	if (c.field === "severity") {
		const [first, last] = SEVERITY_RANGES[c.value as SpamFilterSeverity];
		return c.op === "at_most" ? `(severity_number > 0 and severity_number <= ${last})` : `(severity_number >= ${first} and severity_number <= ${last})`;
	}
	const x = path(c, signal);
	const v = c.value ?? "";
	switch (c.op) {
		case "exists":
			return `(${x} != nil and ${x} != "")`;
		case "equals":
			return `${x} == ${lit(v)}`;
		case "not_equals":
			return `${x} != ${lit(v)}`;
		case "contains":
			return `IsMatch(${x}, ${lit(literalRegex(v))})`;
		case "starts_with":
			return `IsMatch(${x}, ${lit(`^${literalRegex(v)}`)})`;
		case "ends_with":
			return `IsMatch(${x}, ${lit(`${literalRegex(v)}$`)})`;
		case "in":
			return `(${(c.values ?? []).map((value) => `${x} == ${lit(value)}`).join(" or ")})`;
	}
	return "false";
}

export function ottlRule(rule: SpamFilterRule): string {
	const parts = rule.conditions.map((c) => ottlCondition(c, rule.signal));
	if (rule.keepErrors && rule.signal === "spans") parts.push("status.code != STATUS_CODE_ERROR");
	if (rule.keepErrors && rule.signal === "logs") parts.push(`severity_number < ${SEVERITY_RANGES.ERROR[0]}`);
	return parts.join(" and ");
}

/** The rules a collector can enforce today: enabled, enforcing, drop. */
export function collectorRules(rules: SpamFilterRule[]): SpamFilterRule[] {
	return rules.filter((r) => r.enabled && r.mode === "enforce" && r.action === "drop");
}

/** The filterprocessor section, or "" when no rule translates. */
export function renderSpamFilterProcessor(rules: SpamFilterRule[]): string {
	const usable = collectorRules(rules);
	if (!usable.length) return "";
	const block = (key: string, context: string, signal: SpamFilterSignal) => {
		const own = usable.filter((r) => r.signal === signal);
		return own.length ? [`    ${key}:`, `      ${context}:`, ...own.map((r) => `        - ${yamlQuote(ottlRule(r))}`)] : [];
	};
	return [
		`  ${SECTION}:`,
		"    error_mode: ignore",
		...block("traces", "span", "spans"),
		...block("logs", "log_record", "logs"),
		...block("metrics", "metric", "metrics"),
		"",
	].join("\n");
}
