/**
 * @jest-environment node
 *
 * Reported Claude extra usage reaches every page through the one ledger: the
 * spend report's totals, the light summary budgets read, the shared total
 * (readAiCost) Home and Executive show, and the finance ledger's parts and
 * working all carry the same $295.36 on top of the $200 Max 20x seat.
 */
import type { UsageRow } from "@/lib/platform/collector/cost";
import type { ExtraReading } from "@/lib/platform/ai-plan/extra-usage";

const mockReadings: { list: ExtraReading[]; receipts: { id: string; subscriptionId: string; amount: number; chargedAt: Date; kind: string; note: string; userName?: string }[] } = {
	list: [],
	receipts: [],
};
const mockUsage: { rows: UsageRow[] } = { rows: [] };
const mockSeats = { holders: ["ana"] };

jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(async () => ({ data: [] })), connectorDataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/collector/cost", () => {
	const actual = jest.requireActual("@/lib/platform/collector/cost");
	const { composePlanCharges } = jest.requireActual("@/lib/platform/ai-plan/extra-usage");
	return {
		...actual,
		loadUsageGroups: jest.fn(async (_w: unknown, _t: string, label: string | null, where = "") => {
			const user = /user_name = '([^']*)'/.exec(where)?.[1];
			const host = /host_name = '([^']*)'/.exec(where)?.[1];
			return mockUsage.rows
				.filter((r) => (!user || r.user_name === user) && (!host || (r as { host?: string }).host === host))
				.map((r) => ({ ...r, label: label === "user_name" ? r.user_name : label === "host_name" ? (r as { host?: string }).host : label ? "2026-10-10" : "" }));
		}),
		// SHIELD: the spend report's one read of the usage table (loadUsageCube), from the same rows.
		loadUsageCube: jest.fn(async (_w: unknown, _t: string, _bucket: string, where = "") => {
			const user = /user_name = '([^']*)'/.exec(where)?.[1];
			const host = /host_name = '([^']*)'/.exec(where)?.[1];
			return mockUsage.rows
				.filter((r) => (!user || r.user_name === user) && (!host || (r as { host?: string }).host === host))
				.map((r) => ({ ...r, bucket: "2026-10-10", host_name: (r as { host?: string }).host ?? "", project: "", repository: "" }));
		}),
		loadSubscriptions: jest.fn(async () => [
			{
				id: "s1",
				name: "Claude Max 20x",
				vendor: "anthropic",
				plan: "Claude Max 20x",
				currency: "USD",
				seatCostMonthly: 200,
				seatsPurchased: 1,
				matchTools: ["claude-code"],
				matchPlans: ["claude_max"],
				seatUsers: new Set(mockSeats.holders),
			},
		]),
		loadChargeItems: jest.fn(async (_tenant: string, window: { start: Date; end: Date }, subscriptions: unknown[]) =>
			composePlanCharges({ window, readings: mockReadings.list, handCharges: mockReadings.receipts, subscriptions })
		),
	};
});
jest.mock("@/lib/platform/collector/pricing", () => ({
	...jest.requireActual("@/lib/platform/collector/pricing"),
	loadModelPrices: jest.fn(async () => [{ modelId: "claude-sonnet-4-5", provider: "anthropic", input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }]),
}));
jest.mock("@/lib/platform/collector/queries", () => ({ ...jest.requireActual("@/lib/platform/collector/queries"), readCollector: jest.fn(async () => []) }));
jest.mock("@/lib/platform/collector/shadow-ai", () => ({ getShadowAI: jest.fn(async () => ({ tools: [], totals: {} })) }));
jest.mock("@/lib/platform/analyst/classify/overrides", () => ({ catalogOverridesOrEmpty: jest.fn(async () => []) }));
jest.mock("@/lib/platform/identity/read", () => ({ departmentsByUser: jest.fn(async () => new Map()) }));

import { getSpendReport, getSpendSummary } from "@/lib/platform/collector/spend-report";
import { readAiCost, scopedAiCost } from "@/lib/platform/spend/ai-cost";
import { composeLedger, planChargeLines } from "@/lib/platform/finance/ledger";
import { loadSubscriptions } from "@/lib/platform/collector/cost";

const WINDOW = { start: new Date("2026-10-01T00:00:00Z"), end: new Date("2026-10-31T00:00:00Z") };
const SEAT = 200; // exactly one 30-day month
const reading = (hostName: string, fetchedAt: string, used: number): ExtraReading => ({
	accountHash: "a".repeat(32),
	userName: "ana",
	hostName,
	plan: "claude_max",
	fetchedAt: new Date(fetchedAt),
	anchorDay: null,
	used,
	currency: "USD",
});

beforeEach(() => {
	mockSeats.holders = ["ana"];
	mockReadings.list = [reading("laptop", "2026-10-05T10:00:00Z", 50), reading("desktop", "2026-10-22T18:00:00Z", 295.36), reading("laptop", "2026-10-23T09:00:00Z", 295.36)];
	mockReadings.receipts = [];
	mockUsage.rows = [
		{
			tool: "claude-code",
			model: "claude-sonnet-4-5",
			user_name: "ana",
			auth_type: "oauth",
			plan: "claude_max",
			overage_enabled: 1,
			responses: 10,
			input_tokens: 1000,
			output_tokens: 1000,
			cache_read_tokens: 0,
			cache_write_tokens: 0,
			host: "laptop",
		} as UsageRow,
	];
});

async function everyPage() {
	const report = await getSpendReport(WINDOW, "tenant-1", {}, "UTC");
	const summary = await getSpendSummary(WINDOW, "tenant-1", {}, "UTC");
	const aiCost = await readAiCost("tenant-1", WINDOW, report.totals);
	const budgetTotal = (await readAiCost("tenant-1", WINDOW, summary.totals)).total;
	const lines = planChargeLines(report.planCharges);
	const ledger = composeLedger({
		window: WINDOW,
		zone: "UTC",
		report,
		aiCost,
		previousTotal: null,
		subscriptions: await loadSubscriptions("tenant-1"),
		charges: lines.receipts,
		reportedCharges: lines.reported,
		chargeExclusions: lines.excluded,
		idle: { seats: 0, monthlyCost: 0 },
		lastBillDay: null,
	});
	return { report, summary, aiCost, budgetTotal, ledger };
}

describe("reported extra usage across pages", () => {
	it("is money billed, once, in every total", async () => {
		const { report, summary, aiCost, budgetTotal, ledger } = await everyPage();
		expect(report.totals.chargeCost).toBeCloseTo(295.36, 2);
		expect(report.totals.seatCost).toBeCloseTo(SEAT + 295.36, 2);
		expect(summary.totals).toEqual(report.totals);
		// Home, Executive and Costs → Overview read this total.
		expect(aiCost.total).toBeCloseTo(495.36, 2);
		expect(budgetTotal).toBe(aiCost.total);
		expect(ledger.total).toBe(aiCost.total);
		expect(ledger.parts.map((p) => [p.key, p.amount, p.basis])).toEqual([
			["seats", 200, "contract"],
			["reported", 295.36, "reported"],
		]);
		expect(ledger.checks).toEqual({ partsSumToTotal: true, vendorsSumToTotal: true, peopleSumToTotal: true, seatsMatchReport: true, applicationsMatchUsage: true, customersMatchApplications: true });
	});

	it("recommends from the real figure, not the API-rate overage estimate", async () => {
		const { report } = await everyPage();
		expect(report.recommendations.find((r) => r.id === "claude-extra-usage-billed")).toMatchObject({ impact: 295.36 });
		expect(report.recommendations.find((r) => r.id === "review-subscription-overage")).toBeUndefined();
	});

	it("carries its working: Anthropic as the source, the machine and the time", async () => {
		const { ledger } = await everyPage();
		const line = ledger.parts.find((p) => p.key === "reported")!.lines[0];
		expect(line.source).toBe("Reported by Anthropic to Claude Code on laptop, as of 2026-10-23T09:00:00Z");
		expect(line.detail).toMatch(/Highest month-to-date extra-usage total Anthropic reported/);
		expect(line.detail).toMatch(/calendar month/);
	});

	it("counts the receipt instead when one is entered for the month, never both", async () => {
		mockReadings.receipts = [{ id: "c1", subscriptionId: "s1", amount: 300, chargedAt: new Date("2026-10-24T00:00:00Z"), kind: "extra_usage", note: "" }];
		const { report, aiCost, ledger } = await everyPage();
		expect(report.totals.chargeCost).toBe(300);
		expect(aiCost.total).toBe(500);
		expect(ledger.parts.map((p) => [p.key, p.amount])).toEqual([
			["seats", 200],
			["charges", 300],
		]);
		expect(ledger.parts[1].lines[0].detail).toMatch(/differs by \$4\.64/);
		expect(report.planCharges?.reconciliations[0]).toMatchObject({ receipt: 300, reported: 295.36, difference: 4.64 });
	});
});

describe("on person and machine views", () => {
	const scoped = (scope: { userName?: string; hostName?: string }) => getSpendReport(WINDOW, "tenant-1", scope, "UTC");

	it("puts the reported extra usage on the person who incurred it, and in byPerson, without changing the org total", async () => {
		const { report, ledger, aiCost } = await everyPage();
		const anaRow = report.byPerson.rows.find((r) => r.key === "ana")!;
		expect(anaRow.withSubscriptions).toBeCloseTo(495.36, 2);
		expect(ledger.byPerson).toEqual([expect.objectContaining({ key: "ana", amount: 495.36 })]);
		expect(aiCost.total).toBeCloseTo(495.36, 2);

		const ana = await scoped({ userName: "ana" });
		expect(ana.totals.chargeCost).toBeCloseTo(295.36, 2);
		expect(scopedAiCost(ana.totals)).toMatchObject({ total: 495.36, basis: "scoped", apiBilled: null });
		expect(ana.planCharges?.items.map((i) => i.amount)).toEqual([295.36]);

		const laptop = await scoped({ hostName: "laptop" });
		expect(laptop.totals.chargeCost).toBeCloseTo(295.36, 2);
		const someoneElse = await scoped({ userName: "bo" });
		expect(someoneElse.totals.chargeCost).toBe(0);
		expect(someoneElse.planCharges?.items).toEqual([]);
	});

	it("puts a receipt on the person it was entered for, and keeps one for the whole plan off person views", async () => {
		mockSeats.holders = ["ana", "bo"];
		mockReadings.list = [];
		mockReadings.receipts = [
			{ id: "c1", subscriptionId: "s1", amount: 40, chargedAt: new Date("2026-10-10T00:00:00Z"), kind: "extra_usage", note: "", userName: "bo" },
			{ id: "c2", subscriptionId: "s1", amount: 10, chargedAt: new Date("2026-10-11T00:00:00Z"), kind: "other", note: "" },
		];
		const org = await scoped({});
		expect(org.totals.chargeCost).toBe(50);
		expect((await scoped({ userName: "bo" })).totals.chargeCost).toBe(40);
		expect((await scoped({ userName: "ana" })).totals.chargeCost).toBe(0);
		const { ledger } = await everyPage();
		expect(ledger.byPerson.find((r) => r.key === "bo")?.amount).toBe(240);
		// The plan-wide charge is nobody's: the people add up to the total without it.
		const people = ledger.byPerson.reduce((sum, r) => sum + r.amount, 0);
		expect(people).toBe(440);
		expect(ledger.total).toBe(450);
	});

	it("still treats a single seat holder's receipt as theirs", async () => {
		mockReadings.list = [];
		mockReadings.receipts = [{ id: "c1", subscriptionId: "s1", amount: 25, chargedAt: new Date("2026-10-10T00:00:00Z"), kind: "extra_usage", note: "" }];
		expect((await scoped({ userName: "ana" })).totals.chargeCost).toBe(25);
	});
});
