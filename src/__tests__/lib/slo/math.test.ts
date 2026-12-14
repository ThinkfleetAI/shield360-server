/**
 * @jest-environment node
 *
 * SHIELD: service level objectives — the error-budget and burn-rate math
 * against worked examples (Google SRE workbook, ch. 5), the tiers' windows for
 * 7-, 28- and 30-day SLOs, the firing boundaries, the query builders (every
 * chosen value bound, every read bounded by time and LIMIT), input validation
 * and OpenSLO import/export.
 */
import {
	BURN_TIERS,
	budgetRemaining,
	budgetSpentBeforeFiring,
	burnRate,
	errorBudget,
	errorRatio,
	evaluateTiers,
	shareUnderThreshold,
	sloStatus,
	suggestTarget,
	tierWindows,
	windowsToRead,
} from "@/lib/slo/math";
import { FILL_MAX_MS, MAX_HOURS, RECENT_MAX_MS, buildHoursQuery, buildSuggestRollupQuery, buildWindowsQuery } from "@/lib/slo/sql";
import { parseSloInput } from "@/lib/slo/shared";
import { fromOpenSlo, toOpenSlo } from "@/lib/slo/openslo";
import { parseRuleParams, RULE_TYPE_DEFINITIONS } from "@/lib/alerts/rules/types";
import { alertKinds } from "@/lib/alerts/kinds";
import getMessage from "@/constants/messages";

const close = (a: number | null, b: number) => expect(a).toBeCloseTo(b, 9);

describe("error budget and burn rate", () => {
	it("follows the workbook's worked example for a 99.9% SLO", () => {
		close(errorBudget(99.9), 0.001);
		// 1 bad request in 1,000 spends the budget exactly over the window.
		close(errorRatio({ good: 999, total: 1000 }), 0.001);
		close(burnRate({ good: 999, total: 1000 }, 99.9), 1);
		// 1.44% errors is a 14.4x burn: 2% of a 30-day budget in an hour.
		close(burnRate({ good: 9856, total: 10_000 }, 99.9), 14.4);
		close(budgetSpentBeforeFiring(14.4, 60, 30), 0.02);
		close(budgetSpentBeforeFiring(6, 360, 30), 0.05);
		close(budgetSpentBeforeFiring(1, 3 * 1440, 30), 0.1);
		// On a 28-day window, as pyrra and Dash0 default to, the same tiers spend a little more.
		close(budgetSpentBeforeFiring(14.4, 60, 28), (14.4 * 60) / (28 * 1440));
	});

	it("computes the budget left, overspent below zero, and nothing with no events", () => {
		close(budgetRemaining({ good: 9995, total: 10_000 }, 99.9), 0.5);
		close(budgetRemaining({ good: 10_000, total: 10_000 }, 99.9), 1);
		close(budgetRemaining({ good: 9990, total: 10_000 }, 99.9), 0);
		close(budgetRemaining({ good: 9980, total: 10_000 }, 99.9), -1);
		expect(budgetRemaining({ good: 0, total: 0 }, 99.9)).toBeNull();
		expect(burnRate({ good: 0, total: 0 }, 99.9)).toBeNull();
		// More good than total (a late read) never reads as negative errors.
		close(errorRatio({ good: 12, total: 10 }), 0);
	});

	it("scales the tiers' windows with the SLO window, anchored on 28 days", () => {
		expect(tierWindows(28).map((t) => [t.longMinutes, t.shortMinutes])).toEqual([
			[60, 5],
			[360, 30],
			[4320, 360],
		]);
		expect(tierWindows(7).map((t) => [t.longMinutes, t.shortMinutes])).toEqual([
			[15, 1],
			[90, 8],
			[1080, 90],
		]);
		expect(tierWindows(30).map((t) => [t.longMinutes, t.shortMinutes])).toEqual([
			[64, 5],
			[386, 32],
			[4629, 386],
		]);
		expect(BURN_TIERS.map((t) => t.factor)).toEqual([14.4, 6, 1]);
		expect(windowsToRead(28)).toEqual([5, 30, 60, 360, 4320]);
	});

	it("fires a tier only when both windows burn faster than its factor", () => {
		const counts = (long: number, short: number) =>
			new Map([
				[60, { good: 10_000 - long * 10, total: 10_000 }],
				[5, { good: 10_000 - short * 10, total: 10_000 }],
			]);
		// 15x on both: page fires.
		expect(evaluateTiers(counts(15, 15), 99.9, 28)[0]).toMatchObject({ id: "page_fast", firing: true });
		// Exactly 14.4x is not over the factor.
		expect(evaluateTiers(counts(14.4, 14.4), 99.9, 28)[0].firing).toBe(false);
		// A spike that stopped: the long window is hot, the short one recovered.
		expect(evaluateTiers(counts(20, 2), 99.9, 28)[0].firing).toBe(false);
		// Just starting: the short window is hot, the long one not yet.
		expect(evaluateTiers(counts(3, 40), 99.9, 28)[0].firing).toBe(false);
		// A window with no events never fires.
		expect(evaluateTiers(new Map([[60, { good: 0, total: 100 }]]), 99.9, 28)[0].firing).toBe(false);
	});

	it("says healthy, at risk, breached or no data", () => {
		const tiers = evaluateTiers(new Map(), 99.9, 28);
		expect(sloStatus(null, tiers)).toBe("no_data");
		expect(sloStatus(0, tiers)).toBe("breached");
		expect(sloStatus(-0.5, tiers)).toBe("breached");
		expect(sloStatus(0.2, tiers)).toBe("at_risk");
		expect(sloStatus(0.8, tiers)).toBe("healthy");
		expect(sloStatus(0.8, [{ ...tiers[0], firing: true }, ...tiers.slice(1)])).toBe("at_risk");
	});

	it("suggests a target the app already meets", () => {
		expect(suggestTarget(0.99934)).toBe(99.9);
		expect(suggestTarget(0.99995)).toBe(99.99);
		expect(suggestTarget(0.995)).toBe(99.5);
		expect(suggestTarget(0.85)).toBeNull();
		expect(suggestTarget(null)).toBeNull();
		expect(shareUnderThreshold([0.5, 0.9, 0.95, 0.99], [80, 300, 450, 900], 500)).toBe(0.95);
		expect(shareUnderThreshold([0.5, 0.9, 0.95, 0.99], [800, 900, 950, 990], 500)).toBe(0);
		expect(shareUnderThreshold([0.5, 0.9], [null, null], 500)).toBeNull();
	});
});

describe("query builders", () => {
	const spec = { service: "pay'); DROP TABLE x; --", indicator: "availability" as const, latencyThresholdMs: null };
	const NOW = Date.UTC(2026, 10, 9, 12, 30);

	it("binds the service and every time, and bounds the windows read", () => {
		const q = buildWindowsQuery("__TRACES__", spec, NOW, [5 * 60_000, 60 * 60_000, 48 * 3_600_000]);
		expect(q.sql).not.toContain("DROP TABLE");
		expect(Object.values(q.params)).toContain(spec.service);
		expect(q.sql).toMatch(/ServiceName = \{p\d+:String\}/);
		expect(q.sql).toMatch(/Timestamp >= fromUnixTimestamp64Milli\(\{p\d+:Int64\}\)/);
		expect(q.sql).toMatch(/Timestamp <= fromUnixTimestamp64Milli\(\{p\d+:Int64\}\)/);
		expect(q.sql).toContain("LIMIT 1");
		expect(q.sql).toContain("SpanKind IN ('Server', 'SPAN_KIND_SERVER') OR ParentSpanId = ''");
		const times = Object.values(q.params).filter((v): v is number => typeof v === "number");
		// The 48-hour window is cut to the recent maximum.
		expect(Math.min(...times)).toBe(NOW - RECENT_MAX_MS);
		expect(Math.max(...times)).toBe(NOW);
		expect(q.sql).toMatch(/http\.response\.status_code'\]\) >= 500/);
		expect(() => buildWindowsQuery("__TRACES__", spec, NOW, [])).toThrow();
	});

	it("reads hours a week at most, aligned to the hour, LIMITed", () => {
		const q = buildHoursQuery("__TRACES__", spec, NOW - 30 * 86_400_000, NOW);
		const times = Object.values(q.params).filter((v): v is number => typeof v === "number");
		expect(Math.max(...times) - Math.min(...times)).toBe(FILL_MAX_MS);
		expect(Math.min(...times) % 3_600_000).toBe(0);
		expect(q.sql).toContain(`LIMIT ${MAX_HOURS}`);
		expect(q.sql).toMatch(/Timestamp < fromUnixTimestamp64Milli/);
		expect(() => buildHoursQuery("__TRACES__", spec, NOW, NOW)).toThrow();
	});

	it("counts a latency SLO's good requests by a bound threshold in nanoseconds", () => {
		const q = buildHoursQuery("__TRACES__", { service: "pay", indicator: "latency", latencyThresholdMs: 250 }, NOW - 3_600_000 * 2, NOW);
		expect(q.sql).toMatch(/toUInt64\(Duration\) <= \{p\d+:UInt64\}/);
		expect(Object.values(q.params)).toContain(250_000_000);
		expect(q.sql).not.toContain("250000000");
	});

	it("reads the suggestion from the rollup over 28 days, bound and LIMITed", () => {
		const q = buildSuggestRollupQuery("__ROLLUP__", "pay", NOW);
		expect(q.sql).toContain("FROM __ROLLUP__");
		expect(q.sql).toContain("is_coding_agent = 0");
		expect(q.sql).toContain("LIMIT 1");
		const [since, until] = Object.values(q.params).filter((v): v is number => typeof v === "number");
		expect(until - since).toBe(28 * 86_400);
		expect(Object.values(q.params)).toContain("pay");
	});
});

describe("validation", () => {
	const ok = { name: "Checkout", service: "checkout", indicator: "availability", target: 99.9 };
	it("accepts a good SLO and defaults the window to 28 days", () => {
		expect(parseSloInput(ok)).toEqual([null, expect.objectContaining({ windowDays: 28, target: 99.9, latencyThresholdMs: null, uptimeMonitorId: null })]);
		expect(parseSloInput({ ...ok, target: "99.95", windowDays: 7 })[1]).toMatchObject({ target: 99.95, windowDays: 7 });
	});
	it("refuses a bad target, window, threshold, indicator or monitor", () => {
		const m = getMessage();
		for (const target of [100, 49, 99.9999, "x", null]) expect(parseSloInput({ ...ok, target })[0]).toBe(m.SLO_INVALID_TARGET(50, 99.999));
		for (const windowDays of [1, 14, 31, "28d"]) expect(parseSloInput({ ...ok, windowDays })[0]).toBe(m.SLO_INVALID_WINDOW("7, 28, 30"));
		for (const latencyThresholdMs of [0, 1.5, 600_001, undefined]) expect(parseSloInput({ ...ok, indicator: "latency", latencyThresholdMs })[0]).toBe(m.SLO_INVALID_THRESHOLD(1, 600_000));
		expect(parseSloInput({ ...ok, indicator: "errors" })[0]).toBe(m.SLO_INVALID_INDICATOR);
		expect(parseSloInput({ ...ok, indicator: "uptime", uptimeMonitorId: "../x" })[0]).toBe(m.SLO_INVALID_MONITOR);
		expect(parseSloInput({ ...ok, service: "a\nb" })[0]).toBe(m.SLO_INVALID_SERVICE);
		expect(parseSloInput([])[0]).toBe(m.SLO_INVALID_BODY);
	});
	it("registers the burn-rate rule type and its kind", () => {
		expect(RULE_TYPE_DEFINITIONS.slo_burn_rate).toMatchObject({ kind: "slo.burn_rate", cadence: "schedule", everyMinutes: 5 });
		expect(alertKinds().some((k) => k.kind === "slo.burn_rate")).toBe(true);
		expect(parseRuleParams("slo_burn_rate", { sloId: "slo_1" })).toEqual([null, { sloId: "slo_1", alertOn: ["page", "ticket"] }]);
		expect(parseRuleParams("slo_burn_rate", { sloId: "slo_1", alertOn: ["ticket", "ticket"] })[1]).toEqual({ sloId: "slo_1", alertOn: ["ticket"] });
		expect(parseRuleParams("slo_burn_rate", { sloId: "" })[0]).toBeTruthy();
		expect(parseRuleParams("slo_burn_rate", { sloId: "slo_1", alertOn: [] })[0]).toBeTruthy();
		expect(parseRuleParams("slo_burn_rate", { sloId: "slo_1", alertOn: ["sms"] })[0]).toBeTruthy();
	});
});

describe("OpenSLO", () => {
	const slo = { id: "slo_1", name: "Checkout latency", description: "Fast checkout", service: "checkout", indicator: "latency" as const, latencyThresholdMs: 300, uptimeMonitorId: null, target: 99.5, windowDays: 28 as const };

	it("round-trips an SLO", () => {
		const yaml = toOpenSlo(slo);
		expect(yaml).toContain("apiVersion: openslo/v1");
		expect(yaml).toContain("duration: 28d");
		expect(yaml).toContain("target: 0.995");
		const [err, input] = fromOpenSlo(yaml);
		expect(err).toBeNull();
		const { id, ...rest } = slo;
		expect(input).toEqual(rest);
	});

	it("refuses documents it cannot honor, saying what was wrong", () => {
		const good = toOpenSlo({ ...slo, indicator: "availability", latencyThresholdMs: null });
		const cases: [string, string][] = [
			[good.replace("openslo/v1", "openslo/v2alpha"), "apiVersion"],
			[good.replace("kind: SLO", "kind: SLI"), "kind"],
			[good.replace("duration: 28d", "duration: 14d"), "spec.timeWindow"],
			[good.replace("isRolling: true", "isRolling: false"), "spec.timeWindow"],
			[good.replace("budgetingMethod: Occurrences", "budgetingMethod: Timeslices"), "spec.budgetingMethod"],
			[good.replace("target: 0.995", "target: 1.2"), "target"],
			[good.replace(/type: Shield360/g, "type: Prometheus"), "metricSource"],
			[good + "---\n" + good, "exactly one"],
			["a: &x [1]\nb: *x\n", "YAML"],
			["apiVersion: openslo/v1\napiVersion: openslo/v1\n", "YAML"],
			["", "empty"],
			["- just\n- a list\n", "YAML"],
		];
		for (const [doc, why] of cases) {
			const [err, input] = fromOpenSlo(doc);
			expect([why, input]).toEqual([why, null]);
			expect(err).toContain(why);
		}
		expect(fromOpenSlo("x: " + "a".repeat(70 * 1024))[0]).toContain("KB");
	});
});
