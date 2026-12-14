import {
	DEFAULT_ENFORCEMENT,
	MAX_ENFORCEMENT_RULES,
	MAX_GRACE_PERCENT,
	MAX_REQUESTS_PER_MINUTE,
	isEnforcementAction,
	type BudgetEnforcement,
	type EnforcementRule,
} from "@/lib/budgets/enforcement/shared";

// SHIELD: budget enforcement — the `enforcement` of a budget as a request
// sends it, or as the column holds it. Strict for requests (a bad rule is
// refused); lenient for stored values (a bad rule is dropped, never enforced).

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

function ruleOf(raw: unknown): EnforcementRule | null {
	if (!isRecord(raw) || !isEnforcementAction(raw.action) || !isInt(raw.atPercent, 1, 1000)) return null;
	if (raw.action === "throttle") {
		if (!isInt(raw.requestsPerMinute, 1, MAX_REQUESTS_PER_MINUTE)) return null;
		return { atPercent: raw.atPercent, action: "throttle", requestsPerMinute: raw.requestsPerMinute };
	}
	return { atPercent: raw.atPercent, action: raw.action };
}

const byPercent = (a: EnforcementRule, b: EnforcementRule) => a.atPercent - b.atPercent || ACTION_ORDER[a.action] - ACTION_ORDER[b.action];
const ACTION_ORDER = { warn: 0, throttle: 1, block: 2 } as const;

/** A request's enforcement; null when it is malformed. Fields left out keep `base`'s value. */
export function parseEnforcement(raw: unknown, base: BudgetEnforcement = DEFAULT_ENFORCEMENT): BudgetEnforcement | null {
	if (raw === null) return { ...DEFAULT_ENFORCEMENT };
	if (!isRecord(raw)) return null;
	const out: BudgetEnforcement = { ...base, rules: [...base.rules] };
	if (raw.rules !== undefined) {
		if (!Array.isArray(raw.rules) || raw.rules.length > MAX_ENFORCEMENT_RULES) return null;
		const rules: EnforcementRule[] = [];
		for (const item of raw.rules) {
			const rule = ruleOf(item);
			if (!rule) return null;
			// One rule per action and percentage.
			if (rules.some((r) => r.action === rule.action && r.atPercent === rule.atPercent)) return null;
			rules.push(rule);
		}
		out.rules = rules.sort(byPercent);
	}
	if (raw.gracePercent !== undefined) {
		if (!isInt(raw.gracePercent, 0, MAX_GRACE_PERCENT)) return null;
		out.gracePercent = raw.gracePercent;
	}
	for (const key of ["overridable", "failClosed"] as const) {
		if (raw[key] === undefined) continue;
		if (typeof raw[key] !== "boolean") return null;
		out[key] = raw[key] as boolean;
	}
	// Failing closed only means something where a rule blocks.
	if (!out.rules.some((r) => r.action === "block")) out.failClosed = false;
	return out;
}

/** The stored column, read defensively: anything malformed is left out rather than enforced. */
export function storedEnforcement(raw: unknown): BudgetEnforcement {
	if (!isRecord(raw)) return { ...DEFAULT_ENFORCEMENT };
	const rules = (Array.isArray(raw.rules) ? raw.rules : [])
		.map(ruleOf)
		.filter((r): r is EnforcementRule => !!r)
		.slice(0, MAX_ENFORCEMENT_RULES)
		.sort(byPercent);
	const gracePercent = isInt(raw.gracePercent, 0, MAX_GRACE_PERCENT) ? raw.gracePercent : 0;
	return {
		rules,
		gracePercent,
		overridable: raw.overridable !== false,
		failClosed: raw.failClosed === true && rules.some((r) => r.action === "block"),
	};
}
