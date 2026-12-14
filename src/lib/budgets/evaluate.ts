import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { emitAlertEvent, type AlertEventInput } from "@/lib/alerts/emit";
import { isValidTimeZone } from "@/lib/timezone";
import { MeasureError, SpendReader, measureBudget, type SpendSources } from "@/lib/budgets/measure";
import type { BudgetPeriod, BudgetScopeType, BudgetSnapshot, BudgetStatus } from "@/lib/budgets/shared";
import { consoleLog } from "@/utils/log";

// The budgets job: for every enabled budget, what its scope has spent this
// period, where it is forecast to end, and which alerts that raises.
//
// Alerts, each at most once per budget per period (the state of which is kept
// on the budget and starts afresh when the period turns):
//
//   budget.threshold  spend reached a threshold below 100%           warning
//   budget.exceeded   spend reached 100% (or a threshold above it)   critical
//   budget.threshold  the forecast says 100% before the period ends  warning,
//                     marked as a forecast (attribute variant=forecast)
//
// Dedupe keys are stable — budget:<id>:<period>:<threshold>, and
// budget:<id>:<period>:forecast — so a repeat from a second worker, or a run
// whose state write was lost, is counted on the open alert, not raised again.
//
// Crossing several thresholds between two runs (a new budget already at 85%)
// raises one alert, for the highest; the lower ones are recorded as passed.

export type BudgetRow = {
	id: string;
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	name: string;
	scopeType: string;
	scopeValue: string | null;
	period: string;
	amountUsd: number;
	basis: string;
	thresholds: number[];
	alertState: unknown;
};

export type AlertState = { period: string; fired: number[]; forecast: boolean };

export type PlannedAlert = {
	kind: "budget.threshold" | "budget.exceeded";
	severity: "warning" | "critical";
	/** The threshold reached, or "forecast". */
	level: number | "forecast";
	dedupeKey: string;
};

const LOCK_MS = 10 * 60_000;

export function effectiveThresholds(thresholds: number[]): number[] {
	return Array.from(new Set([...(thresholds || []).filter((t) => Number.isInteger(t) && t > 0), 100])).sort((a, b) => a - b);
}

function stateFor(previous: unknown, period: string): AlertState {
	const raw = (previous && typeof previous === "object" ? previous : {}) as Partial<AlertState>;
	if (raw.period !== period) return { period, fired: [], forecast: false };
	return {
		period,
		fired: Array.isArray(raw.fired) ? raw.fired.filter((n) => typeof n === "number") : [],
		forecast: raw.forecast === true,
	};
}

export function budgetStatus(snapshot: Pick<BudgetSnapshot, "spent" | "amount" | "forecast">): BudgetStatus {
	if (snapshot.amount > 0 && snapshot.spent >= snapshot.amount) return "over";
	if (snapshot.amount > 0 && snapshot.forecast.point >= snapshot.amount) return "at_risk";
	return "on_track";
}

/** Which alerts this snapshot raises, given what the period has raised already. */
export function planBudgetAlerts(
	budget: Pick<BudgetRow, "id" | "thresholds">,
	snapshot: Pick<BudgetSnapshot, "periodKey" | "spent" | "amount" | "percent" | "forecast">,
	previous: unknown
): { alerts: PlannedAlert[]; state: AlertState } {
	const state = stateFor(previous, snapshot.periodKey);
	const alerts: PlannedAlert[] = [];
	const key = (level: number | "forecast") => `budget:${budget.id}:${snapshot.periodKey}:${level}`;
	if (!(snapshot.amount > 0)) return { alerts, state };

	const percent = (snapshot.spent / snapshot.amount) * 100;
	const reached = effectiveThresholds(budget.thresholds).filter((t) => percent >= t && !state.fired.includes(t));
	const warnings = reached.filter((t) => t < 100);
	const exceeded = reached.filter((t) => t >= 100);
	if (warnings.length) {
		const top = warnings[warnings.length - 1];
		alerts.push({ kind: "budget.threshold", severity: "warning", level: top, dedupeKey: key(top) });
	}
	if (exceeded.length) {
		const top = exceeded[exceeded.length - 1];
		alerts.push({ kind: "budget.exceeded", severity: "critical", level: top, dedupeKey: key(top) });
	}
	state.fired = Array.from(new Set([...state.fired, ...reached])).sort((a, b) => a - b);

	if (!state.forecast && percent < 100 && snapshot.forecast.point >= snapshot.amount) {
		alerts.push({ kind: "budget.threshold", severity: "warning", level: "forecast", dedupeKey: key("forecast") });
		state.forecast = true;
	}
	return { alerts, state };
}

const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The alert as it is stored and sent. A person-scoped budget is not named: alerts never carry a person. */
export function alertInput(budget: BudgetRow, snapshot: BudgetSnapshot, plan: PlannedAlert): AlertEventInput {
	const m = getMessage();
	const name = budget.scopeType === "person" ? m.BUDGET_ALERT_PERSON_BUDGET : budget.name;
	const period = budget.period === "quarterly" ? m.BUDGET_PERIOD_QUARTERLY_LOWER : m.BUDGET_PERIOD_MONTHLY_LOWER;
	const range = m.BUDGET_ALERT_FORECAST_RANGE(usd(snapshot.forecast.point), usd(snapshot.forecast.low), usd(snapshot.forecast.high));
	const title =
		plan.level === "forecast"
			? m.BUDGET_ALERT_FORECAST_TITLE(name, period)
			: plan.kind === "budget.exceeded"
				? m.BUDGET_ALERT_EXCEEDED_TITLE(name, period, plan.level)
				: m.BUDGET_ALERT_THRESHOLD_TITLE(name, period, plan.level);
	const body =
		plan.level === "forecast"
			? m.BUDGET_ALERT_FORECAST_BODY(usd(snapshot.spent), usd(snapshot.amount), snapshot.periodKey, range)
			: m.BUDGET_ALERT_BODY(usd(snapshot.spent), usd(snapshot.amount), Math.round(snapshot.percent), snapshot.periodKey, range);
	return {
		organisationId: budget.organisationId,
		projectId: budget.projectId,
		databaseConfigId: budget.databaseConfigId,
		kind: plan.kind,
		severity: plan.severity,
		title,
		body,
		link: `/costs?tab=budgets#budget-${budget.id}`,
		dedupeKey: plan.dedupeKey,
		attributes: {
			budget_id: budget.id,
			variant: plan.level === "forecast" ? "forecast" : "actual",
			threshold: plan.level === "forecast" ? 100 : plan.level,
			period: snapshot.periodKey,
			scope: budget.scopeType,
			basis: budget.basis,
			spent: snapshot.spent,
			amount: snapshot.amount,
			forecast: snapshot.forecast.point,
			forecast_low: snapshot.forecast.low,
			forecast_high: snapshot.forecast.high,
		},
	};
}

export type EvaluationDeps = {
	sources: SpendSources;
	now?: Date;
	emit?: (input: AlertEventInput) => Promise<void>;
	/** SHIELD: feature flags — automations that change a flag when this budget reaches a threshold. Never throws. */
	flags?: (budget: BudgetRow, snapshot: BudgetSnapshot) => Promise<void>;
};

/** SHIELD: feature flags — loaded when a budget is measured, so the budgets job does not pull in the flag store otherwise. */
async function liveBudgetFlags(budget: BudgetRow, snapshot: BudgetSnapshot): Promise<void> {
	try {
		const { onBudgetMeasured } = await import("@/lib/platform/flags/automations");
		await onBudgetMeasured(budget, snapshot);
	} catch {
		// Automations never stop the budgets job.
	}
}

export type EvaluationResult = { considered: number; evaluated: number; failed: number; skipped: number; alerts: number };

/** Measure one budget, raise what it crosses, and store the result. The caller holds its claim. */
async function evaluateOne(budget: BudgetRow, reader: SpendReader, deps: Required<EvaluationDeps>): Promise<number> {
	const m = getMessage();
	const now = deps.now;
	try {
		const measured = await measureBudget(
			{
				scopeType: budget.scopeType as BudgetScopeType,
				scopeValue: budget.scopeValue,
				basis: budget.basis === "total" ? "total" : "charged",
				period: budget.period as BudgetPeriod,
			},
			reader,
			now
		);
		const amount = Number(budget.amountUsd) || 0;
		const snapshot: BudgetSnapshot = {
			periodKey: measured.period.key,
			periodStart: measured.period.start.toISOString(),
			periodEnd: measured.period.end.toISOString(),
			timeZone: reader.zone,
			spent: measured.spent,
			amount,
			percent: amount > 0 ? Math.round((measured.spent / amount) * 1000) / 10 : 0,
			forecast: measured.forecast,
			approximate: measured.approximate,
			measuredAt: now.toISOString(),
		};
		const { alerts, state } = planBudgetAlerts(budget, snapshot, budget.alertState);
		for (const plan of alerts) await deps.emit(alertInput(budget, snapshot, plan));
		// SHIELD: feature flags — automatic flips at a threshold of this budget.
		await deps.flags(budget, snapshot).catch(() => undefined);
		await prisma.budget.update({
			where: { id: budget.id },
			data: {
				status: budgetStatus(snapshot),
				snapshot: snapshot as unknown as Prisma.InputJsonValue,
				alertState: state as unknown as Prisma.InputJsonValue,
				lastEvaluatedAt: now,
				lastError: null,
				lockedUntil: null,
			},
		});
		return alerts.length;
	} catch (err) {
		const message = err instanceof MeasureError ? m.BUDGET_TEAM_UNAVAILABLE : m.BUDGET_EVALUATION_FAILED;
		if (!(err instanceof MeasureError)) consoleLog(`Budget ${budget.id} not evaluated: ${err instanceof Error ? err.message.slice(0, 300) : "error"}`);
		await prisma.budget.update({
			where: { id: budget.id },
			data: { status: "no_data", lastEvaluatedAt: now, lastError: message, lockedUntil: null },
		});
		throw err;
	}
}

/**
 * Evaluate the enabled budgets — all of them, or those of one project and
 * config when `only` is given (the "recalculate now" button). Each budget is
 * claimed first, so two workers never evaluate the same one at once.
 */
export async function runBudgetEvaluation(
	deps: EvaluationDeps,
	only?: { organisationId: string; projectId: string; databaseConfigId: string; budgetId?: string }
): Promise<EvaluationResult> {
	const now = deps.now ?? new Date();
	const full: Required<EvaluationDeps> = { sources: deps.sources, now, emit: deps.emit ?? emitAlertEvent, flags: deps.flags ?? liveBudgetFlags };
	const result: EvaluationResult = { considered: 0, evaluated: 0, failed: 0, skipped: 0, alerts: 0 };

	const budgets = (await prisma.budget.findMany({
		where: {
			enabled: true,
			...(only ? { organisationId: only.organisationId, projectId: only.projectId, databaseConfigId: only.databaseConfigId } : {}),
			...(only?.budgetId ? { id: only.budgetId } : {}),
		},
		orderBy: [{ databaseConfigId: "asc" }, { id: "asc" }],
		take: 5000,
	})) as BudgetRow[];
	result.considered = budgets.length;

	const zones = new Map<string, string>();
	const placements = new Map<string, { projectId: string | null; organisationId: string | null }>();
	const readers = new Map<string, SpendReader>();
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const financeGate = moduleJobGate("finance");

	for (const budget of budgets) {
		// The config must still be in the budget's project and organisation.
		let placement = placements.get(budget.databaseConfigId);
		if (!placement) {
			const config = await prisma.databaseConfig.findUnique({
				where: { id: budget.databaseConfigId },
				select: { projectId: true, project: { select: { organisationId: true } } },
			});
			placement = { projectId: config?.projectId ?? null, organisationId: config?.project?.organisationId ?? null };
			placements.set(budget.databaseConfigId, placement);
		}
		if (placement.projectId !== budget.projectId || placement.organisationId !== budget.organisationId) {
			result.skipped += 1;
			continue;
		}
		// SHIELD: product modules — budgets are Finance's.
		if (!(await financeGate.allows(budget.organisationId))) {
			result.skipped += 1;
			continue;
		}

		const claimed = await prisma.budget.updateMany({
			where: { id: budget.id, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
			data: { lockedUntil: new Date(now.getTime() + LOCK_MS) },
		});
		if (!claimed.count) {
			result.skipped += 1;
			continue;
		}

		let zone = zones.get(budget.organisationId);
		if (!zone) {
			const org = await prisma.organisation.findUnique({ where: { id: budget.organisationId }, select: { timezone: true } });
			zone = isValidTimeZone(org?.timezone) ? org!.timezone! : "UTC";
			zones.set(budget.organisationId, zone);
		}
		const readerKey = `${budget.databaseConfigId}|${zone}`;
		let reader = readers.get(readerKey);
		if (!reader) {
			reader = new SpendReader(full.sources, budget.databaseConfigId, zone);
			readers.set(readerKey, reader);
		}

		try {
			result.alerts += await evaluateOne(budget, reader, full);
			result.evaluated += 1;
		} catch {
			result.failed += 1;
		}
	}
	return result;
}
