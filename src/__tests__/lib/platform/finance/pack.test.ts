// SHIELD: the CFO pack says what the Finance page says: the sum, each part's
// line items, what was left out and why, and whether it all reconciles.
import { financePackCsv, financePackModel } from "@/lib/platform/finance/pack";
import type { FinanceLedger } from "@/lib/platform/finance/ledger";

const ledger = {
	window: { start: "2026-09-01T00:00:00.000Z", end: "2026-10-01T00:00:00.000Z", zone: "UTC" },
	currency: "USD",
	otherCurrencies: ["EUR"],
	total: 715,
	previousTotal: 600,
	estimated: 15,
	billedShare: 0.979,
	parts: [
		{ key: "seats", amount: 600, basis: "contract", lines: [{ label: "Engineering", amount: 600, detail: "3 seats × $200.00 a month × 1.00 months", source: "Subscription on file" }], href: "/costs" },
		{ key: "api", amount: 100, basis: "invoice", lines: [], href: "/costs" },
		{ key: "estimated", amount: 15, basis: "estimate", lines: [{ label: "google: endpoint usage", amount: 15, detail: "tokens × price", source: "Shield360 price table" }], href: "/costs" },
	],
	excluded: [{ key: "plan-covered", label: "Plan usage at API rates", amount: 900, reason: "Covered by seats on file." }],
	planValue: { covered: 900, untracked: 0, seatCost: 600 },
	waste: { unassignedSeatCost: 200, idleSeats: 0, idleSeatMonthlyCost: 0 },
	byVendor: [{ key: "anthropic", label: "anthropic", amount: 700, estimated: 0 }, { key: "google", label: "google", amount: 15, estimated: 15 }],
	byDepartment: [{ key: "Platform", label: "Platform", amount: 415, estimated: 0 }],
	byPerson: [],
	byKey: [],
	byApplication: [],
		byCustomer: [],
	unattributed: 300,
	freshness: { lastBillDay: "2026-09-30", unpricedResponses: 0, unpricedModels: [] },
	checks: { partsSumToTotal: true, vendorsSumToTotal: true, peopleSumToTotal: true, seatsMatchReport: false, applicationsMatchUsage: true, customersMatchApplications: true },
} as FinanceLedger;

describe("the CFO pack", () => {
	const model = financePackModel(ledger, "Acme / production (db-1)", new Date("2026-10-02T00:00:00Z"));

	it("opens with the sum in words and its parts", () => {
		const composition = model.sections.find((s) => s.id === "composition")!;
		expect(composition.summary).toBe("Seats $600.00 + API billed by vendors $100.00 + Usage priced for unbilled vendors $15.00 = $715.00");
		expect(composition.table!.rows.map((r) => r[0])).toEqual(["Seats", "API billed by vendors", "Usage priced for unbilled vendors"]);
	});

	it("says when something does not reconcile, rather than hiding it", () => {
		expect(model.sections.find((s) => s.id === "composition")!.footnote).toContain("the seat lines");
	});

	it("carries every line item, what was left out, and how current it is", () => {
		expect(model.sections.map((s) => s.id)).toEqual(["composition", "lines-seats", "lines-estimated", "vendors", "departments", "excluded", "freshness"]);
		expect(model.sections.find((s) => s.id === "excluded")!.table!.rows[0]).toEqual(["Plan usage at API rates", "$900.00", "Covered by seats on file."]);
		expect(model.sections.find((s) => s.id === "freshness")!.list).toEqual(expect.arrayContaining([expect.stringContaining("2026-09-30"), expect.stringContaining("EUR")]));
		expect(model.sections.find((s) => s.id === "departments")!.table!.rows).toContainEqual(["Not carried by any department", "$300.00"]);
	});

	it("writes the same figures as CSV", () => {
		const csv = financePackCsv(ledger);
		expect(csv).toContain("AI spend,715,USD");
		expect(csv).toContain(",,Engineering,3 seats × $200.00 a month × 1.00 months,Subscription on file,600");
		expect(csv).toContain("Plan usage at API rates,900,Covered by seats on file.");
		expect(csv).toContain("Not carried by any department,300");
	});
});
