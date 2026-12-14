import { isOperatorFor, parseBetween } from "@/lib/platform/rule-engine/operators";
import { RISK_CATEGORIES } from "@/lib/platform/governance/risk/types";
import { AGENT_IDENTITY_SIGNALS, signalByKey, type SignalDefinition } from "./signals";
import {
	AGGREGATES,
	isMeasured,
	BASELINE_METHODS,
	COMPARATORS,
	LIMITS,
	SEASONALITIES,
	isContainable,
	isDimension,
	isKind,
	isSeverity,
	type Aggregation,
	type DetectionActions,
	type DetectionDefinition,
	type DetectionSeverity,
	type Dimension,
	type Filter,
	type SequenceStep,
} from "./types";

// SHIELD: detection rules from a request, or the reason they are not usable.
//
// Hand-written like the enforcement-settings and inventory parsers: nothing
// unknown is accepted, every number is bounded, every field and dimension is
// one the signal declares, and every operator is one its field's type has.
// The error is a code (the screen words it from messages) and, where it helps,
// the path of what was wrong.

export type ParseError = { code: DetectionErrorCode; path?: string };
export type Parsed<T> = [ParseError | null, T | null];

export type DetectionErrorCode =
	| "not_object"
	| "unknown_kind"
	| "unknown_signal"
	| "unknown_field"
	| "bad_operator"
	| "bad_value"
	| "too_many_filters"
	| "bad_aggregate"
	| "bad_dimension"
	| "bad_number"
	| "too_much_history"
	| "bad_name"
	| "bad_severity"
	| "bad_actions"
	| "contain_unsupported";

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const fail = <T>(code: DetectionErrorCode, path?: string): Parsed<T> => [{ code, ...(path ? { path } : {}) }, null];

/** A whole number within [min, max], or null. */
function int(value: unknown, min: number, max: number): number | null {
	return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : null;
}

/** A finite number within [min, max], or null. */
function real(value: unknown, min: number, max: number): number | null {
	return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : null;
}

export function parseFilters(input: unknown, signal: SignalDefinition, path: string): Parsed<Filter[]> {
	if (input === undefined || input === null) return [null, []];
	if (!Array.isArray(input)) return fail("bad_value", path);
	if (input.length > LIMITS.maxFilters) return fail("too_many_filters", path);
	const out: Filter[] = [];
	for (let i = 0; i < input.length; i++) {
		const raw = input[i];
		const at = `${path}[${i}]`;
		if (!isRecord(raw)) return fail("bad_value", at);
		const field = typeof raw.field === "string" ? signal.fields[raw.field] : undefined;
		if (!field || typeof raw.field !== "string" || !Object.prototype.hasOwnProperty.call(signal.fields, raw.field)) return fail("unknown_field", at);
		if (!isOperatorFor(field.type, raw.operator)) return fail("bad_operator", at);
		const value = typeof raw.value === "number" || typeof raw.value === "boolean" ? String(raw.value) : raw.value;
		if (typeof value !== "string" || !value.trim() || value.length > LIMITS.maxValueLength) return fail("bad_value", at);
		if (field.type === "number") {
			if (raw.operator === "between" ? !parseBetween(value) : !Number.isFinite(Number(value))) return fail("bad_value", at);
		}
		if (field.type === "boolean" && !["true", "false", "1", "0"].includes(value)) return fail("bad_value", at);
		if (raw.operator === "regex") {
			if (value.length > LIMITS.maxRegexLength) return fail("bad_value", at);
			try {
				new RegExp(value);
			} catch {
				return fail("bad_value", at);
			}
		}
		out.push({ field: raw.field, operator: raw.operator, value: value.trim() });
	}
	return [null, out];
}

function parseSignal(input: unknown, path: string): Parsed<SignalDefinition> {
	const signal = typeof input === "string" ? signalByKey(input) : undefined;
	return signal ? [null, signal] : fail("unknown_signal", path);
}

function parseGroup(input: unknown, signal: SignalDefinition, path: string, required = false): Parsed<Dimension | null> {
	if ((input === undefined || input === null || input === "") && !required) return [null, null];
	if (!isDimension(input) || !signal.dimensions[input]) return fail("bad_dimension", path);
	return [null, input];
}

function parseAggregate(input: unknown, signal: SignalDefinition): Parsed<Aggregation> {
	if (!isRecord(input) || !(AGGREGATES as readonly string[]).includes(input.fn as string)) return fail("bad_aggregate", "aggregate");
	const fn = input.fn as Aggregation["fn"];
	if (isMeasured(fn)) {
		const measure = input.measure;
		if (typeof measure !== "string" || !Object.prototype.hasOwnProperty.call(signal.measures, measure)) return fail("bad_aggregate", "aggregate.measure");
		return [null, { fn, measure }];
	}
	if (fn === "distinct") {
		if (!isDimension(input.dimension) || !signal.dimensions[input.dimension]) return fail("bad_aggregate", "aggregate.dimension");
		return [null, { fn, dimension: input.dimension }];
	}
	return [null, { fn }];
}

const windowMinutes = (v: unknown) => int(v, LIMITS.minWindowMinutes, LIMITS.maxWindowMinutes);

function parseStep(input: unknown, path: string): Parsed<SequenceStep> {
	if (!isRecord(input)) return fail("bad_value", path);
	const [se, signal] = parseSignal(input.signal, `${path}.signal`);
	if (se || !signal) return [se, null];
	const [fe, filters] = parseFilters(input.filters, signal, `${path}.filters`);
	if (fe || !filters) return [fe, null];
	return [null, { signal: signal.key, filters }];
}

/** A definition of any kind, checked against the catalogue. */
export function parseDefinition(input: unknown): Parsed<DetectionDefinition> {
	if (!isRecord(input)) return fail("not_object");
	if (!isKind(input.kind)) return fail("unknown_kind", "kind");

	if (input.kind === "sequence") {
		const [e1, first] = parseStep(input.first, "first");
		if (e1 || !first) return [e1, null];
		const [e2, then] = parseStep(input.then, "then");
		if (e2 || !then) return [e2, null];
		const subject = input.subject;
		const a = signalByKey(first.signal)!;
		const b = signalByKey(then.signal)!;
		if (!isDimension(subject) || !a.dimensions[subject] || !b.dimensions[subject]) return fail("bad_dimension", "subject");
		const within = int(input.withinMinutes, 1, LIMITS.maxWithinMinutes);
		if (within === null) return fail("bad_number", "withinMinutes");
		const window = windowMinutes(input.windowMinutes);
		if (window === null) return fail("bad_number", "windowMinutes");
		// SHIELD: detections from logs — at least this many B after one A; kept only above one, so older rules read as they did.
		const thenCount = input.thenCount === undefined || input.thenCount === null ? 1 : int(input.thenCount, 1, LIMITS.maxThenCount);
		if (thenCount === null) return fail("bad_number", "thenCount");
		return [null, { kind: "sequence", subject, first, then, withinMinutes: within, windowMinutes: window, ...(thenCount > 1 ? { thenCount } : {}) }];
	}

	const [se, signal] = parseSignal(input.signal, "signal");
	if (se || !signal) return [se, null];
	const [fe, filters] = parseFilters(input.filters, signal, "filters");
	if (fe || !filters) return [fe, null];

	if (input.kind === "absence") {
		const [ge, groupBy] = parseGroup(input.groupBy, signal, "groupBy");
		if (ge) return [ge, null];
		const silent = int(input.silentMinutes, LIMITS.minSilentMinutes, LIMITS.maxSilentMinutes);
		if (silent === null) return fail("bad_number", "silentMinutes");
		const expected = int(input.expectedDays, 1, LIMITS.maxExpectedDays);
		if (expected === null) return fail("bad_number", "expectedDays");
		return [null, { kind: "absence", signal: signal.key, filters, groupBy, silentMinutes: silent, expectedDays: expected }];
	}

	if (input.kind === "first_seen") {
		const [ve, field] = parseGroup(input.field, signal, "field", true);
		if (ve || !field) return [ve, null];
		const [ge, groupBy] = parseGroup(input.groupBy, signal, "groupBy");
		if (ge) return [ge, null];
		if (groupBy === field) return fail("bad_dimension", "groupBy");
		const lookback = int(input.lookbackDays, 1, LIMITS.maxLookbackDays);
		if (lookback === null) return fail("bad_number", "lookbackDays");
		const window = windowMinutes(input.windowMinutes);
		if (window === null) return fail("bad_number", "windowMinutes");
		if (window >= lookback * 1440) return fail("bad_number", "windowMinutes");
		return [null, { kind: "first_seen", signal: signal.key, filters, field, groupBy, lookbackDays: lookback, windowMinutes: window }];
	}

	const [ae, aggregate] = parseAggregate(input.aggregate, signal);
	if (ae || !aggregate) return [ae, null];
	const [ge, groupBy] = parseGroup(input.groupBy, signal, "groupBy");
	if (ge) return [ge, null];
	const window = windowMinutes(input.windowMinutes);
	if (window === null) return fail("bad_number", "windowMinutes");

	if (input.kind === "threshold") {
		if (!(COMPARATORS as readonly string[]).includes(input.comparator as string)) return fail("bad_value", "comparator");
		const value = real(input.value, -1e12, 1e12);
		if (value === null) return fail("bad_number", "value");
		return [null, { kind: "threshold", signal: signal.key, filters, aggregate, groupBy, comparator: input.comparator as never, value, windowMinutes: window }];
	}

	// baseline
	const history = int(input.historyDays, 1, LIMITS.maxHistoryDays);
	if (history === null) return fail("bad_number", "historyDays");
	const seasonality = input.seasonality ?? "none";
	if (!(SEASONALITIES as readonly string[]).includes(seasonality as string)) return fail("bad_value", "seasonality");
	if (seasonality === "hour_of_week") {
		// Same window, earlier weeks: the window must fit a week a whole number of times, and there must be a week of history.
		if ((7 * 1440) % window !== 0 || history < 7) return fail("bad_number", "seasonality");
	} else if ((history * 1440) / window > LIMITS.maxHistoryBuckets) {
		return fail("too_much_history", "historyDays");
	}
	if (history * 1440 <= window) return fail("bad_number", "historyDays");
	if (!(BASELINE_METHODS as readonly string[]).includes(input.method as string)) return fail("bad_value", "method");
	const threshold = real(input.threshold, 0.5, 100);
	if (threshold === null) return fail("bad_number", "threshold");
	const minVolume = real(input.minVolume ?? 0, 0, 1e12);
	if (minVolume === null) return fail("bad_number", "minVolume");
	return [
		null,
		{
			kind: "baseline",
			signal: signal.key,
			filters,
			aggregate,
			groupBy,
			windowMinutes: window,
			historyDays: history,
			seasonality: seasonality as never,
			method: input.method as never,
			threshold,
			minVolume,
		},
	];
}

export const DEFAULT_ACTIONS: DetectionActions = { alert: true, risk: { enabled: false, category: "other" }, investigate: false };

export function parseActions(input: unknown): Parsed<DetectionActions> {
	if (input === undefined || input === null) return [null, DEFAULT_ACTIONS];
	if (!isRecord(input)) return fail("bad_actions", "actions");
	const alert = input.alert === undefined ? true : input.alert;
	const investigate = input.investigate === undefined ? false : input.investigate;
	if (typeof alert !== "boolean" || typeof investigate !== "boolean") return fail("bad_actions", "actions");
	const risk = input.risk === undefined || input.risk === null ? DEFAULT_ACTIONS.risk : input.risk;
	if (!isRecord(risk) || typeof (risk.enabled ?? false) !== "boolean") return fail("bad_actions", "actions.risk");
	const category = (risk.category ?? "other") as string;
	if (!(RISK_CATEGORIES as readonly string[]).includes(category)) return fail("bad_actions", "actions.risk.category");
	// SHIELD: security cases — kept only when on, so rules without it read as they always did.
	const openCase = input.case === undefined ? false : input.case;
	if (typeof openCase !== "boolean") return fail("bad_actions", "actions.case");
	// SHIELD: agent containment — off unless asked for, and kept only when on, like a case.
	const contain = input.contain === undefined ? false : input.contain;
	if (typeof contain !== "boolean") return fail("bad_actions", "actions.contain");
	return [null, { alert, investigate, risk: { enabled: !!risk.enabled, category }, ...(openCase ? { case: true } : {}), ...(contain ? { contain: true } : {}) }];
}

export type DetectionRuleFields = {
	name: string;
	description: string;
	severity: DetectionSeverity;
	enabled: boolean;
	definition: DetectionDefinition;
	actions: DetectionActions;
	scheduleMinutes: number;
	cooldownMinutes: number;
};

const NAME = /^[^\u0000-\u001f\u007f]+$/;

/**
 * A whole rule from a request. With `base` (the stored rule), fields the
 * request leaves out keep their stored value, so a PATCH of `enabled` alone
 * is a whole, valid rule.
 */
export function parseRuleInput(input: unknown, base?: DetectionRuleFields): Parsed<DetectionRuleFields> {
	if (!isRecord(input)) return fail("not_object");
	const allowed = new Set(["name", "description", "severity", "enabled", "definition", "actions", "scheduleMinutes", "cooldownMinutes"]);
	const unknown = Object.keys(input).find((k) => !allowed.has(k));
	if (unknown) return fail("unknown_field", unknown);
	const pick = <K extends keyof DetectionRuleFields>(key: K): unknown => (input[key] === undefined && base ? base[key] : input[key]);

	const name = typeof pick("name") === "string" ? (pick("name") as string).trim() : "";
	if (!name || name.length > LIMITS.maxNameLength || !NAME.test(name)) return fail("bad_name", "name");
	const rawDescription = pick("description") ?? "";
	if (typeof rawDescription !== "string" || rawDescription.length > LIMITS.maxDescriptionLength) return fail("bad_value", "description");
	const severity = pick("severity") ?? "warning";
	if (!isSeverity(severity)) return fail("bad_severity", "severity");
	const enabled = pick("enabled") ?? false;
	if (typeof enabled !== "boolean") return fail("bad_value", "enabled");
	const [de, definition] = input.definition === undefined && base ? [null, base.definition] : parseDefinition(input.definition);
	if (de || !definition) return [de, null];
	const [ae, actions] = input.actions === undefined && base ? [null, base.actions] : parseActions(input.actions);
	if (ae || !actions) return [ae, null];
	// SHIELD: agent containment — only where a match names one gateway agent.
	if (actions.contain && !isContainable(definition, AGENT_IDENTITY_SIGNALS)) return fail("contain_unsupported", "actions.contain");
	const schedule = int(pick("scheduleMinutes") ?? 15, LIMITS.minScheduleMinutes, LIMITS.maxScheduleMinutes);
	if (schedule === null) return fail("bad_number", "scheduleMinutes");
	const cooldown = int(pick("cooldownMinutes") ?? 60, 0, LIMITS.maxCooldownMinutes);
	if (cooldown === null) return fail("bad_number", "cooldownMinutes");
	return [null, { name, description: rawDescription.trim(), severity, enabled, definition, actions, scheduleMinutes: schedule, cooldownMinutes: cooldown }];
}

/** A stored definition, read back. A row that no longer parses is reported, never run. */
export function storedDefinition(raw: unknown): DetectionDefinition | null {
	const [err, definition] = parseDefinition(raw);
	return err ? null : definition;
}

export function storedActions(raw: unknown): DetectionActions {
	const [err, actions] = parseActions(raw);
	return err || !actions ? DEFAULT_ACTIONS : actions;
}
