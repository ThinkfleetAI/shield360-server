import { dataCollector } from "@/lib/platform/common";
import { SHIELD360_EVALUATION_TABLE_NAME } from "@/lib/platform/evaluation/table-details";
import { EVALUATION_SOURCE } from "@/constants/evaluation-sources";
import type { InFlightCaps } from "@/lib/platform/evaluation/in-flight/caps";

export { DEFAULT_IN_FLIGHT_CAPS, IN_FLIGHT_META_KEYS, parseInFlightCaps, resolveInFlightCaps, type InFlightCaps } from "@/lib/platform/evaluation/in-flight/caps";

// SHIELD: in-flight evaluation — caps and the daily budget, per environment.
//
//   per minute     judge calls a minute (enforced by the buffer, per process)
//   daily calls    judge calls since midnight UTC
//   daily cost     judge cost (USD, as metered on each evaluation) since
//                  midnight UTC; 0 means no cost cap
//
// The daily figures are read from the evaluations already stored (so every
// replica sees the same spend), at most once a minute, plus what this
// process has spent since it last read. A job is checked before the judge is
// called, so the budget is overrun by at most the calls already running.
//
// Set on the evaluation configuration's meta; the defaults apply otherwise.

export type Spent = { calls: number; costUsd: number };
export type Allowance = { ok: true } | { ok: false; reason: "daily_calls" | "daily_cost" };

const READ_EVERY_MS = 60_000;

const utcDay = (now: number) => new Date(now).toISOString().slice(0, 10);

async function readSpentToday(tenantId: string, now: number): Promise<Spent> {
	const day = utcDay(now);
	const query = `
		SELECT count() AS calls, sum(toFloat64OrZero(meta['cost'])) AS cost
		FROM ${SHIELD360_EVALUATION_TABLE_NAME}
		WHERE meta['source'] = '${EVALUATION_SOURCE.IN_FLIGHT}' AND created_at >= toDateTime('${day} 00:00:00', 'UTC')
	`;
	const { data, err } = await dataCollector({ query }, "query", tenantId);
	if (err) throw new Error(String(err));
	const row = ((data as Array<{ calls?: unknown; cost?: unknown }>) || [])[0] || {};
	return { calls: Number(row.calls) || 0, costUsd: Number(row.cost) || 0 };
}

export class InFlightBudget {
	private readonly spent = new Map<string, { day: string; readAt: number; base: Spent; local: Spent }>();

	constructor(
		private readonly read: (tenantId: string, now: number) => Promise<Spent> = readSpentToday,
		private readonly clock: () => number = Date.now
	) {}

	private async today(tenantId: string): Promise<Spent> {
		const now = this.clock();
		const day = utcDay(now);
		let entry = this.spent.get(tenantId);
		if (!entry || entry.day !== day || now - entry.readAt >= READ_EVERY_MS) {
			let base: Spent;
			try {
				base = await this.read(tenantId, now);
			} catch {
				// Unreadable: keep what this process knows, and ask again next time.
				base = entry && entry.day === day ? { calls: entry.base.calls + entry.local.calls, costUsd: entry.base.costUsd + entry.local.costUsd } : { calls: 0, costUsd: 0 };
				this.spent.set(tenantId, { day, readAt: 0, base, local: { calls: 0, costUsd: 0 } });
				return base;
			}
			entry = { day, readAt: now, base, local: { calls: 0, costUsd: 0 } };
			this.spent.set(tenantId, entry);
		}
		return { calls: entry.base.calls + entry.local.calls, costUsd: entry.base.costUsd + entry.local.costUsd };
	}

	/** Whether one more judge call fits today's budget. */
	async allowance(tenantId: string, caps: InFlightCaps): Promise<Allowance> {
		const spent = await this.today(tenantId);
		if (spent.calls >= caps.dailyCalls) return { ok: false, reason: "daily_calls" };
		if (caps.dailyCostUsd > 0 && spent.costUsd >= caps.dailyCostUsd) return { ok: false, reason: "daily_cost" };
		return { ok: true };
	}

	/** A judge call this process made, with what it cost. */
	note(tenantId: string, costUsd: number): void {
		const entry = this.spent.get(tenantId);
		if (!entry) return;
		entry.local.calls += 1;
		entry.local.costUsd += Number.isFinite(costUsd) && costUsd > 0 ? costUsd : 0;
	}
}
