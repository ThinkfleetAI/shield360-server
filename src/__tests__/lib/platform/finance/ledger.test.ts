/**
 * @jest-environment node
 *
 * The cost ledger: the shared total, every part's line items, what was left
 * out and why, and splits that add back up to the total.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { composeLedger, seatLines } from "@/lib/platform/finance/ledger";
import type { SpendReport } from "@/lib/platform/collector/spend-report";
import type { AiCostReport } from "@/lib/platform/spend/ai-cost";
import type { TenantSubscription } from "@/lib/platform/collector/cost";

// Exactly one 30-day month, so seat amounts are the monthly price.
const window = { start: new Date("2026-09-01T00:00:00Z"), end: new Date("2026-10-01T00:00:00Z") };

const subscriptions: TenantSubscription[] = [
	{ id: "s1", name: "Engineering Claude", vendor: "anthropic", plan: "Claude Max 20x", currency: "USD", seatCostMonthly: 200, seatsPurchased: 3, matchTools: [], matchPlans: [], seatUsers: new Set(["ana", "bo"]) },
];

const row = (key: string, withSubscriptions: number, chargedCost = 0) => ({
	key, responses: 1, tokens: 1, chargedCost, coveredValue: 0, untrackedValue: 0, seatCost: withSubscriptions - chargedCost, withSubscriptions, withoutSubscriptions: 0, unpricedResponses: 0,
});

const report = {
	totals: {
		billed: 0, withSubscriptions: 0, withoutSubscriptions: 0, savings: 0, subscriptionSavings: 0,
		seatCost: 650, unassignedSeatCost: 200, chargeCost: 50, chargedByVendor: { anthropic: 30, google: 12 }, chargedCost: 42,
		coveredValue: 900, untrackedValue: 80, apiEquivalent: 0, responses: 10, tokens: 10, unpricedResponses: 3,
	},
	byPerson: { rows: [row("ana", 230, 30), row("bo", 212, 12)], distinct: 2 },
	byDepartment: { rows: [row("Platform", 442, 42)], distinct: 1 },
	unpriced: [{ model: "mystery-1" }],
} as unknown as SpendReport;

const aiCost = {
	total: 650 + 40 + 12 + 25,
	subscriptions: 650,
	apiBilled: 40,
	estimated: 12,
	cloudAi: 25,
	basis: "billed",
	apiConnected: true,
	cloudConnected: true,
	cloudDaily: [{ day: "2026-09-30", amount: 25 }],
	cloudAiLines: [{ source: "aws_costs", item: "SageMaker", amount: 25 }],
	cloudBilledElsewhere: [{ source: "aws_costs", item: "Amazon Bedrock", amount: 9 }],
	apiBySource: [{ source: "anthropic_costs", amount: 40 }],
	usageByVendor: [
		{ vendor: "anthropic", endpoints: 30, apps: 0, billed: true },
		{ vendor: "google", endpoints: 12, apps: 0, billed: false },
	],
} as unknown as AiCostReport;

const ledger = composeLedger({
	window,
	zone: "UTC",
	report,
	aiCost,
	previousTotal: 600,
	subscriptions,
	charges: [{ label: "Engineering Claude: extra usage", amount: 50, detail: "Charged 2026-09-14", source: "receipt" }],
	idle: { seats: 1, monthlyCost: 200 },
	lastBillDay: "2026-09-30",
});

describe("the cost ledger", () => {
	it("is the shared total, with each part and its basis", () => {
		expect(ledger.total).toBe(727);
		expect(ledger.parts.map((p) => [p.key, p.amount, p.basis])).toEqual([
			["seats", 600, "contract"],
			["charges", 50, "receipt"],
			["api", 40, "invoice"],
			["cloud", 25, "invoice"],
			["estimated", 12, "estimate"],
		]);
		expect(ledger.estimated).toBe(12);
		expect(ledger.previousTotal).toBe(600);
	});

	it("reconciles: parts, vendors and people all add up to the total", () => {
		expect(ledger.checks).toEqual({ partsSumToTotal: true, vendorsSumToTotal: true, peopleSumToTotal: true, seatsMatchReport: true, applicationsMatchUsage: true, customersMatchApplications: true });
		// Platform carries 442; unassigned seats, the charge and the bills are no one's.
		expect(ledger.unattributed).toBe(285);
	});

	it("shows its working down to the records", () => {
		const seats = ledger.parts.find((p) => p.key === "seats")!;
		expect(seats.lines).toEqual([
			expect.objectContaining({ label: "Engineering Claude (Claude Max 20x)", amount: 600, detail: "3 seats (2 held, the rest bought and unassigned) × $200.00 a month × 1.00 months" }),
		]);
		const estimate = ledger.parts.find((p) => p.key === "estimated")!;
		expect(estimate.lines).toEqual([expect.objectContaining({ label: "google: endpoint usage", amount: 12 })]);
	});

	it("says what it left out and why", () => {
		const keys = Object.fromEntries(ledger.excluded.map((e) => [e.key, e]));
		expect(keys["in-bill:anthropic"]).toMatchObject({ amount: 30, reason: expect.stringContaining("connected bill") });
		expect(keys["cloud:aws_costs:Amazon Bedrock"]).toMatchObject({ amount: 9 });
		expect(keys["plan-covered"]).toMatchObject({ amount: 900 });
		expect(keys["plan-untracked"]).toMatchObject({ amount: 80 });
	});

	it("says how much is backed by a bill, a receipt or a contract", () => {
		expect(ledger.billedShare).toBe(Math.round(((727 - 12) / 727) * 1000) / 1000);
		expect(ledger.freshness).toEqual({ lastBillDay: "2026-09-30", unpricedResponses: 3, unpricedModels: ["mystery-1"] });
		expect(ledger.waste).toEqual({ unassignedSeatCost: 200, idleSeats: 1, idleSeatMonthlyCost: 200 });
	});
});

it("prices a subscription's seats as the larger of seats bought and seats held", () => {
	const lines = seatLines([{ ...subscriptions[0], seatsPurchased: 1 }], window);
	expect(lines[0].amount).toBe(400);
});

// SHIELD: a past period is priced with the seats held then, not today's.
describe("seats over time", () => {
	const sept = { start: new Date("2026-09-01T00:00:00Z"), end: new Date("2026-10-01T00:00:00Z") };
	const base = { ...subscriptions[0], seatsPurchased: 0 };

	it("charges a seat only for the part of the period it was held", () => {
		const [line] = seatLines([{ ...base, seatUsers: new Set(["ana"]), seatHistory: [{ user: "ana", from: new Date("2026-09-16T00:00:00Z"), to: null }] }], sept);
		expect(line.amount).toBe(100);
	});

	it("still charges a seat released during the period, for the time it was held", () => {
		const [line] = seatLines([{ ...base, seatUsers: new Set(), seatHistory: [{ user: "bo", from: new Date("2026-08-01T00:00:00Z"), to: new Date("2026-09-16T00:00:00Z") }] }], sept);
		expect(line.amount).toBe(100);
	});

	it("does not charge a seat assigned after the period ended", () => {
		const lines = seatLines([{ ...base, seatUsers: new Set(["cy"]), seatHistory: [{ user: "cy", from: new Date("2026-10-05T00:00:00Z"), to: null }] }], sept);
		expect(lines).toEqual([]);
	});

	it("charges purchased seats nobody held as unassigned", () => {
		const [line] = seatLines([{ ...base, seatsPurchased: 2, seatUsers: new Set(["ana"]), seatHistory: [{ user: "ana", from: new Date("2026-09-16T00:00:00Z"), to: null }] }], sept);
		// Two seats bought all month: 400. Ana held one for half of it; the rest was unassigned.
		expect(line.amount).toBe(400);
	});
});

// SHIELD: cost per end customer — the apps' usage split by the customer each call was tagged with.
describe("the ledger by customer", () => {
	const withCustomers = (customers: AiCostReport["usageByCustomer"]) =>
		composeLedger({
			window,
			zone: "UTC",
			report,
			aiCost: {
				...aiCost,
				usageByVendor: [{ vendor: "openai", endpoints: 0, apps: 10, billed: false }],
				usageByApplication: [{ app: "bot", amount: 10, counted: 10, calls: 5, tokens: 500 }],
				usageByCustomer: customers,
			} as AiCostReport,
			previousTotal: null,
			subscriptions,
			charges: [],
			idle: { seats: 0, monthlyCost: 0 },
			lastBillDay: null,
		});

	it("names untagged calls and the long tail, and checks the customers add up to the apps", () => {
		const ledger = withCustomers([
			{ customer: "acme", amount: 6, counted: 6, calls: 3, tokens: 300 },
			{ customer: "", amount: 1, counted: 1, calls: 1, tokens: 100 },
			{ customer: "", other: true, amount: 3, counted: 3, calls: 1, tokens: 100 },
		]);
		expect(ledger.byCustomer).toEqual([
			{ key: "acme", label: "acme", amount: 6, estimated: 6 },
			{ key: "untagged", label: "untagged", amount: 1, estimated: 1 },
			{ key: "other", label: "other", amount: 3, estimated: 3 },
		]);
		expect(ledger.checks.customersMatchApplications).toBe(true);
	});

	it("fails the check when the customers do not add up to the apps", () => {
		expect(withCustomers([{ customer: "acme", amount: 6, counted: 6, calls: 3, tokens: 300 }]).checks.customersMatchApplications).toBe(false);
	});
});
