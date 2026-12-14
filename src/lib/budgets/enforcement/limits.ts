import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { storedEnforcement } from "@/lib/budgets/enforcement/input";
import type { ActiveOverride, LimitScope, SpendLimit } from "@/lib/budgets/enforcement/decide";
import type { BudgetScopeType, BudgetSnapshot } from "@/lib/budgets/shared";

// SHIELD: budget enforcement — where the limits the decision weighs come from.
//
// A source returns the limits of one environment (database config) and the
// overrides in force on them. Budgets are the first source. Per-agent spend
// limits register as another (registerSpendLimitSource), so the AI proxy, the
// hooks and the extension keep asking one question of one function
// (decide.ts) whichever kinds of limit an organisation uses.
//
// Each environment's limits are read at most every LIMITS_TTL_MS per server
// process: an enforcement point asks on every request it cannot answer from
// its own cache, and a budget only changes when it is edited or measured.

export type LimitSet = { limits: SpendLimit[]; overrides: ActiveOverride[] };

export type SpendLimitSource = {
	name: string;
	load(tenantId: string, now: Date): Promise<LimitSet>;
};

export const LIMITS_TTL_MS = 30_000;
const DAY_MS = 86_400_000;

const isSnapshot = (value: unknown): value is BudgetSnapshot =>
	!!value && typeof value === "object" && typeof (value as BudgetSnapshot).periodKey === "string" && !!(value as BudgetSnapshot).forecast;

function scopeOf(type: string, value: string | null): LimitScope {
	if (type === "project" || !value) return { kind: "project" };
	return { kind: type as Exclude<LimitScope["kind"], "project">, value };
}

export function scopeLabel(type: BudgetScopeType | string, value: string | null, label: string | null): string {
	const m = getMessage();
	const name =
		({
			project: m.BUDGETS_SCOPE_PROJECT,
			team: m.BUDGETS_SCOPE_TEAM,
			person: m.BUDGETS_SCOPE_PERSON,
			tool: m.BUDGETS_SCOPE_TOOL,
			model: m.BUDGETS_SCOPE_MODEL,
			api_key: m.BUDGETS_SCOPE_API_KEY,
			app: m.BUDGETS_SCOPE_APP,
		} as Record<string, string>)[type] ?? type;
	return type === "project" ? name : `${name}: ${label || value || ""}`;
}

/**
 * What a day costs from the measurement on: the forecast's usage rate, plus
 * the seats still to come spread over the days left when the basis counts them.
 */
export function dailyRateOf(snapshot: BudgetSnapshot, basis: string): number {
	const method = snapshot.forecast?.method;
	if (!method) return 0;
	let rate = Number(method.dailyRate) || 0;
	if (basis === "total" && method.seatsRemaining > 0) {
		const left = (Date.parse(snapshot.periodEnd) - Date.parse(snapshot.measuredAt)) / DAY_MS;
		rate += method.seatsRemaining / Math.max(1, left);
	}
	return Math.max(0, rate);
}

/** Budgets as limits, with their approved overrides still in force. */
export const budgetLimitSource: SpendLimitSource = {
	name: "budget",
	async load(tenantId, now) {
		const rows = await prisma.budget.findMany({
			where: { databaseConfigId: tenantId, enabled: true },
			select: {
				id: true,
				name: true,
				scopeType: true,
				scopeValue: true,
				scopeLabel: true,
				amountUsd: true,
				basis: true,
				snapshot: true,
				enforcement: true,
				ownerUserId: true,
				lastEvaluatedAt: true,
			},
		});
		const enforcing = rows
			.map((row) => ({ row, enforcement: storedEnforcement(row.enforcement) }))
			.filter(({ enforcement }) => enforcement.rules.length > 0);
		if (!enforcing.length) return { limits: [], overrides: [] };

		const ownerIds = Array.from(new Set(enforcing.map(({ row }) => row.ownerUserId).filter((id): id is string => !!id)));
		const [owners, overrides] = await Promise.all([
			ownerIds.length ? prisma.user.findMany({ where: { id: { in: ownerIds } }, select: { id: true, email: true, name: true } }) : Promise.resolve([]),
			prisma.budgetOverride.findMany({
				where: { databaseConfigId: tenantId, status: "approved", budgetId: { in: enforcing.map(({ row }) => row.id) }, expiresAt: { gt: now } },
				select: { id: true, budgetId: true, subjectPerson: true, startsAt: true, expiresAt: true },
			}),
		]);
		const ownerById = new Map(owners.map((u) => [u.id, u]));

		const limits: SpendLimit[] = enforcing.map(({ row, enforcement }) => {
			const snapshot = isSnapshot(row.snapshot) ? row.snapshot : null;
			const owner = row.ownerUserId ? ownerById.get(row.ownerUserId) : undefined;
			return {
				id: row.id,
				source: "budget",
				name: row.name,
				scope: scopeOf(row.scopeType, row.scopeValue),
				scopeLabel: scopeLabel(row.scopeType, row.scopeValue, row.scopeLabel),
				amount: Number(row.amountUsd) || 0,
				enforcement,
				measurement: snapshot
					? {
							spent: Number(snapshot.spent) || 0,
							measuredAt: snapshot.measuredAt || row.lastEvaluatedAt?.toISOString() || null,
							periodKey: snapshot.periodKey,
							periodStart: snapshot.periodStart,
							periodEnd: snapshot.periodEnd,
							dailyRate: dailyRateOf(snapshot, row.basis),
						}
					: null,
				contact: owner ? { name: owner.name ?? null, email: owner.email } : null,
			};
		});
		return {
			limits,
			overrides: overrides
				.filter((o) => o.startsAt && o.expiresAt)
				.map((o) => ({
					id: o.id,
					limitId: o.budgetId,
					subjectPerson: o.subjectPerson,
					startsAt: o.startsAt!.toISOString(),
					expiresAt: o.expiresAt!.toISOString(),
				})),
		};
	},
};

const sources: SpendLimitSource[] = [budgetLimitSource];

/**
 * Adds a source of limits (per-agent spend limits, for one). The decision
 * weighs its limits with the budgets'; a source that fails is left out of that
 * decision and logged, never allowed to break the others.
 */
export function registerSpendLimitSource(source: SpendLimitSource): void {
	if (!sources.some((s) => s.name === source.name)) sources.push(source);
}

const cache = new Map<string, { at: number; set: Promise<LimitSet> }>();

/** Clears cached limits: after a budget or an override changes, and in tests. */
export function forgetLimits(tenantId?: string): void {
	if (tenantId) cache.delete(tenantId);
	else cache.clear();
}

export async function loadLimits(tenantId: string, now: Date, onError?: (source: string, err: unknown) => void): Promise<LimitSet> {
	const hit = cache.get(tenantId);
	if (hit && now.getTime() - hit.at < LIMITS_TTL_MS) return hit.set;
	const set = Promise.all(
		sources.map((source) =>
			source.load(tenantId, now).catch((err) => {
				onError?.(source.name, err);
				return { limits: [], overrides: [] } as LimitSet;
			})
		)
	).then((sets) => ({ limits: sets.flatMap((s) => s.limits), overrides: sets.flatMap((s) => s.overrides) }));
	cache.set(tenantId, { at: now.getTime(), set });
	// A failed read is not kept.
	set.catch(() => cache.delete(tenantId));
	return set;
}
