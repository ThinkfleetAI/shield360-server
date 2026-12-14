import getMessage from "@/constants/messages";
import { FORECAST_SIGNALS, MAX_HORIZON_HOURS, isForecastSignal, type ForecastSignal } from "@/lib/behavior/forecast";

// SHIELD: forecast rules — alert before a breach, not after it.
//
//   threshold  fires when the forecast of an app's signal goes over the
//              threshold within the next `withinHours` ("requests are
//              forecast to pass 5,000 an hour in 6 hours"; "AI spend is
//              forecast over $20 an hour tomorrow")
//   slo        error rate only: fires when the forecast uses up the 30-day
//              error budget of the target within `withinHours`
//
// Read every 15 minutes from the behavior engine's hourly series (one small
// read of the rule's environment); see lib/behavior/forecast.ts.

export type ForecastRuleParams = {
	app: string;
	signal: ForecastSignal;
	mode: "threshold" | "slo";
	threshold: number;
	sloTarget: number;
	withinHours: number;
};

export const FORECAST_RULE_DEFAULTS = { app: "", signal: "request_rate", mode: "threshold", threshold: 1000, sloTarget: 99.9, withinHours: 24 };

const APP = /^[^\u0000-\u001f]{1,256}$/;

export function parseForecastRuleParams(input: Record<string, unknown>): [string | null, Record<string, unknown> | null] {
	const m = getMessage();
	const app = typeof input.app === "string" ? input.app.trim() : "";
	if (!APP.test(app)) return [m.ALERT_RULE_FORECAST_APP_REQUIRED, null];
	if (!isForecastSignal(input.signal)) return [m.ALERT_RULE_FORECAST_INVALID_SIGNAL(FORECAST_SIGNALS.join(", ")), null];
	if (input.mode !== "threshold" && input.mode !== "slo") return [m.ALERT_RULE_FORECAST_INVALID_MODE, null];
	if (input.mode === "slo" && input.signal !== "error_rate") return [m.ALERT_RULE_FORECAST_SLO_ERROR_RATE, null];
	const num = (v: unknown) => (typeof v === "string" && v.trim() ? Number(v) : v);
	const threshold = num(input.threshold);
	if (typeof threshold !== "number" || !Number.isFinite(threshold) || threshold < 0) return [m.ALERT_RULE_FORECAST_INVALID_THRESHOLD, null];
	const sloTarget = num(input.sloTarget);
	if (typeof sloTarget !== "number" || !Number.isFinite(sloTarget) || sloTarget < 50 || sloTarget >= 100) return [m.ALERT_RULE_FORECAST_INVALID_SLO, null];
	const withinHours = num(input.withinHours);
	if (typeof withinHours !== "number" || !Number.isInteger(withinHours) || withinHours < 1 || withinHours > MAX_HORIZON_HOURS) {
		return [m.ALERT_RULE_FORECAST_INVALID_WITHIN(MAX_HORIZON_HOURS), null];
	}
	return [null, { app, signal: input.signal, mode: input.mode, threshold, sloTarget, withinHours }];
}

export type ForecastReading = { value: number; breached: boolean; title: string; link: string; attributes: Record<string, string | number | boolean> };

/** One reading of a forecast rule. `value` is the hours until the breach (the horizon plus one when none is forecast). */
export async function readForecastRule(rule: { databaseConfigId: string | null; params: unknown }, now: Date): Promise<ForecastReading> {
	const m = getMessage();
	const p = rule.params as ForecastRuleParams;
	if (!rule.databaseConfigId) throw new Error("A forecast rule needs an environment.");
	const [{ liveTenantIO }, { forecastSignal }] = await Promise.all([import("@/lib/behavior/clickhouse"), import("@/lib/behavior/forecast")]);
	const io = await liveTenantIO(rule.databaseConfigId, AbortSignal.timeout(20_000), 1);
	const result = await forecastSignal((q) => io.read(q.sql, q.params), {
		app: p.app,
		signal: p.signal,
		horizonHours: p.withinHours,
		threshold: p.mode === "threshold" ? p.threshold : null,
		sloTarget: p.mode === "slo" ? p.sloTarget : null,
	}, now.getTime());
	const eta = p.mode === "slo" ? result.slo?.hoursToExhaustion ?? null : result.crossing?.etaHours ?? null;
	const breached = eta !== null && eta <= p.withinHours;
	const title =
		p.mode === "slo"
			? m.ALERT_TITLE_FORECAST_SLO(p.app, p.sloTarget, eta ?? p.withinHours)
			: m.ALERT_TITLE_FORECAST_THRESHOLD(p.app, m.FORECAST_SIGNAL_LABELS[p.signal] || p.signal, p.threshold, eta ?? p.withinHours);
	return {
		value: eta ?? p.withinHours + 1,
		breached,
		title,
		link: `/telemetry/behavior?tab=forecast&app=${encodeURIComponent(p.app)}&signal=${encodeURIComponent(p.signal)}`,
		attributes: {
			app: p.app,
			signal: p.signal,
			mode: p.mode,
			etaHours: eta ?? -1,
			withinHours: p.withinHours,
			method: result.method,
			...(p.mode === "slo" && result.slo ? { budgetUsed: result.slo.budgetUsed, burnRate: result.slo.burnRate, sloTarget: p.sloTarget } : { threshold: p.threshold }),
		},
	};
}
