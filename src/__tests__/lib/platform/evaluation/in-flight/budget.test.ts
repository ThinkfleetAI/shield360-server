/**
 * @jest-environment node
 *
 * SHIELD: in-flight evaluation — the daily budget is checked before a judge is
 * called; caps are read from the configuration's meta.
 */
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn() }));

import { InFlightBudget, parseInFlightCaps, resolveInFlightCaps, DEFAULT_IN_FLIGHT_CAPS } from "@/lib/platform/evaluation/in-flight/budget";
import { dataCollector } from "@/lib/platform/common";

const caps = { perMinute: 60, dailyCalls: 3, dailyCostUsd: 0.5 };

it("refuses once today's calls or cost are spent", async () => {
	const read = jest.fn().mockResolvedValue({ calls: 2, costUsd: 0.1 });
	const budget = new InFlightBudget(read, () => Date.UTC(2026, 9, 1, 12));
	expect(await budget.allowance("t1", caps)).toEqual({ ok: true });
	budget.note("t1", 0.01);
	expect(await budget.allowance("t1", caps)).toEqual({ ok: false, reason: "daily_calls" });
	expect(read).toHaveBeenCalledTimes(1); // read at most once a minute

	const pricey = new InFlightBudget(jest.fn().mockResolvedValue({ calls: 0, costUsd: 0.6 }));
	expect(await pricey.allowance("t1", caps)).toEqual({ ok: false, reason: "daily_cost" });
	expect(await pricey.allowance("t1", { ...caps, dailyCostUsd: 0 })).toEqual({ ok: true }); // 0: no cost cap
});

it("reads today's in-flight spend from stored evaluations, per environment", async () => {
	(dataCollector as jest.Mock).mockResolvedValue({ data: [{ calls: "4", cost: 0.25 }] });
	const budget = new InFlightBudget(undefined, () => Date.UTC(2026, 9, 1, 12));
	expect(await budget.allowance("db-1", { ...caps, dailyCalls: 4 })).toEqual({ ok: false, reason: "daily_calls" });
	const [params, kind, tenant] = (dataCollector as jest.Mock).mock.calls[0];
	expect(kind).toBe("query");
	expect(tenant).toBe("db-1");
	expect(params.query).toContain("meta['source'] = 'in_flight'");
	expect(params.query).toContain("2026-10-01 00:00:00");
});

it("keeps counting locally when the spend cannot be read", async () => {
	const budget = new InFlightBudget(jest.fn().mockRejectedValue(new Error("down")));
	expect(await budget.allowance("t1", caps)).toEqual({ ok: true });
});

it("parses caps from meta, defaulting what is absent and flagging what is invalid", () => {
	expect(resolveInFlightCaps({})).toEqual(DEFAULT_IN_FLIGHT_CAPS);
	expect(parseInFlightCaps({ inFlightPerMinute: "10", inFlightDailyLimit: 5_000_000, inFlightDailyCostUsd: 2 })).toEqual({ perMinute: 10, dailyCalls: 1_000_000, dailyCostUsd: 2 });
	expect(Number.isNaN(parseInFlightCaps({ inFlightPerMinute: -1 }).perMinute)).toBe(true);
	expect(resolveInFlightCaps({ inFlightPerMinute: "abc" }).perMinute).toBe(DEFAULT_IN_FLIGHT_CAPS.perMinute);
});
