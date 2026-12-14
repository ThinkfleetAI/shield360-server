import getMessage from "@/constants/messages";
import {
	DEFAULT_THRESHOLDS,
	isBudgetBasis,
	isBudgetPeriod,
	isBudgetScopeType,
	type BudgetBasis,
	type BudgetPeriod,
	type BudgetScopeType,
} from "@/lib/budgets/shared";
import { parseEnforcement } from "@/lib/budgets/enforcement/input";
import { DEFAULT_ENFORCEMENT, type BudgetEnforcement } from "@/lib/budgets/enforcement/shared";

// A budget as a request describes it, checked before anything is written.
// Unknown fields are ignored; the organisation, project and config are never
// read from the body.

export type BudgetInput = {
	name: string;
	scopeType: BudgetScopeType;
	scopeValue: string | null;
	scopeLabel: string | null;
	period: BudgetPeriod;
	amountUsd: number;
	basis: BudgetBasis;
	thresholds: number[];
	ownerUserId: string | null;
	enabled: boolean;
	/** SHIELD: budget enforcement — warn, throttle or block; alert only when it has no rules. */
	enforcement: BudgetEnforcement;
};

export const MAX_AMOUNT_USD = 1_000_000_000;
const MAX_NAME = 120;
const MAX_SCOPE_VALUE = 256;
const MAX_LABEL = 200;
const MAX_THRESHOLDS = 10;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
// Control characters have no place in a name a report or alert shows.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

function text(value: unknown, max: number): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (!trimmed || trimmed.length > max || CONTROL.test(trimmed)) return null;
	return trimmed;
}

/**
 * Parse a create (no `base`) or a change (`base` is the budget as stored:
 * fields the body leaves out keep their value). Returns the reason it is
 * refused, or the whole budget as it would be.
 */
export function parseBudgetInput(body: unknown, base?: BudgetInput): [string | null, BudgetInput | null] {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.BUDGET_INVALID_BODY, null];
	const raw = body as Record<string, unknown>;
	const has = (key: string) => raw[key] !== undefined;

	const name = has("name") ? text(raw.name, MAX_NAME) : (base?.name ?? null);
	if (!name) return [m.BUDGET_INVALID_NAME, null];

	const scopeType = has("scopeType") ? raw.scopeType : base?.scopeType;
	if (!isBudgetScopeType(scopeType)) return [m.BUDGET_INVALID_SCOPE, null];

	let scopeValue: string | null = null;
	let scopeLabel: string | null = null;
	if (scopeType !== "project") {
		const scopeChanged = has("scopeType") && raw.scopeType !== base?.scopeType;
		scopeValue = has("scopeValue") ? text(raw.scopeValue, MAX_SCOPE_VALUE) : scopeChanged ? null : (base?.scopeValue ?? null);
		if (!scopeValue) return [m.BUDGET_INVALID_SCOPE_VALUE, null];
		if (has("scopeLabel")) {
			if (raw.scopeLabel !== null && raw.scopeLabel !== "" && !text(raw.scopeLabel, MAX_LABEL)) return [m.BUDGET_INVALID_SCOPE_VALUE, null];
			scopeLabel = raw.scopeLabel ? text(raw.scopeLabel, MAX_LABEL) : null;
		} else {
			scopeLabel = scopeChanged || has("scopeValue") ? null : (base?.scopeLabel ?? null);
		}
	}

	const period = has("period") ? raw.period : (base?.period ?? "monthly");
	if (!isBudgetPeriod(period)) return [m.BUDGET_INVALID_PERIOD, null];

	const amountUsd = has("amountUsd") ? raw.amountUsd : base?.amountUsd;
	if (typeof amountUsd !== "number" || !Number.isFinite(amountUsd) || Math.round(amountUsd * 100) <= 0 || amountUsd > MAX_AMOUNT_USD) {
		return [m.BUDGET_INVALID_AMOUNT, null];
	}

	const basis = has("basis") ? raw.basis : (base?.basis ?? "charged");
	if (!isBudgetBasis(basis)) return [m.BUDGET_INVALID_BASIS, null];

	let thresholds = base?.thresholds ?? DEFAULT_THRESHOLDS;
	if (has("thresholds")) {
		const list = raw.thresholds;
		if (
			!Array.isArray(list) ||
			list.length === 0 ||
			list.length > MAX_THRESHOLDS ||
			!list.every((t) => typeof t === "number" && Number.isInteger(t) && t >= 1 && t <= 1000)
		) {
			return [m.BUDGET_INVALID_THRESHOLDS, null];
		}
		thresholds = Array.from(new Set(list as number[])).sort((a, b) => a - b);
	}

	let ownerUserId = base?.ownerUserId ?? null;
	if (has("ownerUserId")) {
		if (raw.ownerUserId === null || raw.ownerUserId === "") ownerUserId = null;
		else if (typeof raw.ownerUserId === "string" && ID.test(raw.ownerUserId)) ownerUserId = raw.ownerUserId;
		else return [m.BUDGET_INVALID_OWNER, null];
	}

	let enabled = base?.enabled ?? true;
	if (has("enabled")) {
		if (typeof raw.enabled !== "boolean") return [m.BUDGET_INVALID_BODY, null];
		enabled = raw.enabled;
	}

	// SHIELD: budget enforcement.
	let enforcement = base?.enforcement ?? DEFAULT_ENFORCEMENT;
	if (has("enforcement")) {
		const parsed = parseEnforcement(raw.enforcement, base?.enforcement);
		if (!parsed) return [m.BUDGET_INVALID_ENFORCEMENT, null];
		enforcement = parsed;
	}

	return [
		null,
		{
			name,
			scopeType,
			scopeValue,
			scopeLabel,
			period,
			amountUsd: Math.round(amountUsd * 100) / 100,
			basis,
			thresholds,
			ownerUserId,
			enabled,
			enforcement,
		},
	];
}
