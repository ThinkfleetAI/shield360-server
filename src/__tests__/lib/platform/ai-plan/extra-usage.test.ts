/**
 * @jest-environment node
 *
 * Claude extra usage as money billed: the highest month-to-date total
 * Anthropic reported for an account, never summed across the machines that
 * report it; the monthly reset; billing months; and receipts that replace the
 * reported figure rather than adding to it.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { billingMonthOf, composePlanCharges, deriveExtraUsage, type ExtraReading } from "@/lib/platform/ai-plan/extra-usage";
import type { TenantSubscription } from "@/lib/platform/collector/cost";

const ACCOUNT = "a".repeat(32);
const at = (iso: string) => new Date(iso);
const reading = (hostName: string, fetchedAt: string, used: number | null, extra: Partial<ExtraReading> = {}): ExtraReading => ({
	accountHash: ACCOUNT,
	userName: "ana",
	hostName,
	plan: "claude_max",
	fetchedAt: at(fetchedAt),
	anchorDay: null,
	used,
	currency: "USD",
	...extra,
});

const maxSeat: TenantSubscription = {
	id: "s1",
	name: "Claude Max 20x",
	vendor: "anthropic",
	plan: "Claude Max 20x",
	currency: "USD",
	seatCostMonthly: 200,
	seatsPurchased: 1,
	matchTools: ["claude-code"],
	matchPlans: ["claude_max"],
	seatUsers: new Set(["ana"]),
};

// The example: a Max 20x on two machines, $295.36 of extra usage by the 23rd.
const october = [
	reading("laptop", "2026-10-05T10:00:00Z", 50),
	reading("desktop", "2026-10-10T10:00:00Z", 120),
	// A stale cache on the laptop, sent after the desktop's newer total.
	reading("laptop", "2026-10-09T08:00:00Z", 100),
	reading("desktop", "2026-10-22T18:00:00Z", 295.36),
	reading("laptop", "2026-10-23T09:00:00Z", 295.36),
];

describe("deriveExtraUsage", () => {
	it("takes the month's highest total across machines, never their sum", () => {
		const { months, increments } = deriveExtraUsage(october);
		expect(months).toHaveLength(1);
		expect(months[0]).toMatchObject({
			amount: 295.36,
			currency: "USD",
			hosts: ["laptop", "desktop"],
			resets: 0,
		});
		expect(months[0].month.key).toBe("2026-10");
		expect(months[0].month.basis).toBe("calendar");
		// The figure is current to the latest reading that confirmed it.
		expect(months[0].asOf.toISOString()).toBe("2026-10-23T09:00:00.000Z");
		expect(increments.reduce((s, i) => s + i.amount, 0)).toBeCloseTo(295.36, 6);
	});

	it("reads a fall as the monthly reset and keeps what came before", () => {
		const { months } = deriveExtraUsage([
			reading("laptop", "2026-09-20T10:00:00Z", 30),
			reading("laptop", "2026-09-29T10:00:00Z", 80),
			reading("desktop", "2026-10-02T10:00:00Z", 10),
			reading("laptop", "2026-10-20T10:00:00Z", 40),
		]);
		expect(months.map((m) => [m.month.key, m.amount, m.resets])).toEqual([
			["2026-09", 80, 0],
			["2026-10", 40, 1],
		]);
	});

	it("does not count a total carried over a calendar month boundary twice", () => {
		// No reset seen: the 1 October reading still shows September's total.
		const { months } = deriveExtraUsage([
			reading("laptop", "2026-09-29T10:00:00Z", 80),
			reading("laptop", "2026-10-01T09:00:00Z", 80),
			reading("laptop", "2026-10-03T09:00:00Z", 95),
		]);
		expect(months.map((m) => [m.month.key, m.amount])).toEqual([
			["2026-09", 80],
			["2026-10", 15],
		]);
	});

	it("attributes to the billing month from the subscription's day when stated", () => {
		const { months } = deriveExtraUsage([reading("laptop", "2026-10-13T10:00:00Z", 60, { anchorDay: 14 }), reading("laptop", "2026-10-14T10:00:00Z", 5, { anchorDay: 14 })]);
		expect(months.map((m) => [m.month.key, m.month.basis, m.amount])).toEqual([
			["2026-09", "anchor", 60],
			["2026-10", "anchor", 5],
		]);
	});

	it("ignores readings with no amount", () => {
		expect(deriveExtraUsage([reading("laptop", "2026-10-05T10:00:00Z", null)]).months).toEqual([]);
	});
});

describe("billingMonthOf", () => {
	it("clamps an anchor past the month's end", () => {
		const month = billingMonthOf(at("2026-02-28T12:00:00Z"), 31);
		expect(month.start.toISOString()).toBe("2026-02-28T00:00:00.000Z");
		expect(month.end.toISOString()).toBe("2026-03-31T00:00:00.000Z");
		expect(billingMonthOf(at("2026-02-27T12:00:00Z"), 31).start.toISOString()).toBe("2026-01-31T00:00:00.000Z");
	});

	it("is the calendar month without an anchor", () => {
		const month = billingMonthOf(at("2026-12-31T23:59:00Z"), null);
		expect([month.key, month.end.toISOString()]).toEqual(["2026-12", "2027-01-01T00:00:00.000Z"]);
	});
});

describe("composePlanCharges", () => {
	const window = {
		start: at("2026-10-01T00:00:00Z"),
		end: at("2026-10-24T00:00:00Z"),
	};

	it("counts the reported month once, with its basis and working, on the person's subscription", () => {
		const charges = composePlanCharges({
			window,
			readings: october,
			handCharges: [],
			subscriptions: [maxSeat],
		});
		expect(charges.items).toHaveLength(1);
		const item = charges.items[0];
		expect(item).toMatchObject({
			source: "reported",
			subscriptionId: "s1",
			userName: "ana",
			amount: 295.36,
			currency: "USD",
		});
		expect(item.sourceText).toBe("Reported by Anthropic to Claude Code on laptop, as of 2026-10-23T09:00:00Z");
		expect(item.detail).toMatch(/2 machines reported the account; the highest total counts once/);
		expect(item.detail).toMatch(/calendar month/);
		expect(charges.reconciliations).toEqual([]);
	});

	it("counts only what accrued inside a narrower window", () => {
		const charges = composePlanCharges({
			window: { start: at("2026-10-11T00:00:00Z"), end: window.end },
			readings: october,
			handCharges: [],
			subscriptions: [maxSeat],
		});
		expect(charges.items.map((i) => i.amount)).toEqual([175.36]);
		expect(charges.items[0].detail).toMatch(/\$175\.36 of it accrued in this period/);
	});

	it("uses the receipt for a month that has one, and flags the difference", () => {
		const charges = composePlanCharges({
			window,
			readings: october,
			handCharges: [
				{
					id: "c1",
					subscriptionId: "s1",
					amount: 300,
					chargedAt: at("2026-10-20T00:00:00Z"),
					kind: "extra_usage",
					note: "receipt 7",
				},
			],
			subscriptions: [maxSeat],
		});
		expect(charges.items.map((i) => [i.source, i.amount])).toEqual([["receipt", 300]]);
		expect(charges.items[0].userName).toBe("ana");
		expect(charges.items[0].detail).toMatch(/Anthropic reported \$295\.36 for 2026-10; the receipt counts instead \(differs by \$4\.64\)/);
		expect(charges.reconciliations).toEqual([
			expect.objectContaining({
				subscriptionId: "s1",
				month: "2026-10",
				receipt: 300,
				reported: 295.36,
				difference: 4.64,
				hosts: ["laptop", "desktop"],
			}),
		]);
	});

	it("leaves a receipt in another month, or of another kind, beside the reported figure", () => {
		const charges = composePlanCharges({
			window,
			readings: october,
			handCharges: [
				{
					id: "c0",
					subscriptionId: "s1",
					amount: 80,
					chargedAt: at("2026-09-28T00:00:00Z"),
					kind: "extra_usage",
					note: "",
				},
				{
					id: "c2",
					subscriptionId: "s1",
					amount: 15,
					chargedAt: at("2026-10-02T00:00:00Z"),
					kind: "other",
					note: "",
				},
			],
			subscriptions: [maxSeat],
		});
		expect(charges.items.map((i) => [i.source, i.amount])).toEqual([
			["receipt", 15],
			["reported", 295.36],
		]);
	});

	it("counts reported extra usage on an account with no subscription on file", () => {
		const charges = composePlanCharges({
			window,
			readings: october,
			handCharges: [],
			subscriptions: [],
		});
		expect(charges.items).toEqual([
			expect.objectContaining({
				source: "reported",
				subscriptionId: null,
				amount: 295.36,
			}),
		]);
		expect(charges.items[0].detail).toMatch(/No subscription on file covers this account/);
	});

	it("leaves Team and Enterprise extra usage out of spend, saying why", () => {
		const charges = composePlanCharges({
			window,
			readings: october.map((r) => ({ ...r, plan: "claude_team" })),
			handCharges: [],
			subscriptions: [],
		});
		expect(charges.items).toEqual([]);
		expect(charges.excluded).toEqual([
			expect.objectContaining({
				amount: 295.36,
				reason: expect.stringMatching(/organization's Anthropic invoice/),
			}),
		]);
	});

	it("keeps two accounts apart", () => {
		const other = october.map((r) => ({
			...r,
			accountHash: "b".repeat(32),
			userName: "bo",
			used: r.used === null ? null : r.used / 2,
		}));
		const charges = composePlanCharges({
			window,
			readings: [...october, ...other],
			handCharges: [],
			subscriptions: [maxSeat],
		});
		expect(charges.items.map((i) => [i.userName, i.amount]).sort()).toEqual([
			["ana", 295.36],
			["bo", 147.68],
		]);
	});
});
