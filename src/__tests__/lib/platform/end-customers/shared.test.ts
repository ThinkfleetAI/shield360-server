/**
 * @jest-environment node
 */
// SHIELD: cost per end customer — the browser-safe helpers: revenue CSV
// import (any bad row refuses the whole import), the CSV export (formula
// cells neutralised), month shares and the push quantities.

import { amountOf, customersCsv, monthOf, monthShares, parseRevenueCsv, quantityIn, revenueInWindow, type CustomerCostReport } from "@/lib/platform/end-customers/shared";

describe("revenue CSV import", () => {
	it("reads customer, month, amount and an optional currency, in any column order", () => {
		const parsed = parseRevenueCsv("﻿month,Amount,customer\r\n2026-10,\"1,200.50\",acme\n2026-09,99,\"glo,bex\"\n");
		expect(parsed).toEqual({
			ok: true,
			rows: [
				{ customerId: "acme", month: "2026-10", amount: 1200.5, currency: "USD" },
				{ customerId: "glo,bex", month: "2026-09", amount: 99, currency: "USD" },
			],
		});
		expect(parseRevenueCsv("customer,month,amount,currency\nacme,2026-10,5,eur")).toEqual({ ok: true, rows: [{ customerId: "acme", month: "2026-10", amount: 5, currency: "EUR" }] });
	});

	it("refuses the whole import on one bad row and names the line", () => {
		expect(parseRevenueCsv("customer,month,amount\nacme,2026-10,5\nbad,2026-13,5")).toEqual({ ok: false, line: 3, problem: "month" });
		expect(parseRevenueCsv("customer,month,amount\nacme,2026-10,-5")).toEqual({ ok: false, line: 2, problem: "amount" });
		expect(parseRevenueCsv("customer,month,amount,currency\nacme,2026-10,5,dollars")).toEqual({ ok: false, line: 2, problem: "currency" });
		expect(parseRevenueCsv("name,month,amount\nacme,2026-10,5")).toEqual({ ok: false, line: 1, problem: "header" });
		expect(parseRevenueCsv("")).toEqual({ ok: false, line: 1, problem: "header" });
	});

	it("caps the rows of one import", () => {
		const rows = Array.from({ length: 5001 }, (_, i) => `c${i},2026-10,1`).join("\n");
		expect(parseRevenueCsv(`customer,month,amount\n${rows}`)).toEqual(expect.objectContaining({ ok: false, problem: "size" }));
	});
});

describe("helpers", () => {
	it("validates months and amounts", () => {
		expect(monthOf("2026-10")).toBe("2026-10");
		expect(monthOf("2026-1")).toBeNull();
		expect(monthOf("1999-01")).toBeNull();
		expect(amountOf("$1,000")).toBe(1000);
		expect(amountOf(1e10)).toBeNull();
		expect(amountOf("abc")).toBeNull();
	});

	it("weights each month by the share of it a window covers", () => {
		const shares = monthShares({ start: new Date("2026-09-16T00:00:00Z"), end: new Date("2026-10-16T12:00:00Z") });
		expect(shares.map((s) => s.month)).toEqual(["2026-09", "2026-10"]);
		expect(shares[0].share).toBeCloseTo(15 / 30, 6);
		expect(shares[1].share).toBeCloseTo(15.5 / 31, 6);
		const revenue = revenueInWindow([{ customerId: "a", month: "2026-09", amount: 300, currency: "USD", source: "manual" }], { start: new Date("2026-09-16T00:00:00Z"), end: new Date("2026-10-01T00:00:00Z") });
		expect(revenue.get("a")).toEqual({ amount: 150, currency: "USD", sources: ["manual"] });
	});

	it("pushes tokens, calls or cost", () => {
		const usage = { amount: 0.1234567, calls: 3, tokens: 900 };
		expect([quantityIn("tokens", usage), quantityIn("calls", usage), quantityIn("cost", usage)]).toEqual([900, 3, 0.123457]);
	});

	it("exports the table as CSV with formula cells neutralised", () => {
		const report = {
			customers: [{ customer: "=HYPERLINK(\"x\")", name: "Acme, Inc", amount: 1, counted: 1, inBill: 0, previous: 0, calls: 1, tokens: 10, topModel: null, revenue: null, revenueSources: [], margin: null, costShare: null, flagged: false }],
			untagged: { customer: "", name: null, amount: 2, counted: 2, inBill: 0, previous: 0, calls: 1, tokens: 1, topModel: "m", revenue: null, revenueSources: [], margin: null, costShare: null, flagged: false },
		} as unknown as CustomerCostReport;
		const csv = customersCsv(report, "Untagged calls");
		const lines = csv.trim().split("\n");
		expect(lines[0]).toContain("ai_cost_usd_estimate");
		expect(lines[1].startsWith("\"'=HYPERLINK(\"\"x\"\")\",\"Acme, Inc\"")).toBe(true);
		expect(lines[2].startsWith("Untagged calls,")).toBe(true);
	});
});
