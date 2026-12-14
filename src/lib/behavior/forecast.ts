import { SIGNAL_SPECS, isBehaviorSignal, type BehaviorSignal } from "@/lib/behavior/shared";
import { SERIES_TABLE } from "@/lib/behavior/schema";
import type { Sql } from "@/lib/behavior/sql";
import { fitHoltWinters, forecastHoltWinters, firstCrossing, type ForecastPoint } from "@/lib/stats/holt-winters";

// SHIELD: seasonal forecasting — where an app's signal is heading, from the
// behavior engine's own series (one small row per 10-minute bucket, kept 35
// days in the tenant's database), never from raw spans or logs.
//
//   history    the signal per hour for the last HISTORY_DAYS days (counts
//              summed, rates and latencies averaged over the hour's buckets)
//   forecast   Holt-Winters with a daily season (24 hours), damped trend,
//              an approximate 80% band (lib/stats/holt-winters.ts)
//   crossing   with a threshold: the first forecast hour above it (capacity:
//              requests; cost: AI spend per hour; latency p95; error logs)
//   slo        with an error-rate target (for example 99.9%): the share of
//              the 30-day error budget used, the burn rate of the last hour
//              (1 = spending it exactly as fast as the window allows), and
//              in how many hours the forecast uses it all up. Requests are
//              not weighted by volume: each hour counts the same (stated in
//              the docs).
//   cost       for AI spend: the forecast total for the next 24 hours and to
//              the end of the horizon.

export const HISTORY_DAYS = 14;
export const SLO_WINDOW_DAYS = 30;
export const MAX_HORIZON_HOURS = 7 * 24;
const HOUR_MS = 3_600_000;

/** Signals worth forecasting: what an app does, not security event counts. */
export const FORECAST_SIGNALS = ["request_rate", "error_rate", "latency_p95", "latency_p50", "log_volume", "error_log_rate", "ai_tokens", "ai_spend"] as const satisfies readonly BehaviorSignal[];
export type ForecastSignal = (typeof FORECAST_SIGNALS)[number];
export const isForecastSignal = (v: unknown): v is ForecastSignal => isBehaviorSignal(v) && (FORECAST_SIGNALS as readonly string[]).includes(v);

const isCount = (signal: ForecastSignal) => SIGNAL_SPECS[signal].kind === "count";

/** The signal per hour for one app since `since`, oldest first. Tenant-bound by the tenant's own database. */
export function hourlySeriesQuery(app: string, signal: ForecastSignal, since: number, until: number): Sql {
	const agg = isCount(signal) ? "sum" : "avg";
	return {
		sql: `SELECT toUnixTimestamp(toStartOfHour(bucket_start)) AS at, ${agg}(value) AS value
FROM ${SERIES_TABLE} FINAL
WHERE signal = {signal:String} AND entity = {app:String} AND dimension = ''
	AND bucket_start >= toDateTime({since:UInt32}) AND bucket_start < toDateTime({until:UInt32})
GROUP BY at
ORDER BY at
LIMIT {limit:UInt32}`,
		params: { signal, app, since: Math.floor(since / 1000), until: Math.floor(until / 1000), limit: SLO_WINDOW_DAYS * 24 + 48 },
	};
}

export type HourPoint = { at: string; value: number };
export type ForecastHour = { at: string; value: number; low: number; high: number };

export type SloSummary = { target: number; budgetUsed: number; burnRate: number; hoursToExhaustion: number | null };

export type ForecastResult = {
	app: string;
	signal: ForecastSignal;
	method: "holt_winters" | "holt" | "mean";
	rmse: number;
	history: HourPoint[];
	forecast: ForecastHour[];
	crossing: { threshold: number; etaHours: number | null } | null;
	slo: SloSummary | null;
	cost: { next24h: number; horizon: number } | null;
};

/** Fills missing hours with 0 (counts: no traffic) or carries the last value (rates), from `from` to the last whole hour before `until`. */
export function zeroFillHours(rows: { at: number; value: number }[], from: number, until: number, count: boolean): { at: number; value: number }[] {
	const byHour = new Map(rows.map((r) => [Math.floor(r.at / 3600) * 3600, Number(r.value) || 0]));
	const out: { at: number; value: number }[] = [];
	let last = 0;
	const start = Math.ceil(from / HOUR_MS) * 3600;
	const end = Math.floor(until / HOUR_MS) * 3600;
	for (let at = start; at < end; at += 3600) {
		const v = byHour.get(at);
		if (v !== undefined) last = v;
		out.push({ at, value: v ?? (count ? 0 : last) });
	}
	return out;
}

/** The SLO view of an error-rate history and forecast (both per hour, 0..1). */
export function sloSummary(errorRates: number[], forecast: number[], target: number): SloSummary {
	const budget = 1 - target / 100;
	const windowHours = SLO_WINDOW_DAYS * 24;
	const recent = errorRates.slice(-windowHours);
	const used = recent.reduce((a, b) => a + b, 0);
	const budgetUsed = budget > 0 && windowHours ? used / windowHours / budget : 0;
	const lastHour = recent.length ? recent[recent.length - 1] : 0;
	const burnRate = budget > 0 ? lastHour / budget : 0;
	let hoursToExhaustion: number | null = null;
	if (budget > 0) {
		// Roll the window forward one forecast hour at a time: the oldest hour leaves, the forecast hour joins.
		let sum = used;
		const window = recent.slice();
		for (let k = 0; k < forecast.length; k++) {
			if (window.length >= windowHours) sum -= window.shift() ?? 0;
			window.push(forecast[k]);
			sum += forecast[k];
			if (sum / windowHours / budget >= 1) {
				hoursToExhaustion = k + 1;
				break;
			}
		}
		if (budgetUsed >= 1) hoursToExhaustion = 0;
	}
	const round = (n: number) => Math.round(n * 1000) / 1000;
	return { target, budgetUsed: round(budgetUsed), burnRate: round(burnRate), hoursToExhaustion };
}

export type ForecastRequest = { app: string; signal: ForecastSignal; horizonHours: number; threshold?: number | null; sloTarget?: number | null };

type Reader = (q: Sql) => Promise<Record<string, unknown>[]>;

export async function forecastSignal(read: Reader, req: ForecastRequest, now = Date.now()): Promise<ForecastResult> {
	const horizon = Math.min(Math.max(1, Math.round(req.horizonHours)), MAX_HORIZON_HOURS);
	const slo = req.signal === "error_rate" && typeof req.sloTarget === "number";
	const days = slo ? SLO_WINDOW_DAYS : HISTORY_DAYS;
	const since = now - days * 24 * HOUR_MS;
	const rows = await read(hourlySeriesQuery(req.app, req.signal, since, now));
	const filled = zeroFillHours(
		rows.map((r) => ({ at: Number(r.at), value: Number(r.value) })),
		since,
		now,
		isCount(req.signal)
	);
	// Fit on the last two weeks even when the SLO window reads thirty days.
	const fitOn = filled.slice(-HISTORY_DAYS * 24).map((p) => p.value);
	const fit = fitHoltWinters(fitOn, 24);
	const floor = 0;
	const points: ForecastPoint[] = forecastHoltWinters(fit, horizon, { floor });
	const lastAt = filled.length ? filled[filled.length - 1].at : Math.floor(now / HOUR_MS) * 3600 - 3600;
	const iso = (at: number) => new Date(at * 1000).toISOString();
	const round = (n: number) => Math.round(n * 10_000) / 10_000;
	const forecast = points.map((p) => ({ at: iso(lastAt + p.step * 3600), value: round(p.value), low: round(p.low), high: round(p.high) }));
	const threshold = typeof req.threshold === "number" && Number.isFinite(req.threshold) ? req.threshold : null;
	return {
		app: req.app,
		signal: req.signal,
		method: fit.method,
		rmse: round(fit.rmse),
		history: filled.slice(-HISTORY_DAYS * 24).map((p) => ({ at: iso(p.at), value: round(p.value) })),
		forecast,
		crossing: threshold === null ? null : { threshold, etaHours: firstCrossing(points, threshold) },
		slo: slo ? sloSummary(filled.map((p) => p.value), points.map((p) => p.value), req.sloTarget as number) : null,
		cost:
			req.signal === "ai_spend"
				? { next24h: Math.round(points.slice(0, 24).reduce((a, p) => a + p.value, 0) * 100) / 100, horizon: Math.round(points.reduce((a, p) => a + p.value, 0) * 100) / 100 }
				: null,
	};
}

export type ForecastQueryInput = { app: string; signal: ForecastSignal; horizonHours: number; threshold: number | null; sloTarget: number | null };

const APP = /^[^\u0000-\u001f]{1,256}$/;

/** A forecast request from query parameters, or null when malformed. */
export function parseForecastQuery(params: URLSearchParams): ForecastQueryInput | null {
	const app = (params.get("app") ?? "").trim();
	const signal = params.get("signal") ?? "request_rate";
	const horizon = Number(params.get("horizonHours") ?? 48);
	const thresholdRaw = params.get("threshold");
	const sloRaw = params.get("sloTarget");
	const threshold = thresholdRaw === null || thresholdRaw === "" ? null : Number(thresholdRaw);
	const sloTarget = sloRaw === null || sloRaw === "" ? null : Number(sloRaw);
	if (!APP.test(app) || !isForecastSignal(signal)) return null;
	if (!Number.isInteger(horizon) || horizon < 1 || horizon > MAX_HORIZON_HOURS) return null;
	if (threshold !== null && !Number.isFinite(threshold)) return null;
	if (sloTarget !== null && (!Number.isFinite(sloTarget) || sloTarget < 50 || sloTarget >= 100)) return null;
	return { app, signal, horizonHours: horizon, threshold, sloTarget };
}
