/**
 * @jest-environment node
 *
 * SHIELD: seasonal forecasting — the hourly read (one app, one signal, the
 * tenant's own series), gap filling, the crossing, the SLO error budget, the
 * cost totals, query validation, and the forecast rule.
 */
const mockRead = jest.fn();
jest.mock("@/lib/behavior/clickhouse", () => ({ liveTenantIO: jest.fn(async () => ({ read: (...a: unknown[]) => mockRead(...a) })) }));

import { forecastSignal, hourlySeriesQuery, parseForecastQuery, sloSummary, zeroFillHours } from "@/lib/behavior/forecast";
import { parseForecastRuleParams, readForecastRule } from "@/lib/alerts/rules/forecast-rule";
import { parseRuleParams } from "@/lib/alerts/rules/types";

const NOW = Date.UTC(2026, 10, 3, 12, 0, 0);
const HOUR = 3600;
const hours = (n: number, f: (i: number) => number) => {
	const start = Math.floor(NOW / 1000 / HOUR) * HOUR - n * HOUR;
	return Array.from({ length: n }, (_, i) => ({ at: start + i * HOUR, value: f(i) }));
};

beforeEach(() => mockRead.mockReset());

it("reads one app's signal per hour, summing counts and averaging rates", () => {
	const q = hourlySeriesQuery("checkout", "request_rate", NOW - 86_400_000, NOW);
	expect(q.sql).toContain("sum(value)");
	expect(q.sql).toContain("entity = {app:String}");
	expect(q.params).toMatchObject({ app: "checkout", signal: "request_rate" });
	expect(hourlySeriesQuery("checkout", "error_rate", 0, NOW).sql).toContain("avg(value)");
});

it("fills missing hours: no traffic for counts, the last value for rates", () => {
	const from = Date.UTC(2026, 10, 3, 0, 0, 0);
	const rows = [{ at: from / 1000, value: 5 }, { at: from / 1000 + 2 * HOUR, value: 7 }];
	expect(zeroFillHours(rows, from, from + 3 * HOUR * 1000, true).map((r) => r.value)).toEqual([5, 0, 7]);
	expect(zeroFillHours(rows, from, from + 3 * HOUR * 1000, false).map((r) => r.value)).toEqual([5, 5, 7]);
});

it("measures the error budget: used share, burn rate, and when the forecast uses it up", () => {
	// 99.9% target: budget 0.1% errors. Thirty days at 0.05%: half used; the last hour at 0.2%: burning 2×.
	const history = Array.from({ length: 720 }, (_, i) => (i === 719 ? 0.002 : 0.0005));
	const safe = sloSummary(history, Array(24).fill(0.0005), 99.9);
	expect(safe.budgetUsed).toBeCloseTo(0.5, 2);
	expect(safe.burnRate).toBe(2);
	expect(safe.hoursToExhaustion).toBeNull();
	const burning = sloSummary(history, Array(48).fill(0.5), 99.9);
	expect(burning.hoursToExhaustion).toBe(1);
	expect(sloSummary(Array(720).fill(0.01), [], 99.9).hoursToExhaustion).toBe(0);
});

it("forecasts from the tenant's hourly series, with the crossing and the cost", async () => {
	mockRead.mockResolvedValueOnce(hours(24 * 14, (i) => 100 + 50 * Math.sin((2 * Math.PI * (i % 24)) / 24)));
	const read = (q: { sql: string; params: Record<string, unknown> }) => mockRead(q.sql, q.params);
	const r = await forecastSignal(read, { app: "checkout", signal: "ai_spend", horizonHours: 24, threshold: 140 }, NOW);
	expect(r.method).toBe("holt_winters");
	expect(r.forecast).toHaveLength(24);
	expect(r.crossing?.etaHours).not.toBeNull();
	expect(r.cost?.next24h).toBeGreaterThan(2000);
	expect(r.history.length).toBe(24 * 14);
});

it("validates the query", () => {
	const q = (s: string) => parseForecastQuery(new URLSearchParams(s));
	expect(q("app=checkout&signal=error_rate&horizonHours=24&sloTarget=99.9")).toEqual({ app: "checkout", signal: "error_rate", horizonHours: 24, threshold: null, sloTarget: 99.9 });
	expect(q("signal=request_rate")).toBeNull();
	expect(q("app=a&signal=rasp_events")).toBeNull();
	expect(q("app=a&horizonHours=999")).toBeNull();
	expect(q("app=a&sloTarget=100")).toBeNull();
	expect(q("app=a&threshold=abc")).toBeNull();
});

describe("forecast rules", () => {
	it("validates their parameters", () => {
		expect(parseRuleParams("forecast_breach", {})[0]).toBeTruthy(); // no app
		expect(parseForecastRuleParams({ app: "checkout", signal: "request_rate", mode: "slo", threshold: 1, sloTarget: 99.9, withinHours: 6 })[0]).toBeTruthy();
		expect(parseRuleParams("forecast_breach", { app: "checkout", withinHours: 6 })[1]).toMatchObject({ app: "checkout", signal: "request_rate", mode: "threshold", withinHours: 6 });
		expect(parseRuleParams("forecast_breach", { app: "checkout", withinHours: 500 })[0]).toBeTruthy();
	});

	it("fires when the forecast passes the threshold within the hours set", async () => {
		mockRead.mockResolvedValue(hours(24 * 3, (i) => 100 + i * 10));
		const params = { app: "checkout", signal: "request_rate", mode: "threshold", threshold: 900, sloTarget: 99.9, withinHours: 12 };
		const r = await readForecastRule({ databaseConfigId: "cfg", params }, new Date(NOW));
		expect(r.breached).toBe(true);
		expect(r.attributes).toMatchObject({ app: "checkout", signal: "request_rate", mode: "threshold", threshold: 900 });
		const far = await readForecastRule({ databaseConfigId: "cfg", params: { ...params, threshold: 1e9 } }, new Date(NOW));
		expect(far).toMatchObject({ breached: false, value: 13 });
	});
});
