import prisma from "@/lib/prisma";
import type { AnalystSettingsValues, AnalystUsageView } from "./types";

// What the analyst may still spend under the organisation's own caps. Counted
// from its own run records (analyst_runs), per organisation:
//
//   daily budget   tokens and dollars since midnight UTC; either one spent
//                  stops runs until the next day
//   hourly cap     runs in the last sixty minutes; reaching it holds further
//                  runs until the window moves on
//
// SHIELD: every cap is optional and off by default — null is no cap. The
// limit that applies by default is where the model comes from: the plan's
// monthly allowance on Shield360's own model (checked in service.ts), or the
// organisation's own provider key.
//
// A run is checked before it starts, so a run can finish over the budget by
// at most its own size; the per-call output limit and step cap bound that.

const HOUR_MS = 3_600_000;

export const startOfUtcDay = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
export const startOfUtcMonth = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

export type Allowance = { ok: true } | { ok: false; reason: "budget" | "hourly_cap" };

async function spentSince(organisationId: string, since: Date) {
	const totals = await prisma.analystRun.aggregate({
		where: { organisationId, startedAt: { gte: since } },
		_sum: { promptTokens: true, completionTokens: true, costUsd: true },
		_count: { _all: true },
	});
	return {
		runs: totals._count?._all ?? 0,
		tokens: (totals._sum?.promptTokens ?? 0) + (totals._sum?.completionTokens ?? 0),
		costUsd: totals._sum?.costUsd ?? 0,
	};
}

/** Whether one more run fits today's budget and this hour's cap, where the organisation set them. */
export async function analystAllowance(
	organisationId: string,
	settings: Pick<AnalystSettingsValues, "dailyTokenBudget" | "dailyCostBudgetUsd" | "hourlyRunCap">,
	now = new Date()
): Promise<Allowance> {
	const { hourlyRunCap, dailyTokenBudget, dailyCostBudgetUsd } = settings;
	if (hourlyRunCap !== null) {
		const lastHour = await prisma.analystRun.count({ where: { organisationId, startedAt: { gte: new Date(now.getTime() - HOUR_MS) } } });
		if (lastHour >= hourlyRunCap) return { ok: false, reason: "hourly_cap" };
	}
	if (dailyTokenBudget === null && dailyCostBudgetUsd === null) return { ok: true };
	const today = await spentSince(organisationId, startOfUtcDay(now));
	if (dailyTokenBudget !== null && today.tokens >= dailyTokenBudget) return { ok: false, reason: "budget" };
	if (dailyCostBudgetUsd !== null && today.costUsd >= dailyCostBudgetUsd) return { ok: false, reason: "budget" };
	return { ok: true };
}

/** Usage for the settings page: today, the last hour, and this month with its findings and feedback. */
export async function analystUsage(organisationId: string, now = new Date()): Promise<AnalystUsageView> {
	const monthStart = startOfUtcMonth(now);
	const [today, month, lastHour, findings, useful, noise] = await Promise.all([
		spentSince(organisationId, startOfUtcDay(now)),
		spentSince(organisationId, monthStart),
		prisma.analystRun.count({ where: { organisationId, startedAt: { gte: new Date(now.getTime() - HOUR_MS) } } }),
		prisma.analystFinding.count({ where: { organisationId, createdAt: { gte: monthStart } } }),
		prisma.analystFinding.count({ where: { organisationId, createdAt: { gte: monthStart }, feedback: "useful" } }),
		prisma.analystFinding.count({ where: { organisationId, createdAt: { gte: monthStart }, feedback: "noise" } }),
	]);
	return {
		today,
		lastHour: { runs: lastHour },
		month: { ...month, costUsd: Math.round(month.costUsd * 10_000) / 10_000, findings, useful, noise },
	};
}
