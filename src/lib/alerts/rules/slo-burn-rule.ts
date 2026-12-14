import getMessage from "@/constants/messages";
import type { AlertScope } from "@/lib/alerts/scope";
import { ALERT_TIERS, isSloId, type AlertTier, type TierReading } from "@/lib/slo/shared";

// SHIELD: SLO burn-rate rules — an SLO's error budget is being spent too fast.
//
// The rule names one SLO of its own environment and which tiers it alerts on:
//
//   page    14.4x over 1 h and 5 min, or 6x over 6 h and 30 min (28-day window)
//   ticket  1x over 3 days and 6 h
//
// (lib/slo/math.ts has the method and how the windows scale for 7 and 30
// days.) A tier fires only while both its windows burn faster than its
// factor, so the alert resolves on its own once the short window recovers.
// Read every 5 minutes: each reading refreshes the SLO (lib/slo/store.ts).

export type SloBurnRuleParams = { sloId: string; alertOn: AlertTier[] };

export const SLO_BURN_RULE_DEFAULTS = { sloId: "", alertOn: ["page", "ticket"] };

export function parseSloBurnRuleParams(input: Record<string, unknown>): [string | null, Record<string, unknown> | null] {
	const m = getMessage();
	if (!isSloId(input.sloId)) return [m.ALERT_RULE_SLO_REQUIRED, null];
	const alertOn = Array.isArray(input.alertOn) ? Array.from(new Set(input.alertOn)) : null;
	if (!alertOn || !alertOn.length || !alertOn.every((t) => (ALERT_TIERS as readonly unknown[]).includes(t))) return [m.ALERT_RULE_SLO_INVALID_TIERS, null];
	return [null, { sloId: input.sloId, alertOn: ALERT_TIERS.filter((t) => alertOn.includes(t)) }];
}

/** On save: the SLO must be one of the caller's environment. */
export async function checkSloRuleTarget(scope: Pick<AlertScope, "organisationId" | "projectId" | "databaseConfigId">, params: Record<string, unknown>): Promise<void> {
	const [{ sloForRule }, { AlertError }] = await Promise.all([import("@/lib/slo/store"), import("@/lib/alerts/scope")]);
	const slo = await sloForRule({ organisationId: scope.organisationId, projectId: scope.projectId, databaseConfigId: scope.databaseConfigId }, String(params.sloId || ""));
	if (!slo) throw new AlertError(getMessage().ALERT_RULE_SLO_UNKNOWN, 400);
}

const round = (n: number) => Math.round(n * 100) / 100;

/** The firing tier with the fastest burn, among those the rule alerts on. */
export function worstFiring(tiers: TierReading[], alertOn: AlertTier[]): TierReading | null {
	const firing = tiers.filter((t) => t.firing && alertOn.includes(t.alert));
	return firing.sort((a, b) => (b.longBurn ?? 0) - (a.longBurn ?? 0))[0] ?? null;
}

export type SloBurnReading = { value: number; breached: boolean; title: string; link: string; attributes: Record<string, string | number | boolean> };

/** One reading of a burn-rate rule. */
export async function readSloBurnRule(rule: { organisationId: string; projectId?: string | null; databaseConfigId: string | null; params: unknown }, now: Date): Promise<SloBurnReading> {
	const m = getMessage();
	const p = rule.params as SloBurnRuleParams;
	const { refreshSlo, sloForRule } = await import("@/lib/slo/store");
	const slo = await sloForRule(rule, p.sloId);
	if (!slo) throw new Error(m.ALERT_RULE_SLO_UNKNOWN);
	const { computed } = await refreshSlo(slo, { now });
	const snap = computed.snapshot;
	const worst = worstFiring(snap.tiers, p.alertOn);
	const shown = worst ?? snap.tiers.filter((t) => p.alertOn.includes(t.alert)).sort((a, b) => (b.longBurn ?? 0) - (a.longBurn ?? 0))[0] ?? null;
	const burn = shown?.longBurn ?? 0;
	return {
		value: round(burn),
		breached: !!worst,
		title: worst
			? m.ALERT_TITLE_SLO_BURN(slo.name, slo.service, round(burn), m.SLO_TIER_LABELS[worst.alert] || worst.alert, m.SLO_DURATION(worst.longMinutes))
			: m.ALERT_TITLE_SLO_BURN_OK(slo.name, slo.service),
		link: `/telemetry/slos/${encodeURIComponent(slo.id)}`,
		attributes: {
			sloId: slo.id,
			service: slo.service,
			target: slo.target,
			windowDays: slo.windowDays,
			burnRate: round(burn),
			budgetRemaining: snap.budgetRemaining === null ? -1 : round(snap.budgetRemaining * 100),
			...(worst ? { tier: worst.id, factor: worst.factor, longMinutes: worst.longMinutes, shortMinutes: worst.shortMinutes, shortBurn: round(worst.shortBurn ?? 0) } : {}),
		},
	};
}
