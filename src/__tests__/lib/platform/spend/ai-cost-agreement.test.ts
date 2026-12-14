/**
 * @jest-environment node
 */
// SHIELD: Home, Costs and Executive show one "total AI cost" for a window:
// seats + API (vendor bill, or priced usage when none) + cloud AI services.
// Before, Home showed seats + priced usage, Costs seats + the API bill, and
// Executive added the cloud too: three totals for the same 24 hours.

jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/platform/collector/spend-report", () => ({ getSpendReport: jest.fn(), getSpendSummary: jest.fn(), NOT_IN_DIRECTORY: "Not in the directory" }));
// SHIELD: the ledger and the folded Costs total read these too.
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { subscription: { findMany: jest.fn(async () => []) }, subscriptionCharge: { findMany: jest.fn(async () => []), groupBy: jest.fn(async () => []) } } }));
jest.mock("@/lib/platform/llm/cost", () => ({ getTotalCost: jest.fn(async () => ({ data: [{ total_usage_cost: 999 }] })), getProviderKeyPath: () => ({ paths: [], keyPath: "SpanAttributes['gen_ai.system']" }) }));
jest.mock("@/lib/platform/coding-agents/cost", () => ({ getCodingAgentsTotalCost: jest.fn(async () => ({ data: [{ total_cost: 500 }] })) }));
jest.mock("@/lib/platform/chat/cost", () => ({ getOtterTotalCost: jest.fn(async () => ({ data: [] })) }));
jest.mock("@/lib/platform/evaluation/analytics", () => ({ getEvaluationAnalytics: jest.fn(async () => ({ data: [] })) }));
jest.mock("@/lib/platform/openground/cost-analytics", () => ({ getOpengroundTotalCost: jest.fn(async () => ({ data: [] })) }));
jest.mock("@/lib/platform/collector/roster", () => ({ listRoster: jest.fn().mockResolvedValue([]) }));
jest.mock("@/lib/platform/collector/policy", () => ({ getCollectorPolicy: jest.fn().mockResolvedValue({ agentGuard: "block" }) }));
jest.mock("@/lib/platform/collector/queries", () => ({
	getVisibilitySummary: jest.fn().mockResolvedValue({}),
	num: (v: unknown) => Number(v) || 0,
	parseWindow: (body: { timeLimit: { start: string; end: string } }) => [null, { start: new Date(body.timeLimit.start), end: new Date(body.timeLimit.end) }],
}));
jest.mock("@/lib/platform/spend/read", () => ({ vendorSpend: jest.fn().mockResolvedValue(null) }));
jest.mock("@/lib/platform/identity/read", () => ({ directoryByUser: jest.fn().mockResolvedValue(new Map()) }));
jest.mock("@/lib/platform/ai-code/queries", () => ({
	scorecardAiCode: jest.fn().mockResolvedValue([]),
	summariseAiCode: jest.fn().mockResolvedValue({ aiLinesWritten: 0, aiLinesReworked: 0, reworkRate: null, reworkHours: 0, reworkCost: null, agentFixEvents: 0, findings: { agent: 0, human: 0 }, repos: [] }),
}));
jest.mock("@/lib/platform/ai-code/settings", () => ({
	readAiCodeSettings: jest.fn().mockResolvedValue({ hourlyRate: 0, minutesPerLine: 1.5, windowDays: 30 }),
	reworkCost: () => ({ hours: 0, cost: null }),
}));
jest.mock("@/lib/platform/spend/cloud-read", () => ({
	cloudSpend: jest.fn().mockResolvedValue({ connected: true, currency: "USD", total: 202, ai: { amount: 71.67, share: 0.355 } }),
}));
jest.mock("@/lib/platform/spend/reconcile", () => ({
	reconcileSpend: jest.fn().mockResolvedValue({
		connected: true,
		currency: "USD",
		// Deliberately different from the shared parts: the tile must not read these.
		api: { actual: 99, estimate: 15.24, variancePct: -0.183 },
		seats: { actual: 500, configured: 60.87 },
		byPerson: [],
	}),
}));
jest.mock("@/lib/access/route-access", () => ({ withRouteAccess: (_key: string, handler: unknown) => handler }));
jest.mock("@/lib/audit/route", () => ({ withAccessLog: (_key: string, handler: unknown) => handler, reportScope: jest.fn() }));
jest.mock("@/lib/platform/collector/read-context", () => ({
	collectorRequestContext: jest.fn(async (request: Request) => ({ body: await request.json(), tenantId: "tenant-a" })),
	collectorReadError: jest.fn(),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { dataCollector } from "@/lib/platform/common";
import { getSpendReport } from "@/lib/platform/collector/spend-report";
import { clearSharedSpend } from "@/lib/platform/collector/spend-report-shared";
import { getHomeSummary } from "@/lib/platform/home/summary";
import { executiveSummary } from "@/lib/platform/executive/summary";
import { cloudAiAmount, dayShare, readAiCost } from "@/lib/platform/spend/ai-cost";
import { POST as spendReportRoute } from "@/app/api/visibility/spend-report/route";
import { getSpendSummary } from "@/lib/platform/collector/spend-report";
import { financeLedger } from "@/lib/platform/finance/ledger";
import { getCostSummary } from "@/lib/platform/cost/summary";
import { liveSpendSources } from "@/lib/budgets/measure";
import { readApplicationCosts } from "@/lib/platform/spend/app-cost";
import { liveMetricSources } from "@/lib/alerts/rules/metrics";

// A whole UTC day: the bills below are dated 2026-10-12, so each counts in full.
const window = { start: new Date("2026-10-12T00:00:00Z"), end: new Date("2026-10-13T00:00:00Z") };

const report = {
	window: { start: window.start.toISOString(), end: window.end.toISOString() },
	totals: { billed: 71.91, withSubscriptions: 71.91, withoutSubscriptions: 220, savings: 148.9, seatCost: 60.87, unassignedSeatCost: 3, chargedCost: 11.04, coveredValue: 0, untrackedValue: 45.37, apiEquivalent: 220, responses: 192, tokens: 1000, unpricedResponses: 0 },
	granularity: "hour",
	overTime: [],
	byPerson: { rows: [], distinct: 0 },
	byMachine: { rows: [], distinct: 0 },
	byProject: { rows: [], distinct: 0 },
	byModel: { rows: [], distinct: 0 },
	byTool: { rows: [], distinct: 0 },
	byDepartment: { rows: [], distinct: 0 },
	shadow: { items: [] },
};

function bills({ api = true, cloud = true } = {}) {
	(dataCollector as jest.Mock).mockImplementation(async ({ query }: { query: string }) => {
		if (query.includes("count() AS amount")) {
			return { data: api ? [{ source: "aws_bedrock", amount: 30 }, { source: "anthropic_costs", amount: 30 }, { source: "openai_costs", amount: 30 }] : [], err: null };
		}
		if (query.includes("GROUP BY source, item, day")) {
			return {
				data: cloud
					? [
							{ source: "aws_costs", item: "SageMaker endpoints", day: "2026-10-12", amount: 71.67 },
							{ source: "aws_costs", item: "EC2 GPU instances", day: "2026-10-12", amount: 130.33 },
							// Billed by the Bedrock connector already: not counted twice.
							{ source: "aws_costs", item: "Amazon Bedrock", day: "2026-10-12", amount: 11.04 },
						]
					: [],
				err: null,
			};
		}
		if (query.includes("GROUP BY source")) {
			return { data: api ? [{ source: "aws_bedrock", amount: 11.04 }, { source: "anthropic_costs", amount: 1.25 }, { source: "openai_costs", amount: 0.59 }] : [], err: null };
		}
		return { data: [], err: null };
	});
}

beforeEach(() => {
	clearSharedSpend();
	(getSpendReport as jest.Mock).mockResolvedValue(report);
	(getSpendSummary as jest.Mock).mockResolvedValue(report);
	bills();
});

async function costsTotal(): Promise<number> {
	const response = await (spendReportRoute as unknown as (r: Request) => Promise<Response>)(
		new Request("http://localhost/api/visibility/spend-report", {
			method: "POST",
			body: JSON.stringify({ timeLimit: { start: window.start.toISOString(), end: window.end.toISOString() } }),
		})
	);
	const body = (await response.json()) as { data: [{ aiCost: { total: number } }] };
	return body.data[0].aiCost.total;
}

describe("total AI cost", () => {
	it("is the same on Home, Costs and Executive for the same window", async () => {
		const home = await getHomeSummary("tenant-a", window);
		clearSharedSpend();
		const costs = await costsTotal();
		const executive = await executiveSummary("tenant-a", "project-a", window, { timeLimit: { start: window.start, end: window.end, type: "CUSTOM" } } as never);

		// 60.87 seats + 12.88 API billed + 71.67 cloud AI services
		expect(home.spend.total).toBe(145.42);
		expect(costs).toBe(145.42);
		expect(executive.ai.total).toBe(145.42);
		expect(executive.ai).toMatchObject({ billedSeats: 60.87, billedApi: 12.88, cloudAiServices: 71.67, apiEstimated: false });
		expect(home.spend).toMatchObject({ seatCost: 60.87, api: 12.88, cloudAi: 71.67, apiEstimated: false });
	});

	// SHIELD: the Finance ledger, the folded "Total AI cost" tile and a whole-
	// project budget on the total basis read the same figure, so the CFO
	// view, its child pages and the budgets never disagree for a window.
	it("is the same in the Finance ledger, the folded Costs total and a project budget", async () => {
		const ledger = await financeLedger("tenant-a", window);
		const folded = await getCostSummary({ timeLimit: { start: window.start.toISOString(), end: window.end.toISOString(), type: "CUSTOM" } } as never, { tenantId: "tenant-a" });
		const budget = await liveSpendSources.aiTotal!("tenant-a", window, report.totals as never);
		expect(ledger.total).toBe(145.42);
		expect(folded.data[0].total_platform_cost).toBe(145.42);
		expect(budget).toBe(145.42);
		// The folded tile's buckets overlap; none of them is added in again.
		expect(folded.data[0].coding_agents_cost).toBe(500);
		expect(ledger.checks.partsSumToTotal).toBe(true);
	});

	it("agrees when no vendor or cloud bill is connected: seats plus usage priced from list rates", async () => {
		bills({ api: false, cloud: false });
		const home = await getHomeSummary("tenant-a", window);
		clearSharedSpend();
		const costs = await costsTotal();
		const executive = await executiveSummary("tenant-a", "project-a", window, { timeLimit: { start: window.start, end: window.end, type: "CUSTOM" } } as never);
		expect(home.spend.total).toBe(71.91);
		expect(costs).toBe(71.91);
		expect(executive.ai.total).toBe(71.91);
		expect(home.spend).toMatchObject({ apiEstimated: true, cloudAi: null });
	});

	it("does not give a person or machine a share of the vendor or cloud bills on Costs", async () => {
		const response = await (spendReportRoute as unknown as (r: Request) => Promise<Response>)(
			new Request("http://localhost/api/visibility/spend-report", {
				method: "POST",
				body: JSON.stringify({ userName: "ana", timeLimit: { start: window.start.toISOString(), end: window.end.toISOString() } }),
			})
		);
		// SHIELD: the person's own total (seats, charges, metered usage), with no share of any bill.
		const body = (await response.json()) as { data: [{ aiCost: { basis: string; apiBilled: unknown; cloudAi: unknown; apiBySource: unknown[]; cloudAiLines: unknown[] } }] };
		expect(body.data[0].aiCost).toMatchObject({ basis: "scoped", apiBilled: null, cloudAi: null, apiBySource: [], cloudAiLines: [] });
	});

	it("reads every bill under the tenant's filter, and app spend from the tenant's own database", async () => {
		await readAiCost("tenant-a", window, { seatCost: 0, chargedCost: 0 });
		const calls = (dataCollector as jest.Mock).mock.calls as [{ query: string }, string, string][];
		expect(calls.length).toBeGreaterThan(0);
		for (const [{ query }, , database] of calls) {
			expect(database).toBe("tenant-a");
			// otel_traces lives in the tenant's database; the shared bill tables need the filter.
			if (!query.includes("gen_ai.usage.cost")) expect(query).toContain("tenant-a");
		}
	});

	// SHIELD: a connected bill replaces only its own vendor's estimate.
	it("still counts usage on a vendor whose bill is not connected", async () => {
		const cost = await readAiCost("tenant-a", window, {
			seatCost: 60.87,
			chargedCost: 11.04,
			chargedByVendor: { anthropic: 8.04, google: 3 },
		});
		// Anthropic's usage is in its bill; Google's has none connected.
		expect(cost.estimated).toBe(3);
		expect(cost.total).toBe(148.42);
		expect(cost.usageByVendor).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ vendor: "anthropic", endpoints: 8.04, billed: true }),
				expect.objectContaining({ vendor: "google", endpoints: 3, billed: false }),
			])
		);
	});

	it("counts instrumented applications' spend on a vendor with no connected bill", async () => {
		const base = (dataCollector as jest.Mock).getMockImplementation()!;
		(dataCollector as jest.Mock).mockImplementation(async (args: { query: string }) =>
			args.query.includes("gen_ai.usage.cost")
				? { data: [{ provider: "mistral", model: "mistral-large", amount: 2.5 }, { provider: "openai", model: "gpt-4o", amount: 4 }], err: null }
				: base(args)
		);
		const cost = await readAiCost("tenant-a", window, { seatCost: 0, chargedCost: 0, chargedByVendor: {} });
		// OpenAI's bill is connected, so its app spend is already in it; Mistral's is not.
		expect(cost.estimated).toBe(2.5);
		expect(cost.apiBilled).toBe(12.88);
	});
});

// SHIELD: cost per app — the Costs → Apps tab, the ledger's split by app, an
// app budget and an app's spend alert read the rows the total's application
// usage is made from, and split them by the same connected bills.
describe("cost per app", () => {
	const APP_ROWS = [
		{ app: "checkout", provider: "mistral", model: "mistral-large", amount: 2.5, calls: 5, tokens: 500 },
		{ app: "checkout", provider: "openai", model: "gpt-4o", amount: 4, calls: 2, tokens: 300 },
		{ app: "search", provider: "mistral", model: "mistral-small", amount: 1.25, calls: 10, tokens: 1000 },
	];

	beforeEach(() => {
		const base = (dataCollector as jest.Mock).getMockImplementation()!;
		(dataCollector as jest.Mock).mockImplementation(async (args: { query: string; query_params?: Record<string, string> }) => {
			if (!args.query.includes("gen_ai.usage.cost")) return base(args);
			const rows = APP_ROWS.filter((r) => !args.query_params?.app || r.app === args.query_params.app);
			if (args.query.includes("AS day")) return { data: rows.map((r) => ({ app: r.app, day: "2026-10-12", amount: r.amount })), err: null };
			return { data: rows, err: null };
		});
	});

	it("reconciles with the total: apps add up to the application usage, and their counted parts to its estimate", async () => {
		const cost = await readAiCost("tenant-a", window, report.totals);
		const ledger = await financeLedger("tenant-a", window);
		const apps = await readApplicationCosts("tenant-a", window);

		// OpenAI's bill is connected, so checkout's $4 of GPT-4o is inside it; Mistral's $3.75 has no bill and is counted.
		expect(cost.usageByVendor.reduce((sum, row) => sum + row.apps, 0)).toBeCloseTo(7.75, 6);
		expect(apps.totals).toMatchObject({ amount: 7.75, counted: 3.75, inBill: 4, calls: 17, tokens: 1800 });
		expect(cost.estimated).toBe(3.75);
		expect(cost.total).toBe(145.42 + 3.75);
		expect(ledger.total).toBe(cost.total);
		expect(ledger.parts.find((p) => p.key === "estimated")?.amount).toBe(3.75);
		expect(ledger.byApplication).toEqual([
			{ key: "checkout", label: "checkout", amount: 6.5, estimated: 2.5 },
			{ key: "search", label: "search", amount: 1.25, estimated: 1.25 },
		]);
		expect(ledger.checks).toMatchObject({ partsSumToTotal: true, applicationsMatchUsage: true });
		expect(cost.usageByApplication.map((r) => [r.app, r.amount, r.counted])).toEqual(apps.apps.map((r) => [r.app, r.amount, r.counted]));
		// SHIELD: cost per end customer — the same rows split by customer (here all untagged) add up to the apps.
		expect(cost.usageByCustomer.reduce((sum, r) => sum + r.amount, 0)).toBeCloseTo(7.75, 6);
		expect(ledger.checks).toMatchObject({ customersMatchApplications: true });
	});

	it("is the same figure in an app budget and an app spend alert", async () => {
		const apps = await readApplicationCosts("tenant-a", window);
		const checkout = apps.apps.find((r) => r.app === "checkout")!;
		const budget = await liveSpendSources.appSpend!("tenant-a", window, "checkout", "UTC");
		const alert = await liveMetricSources.appSpend!("tenant-a", window, "checkout");
		expect(checkout.amount).toBe(6.5);
		expect(budget.total).toBe(6.5);
		expect(budget.daily.reduce((sum, d) => sum + d.amount, 0)).toBe(6.5);
		expect(alert).toBe(6.5);
	});
});

describe("cloudAiAmount", () => {
	const rows = [
		{ source: "aws_costs", item: "Amazon Bedrock", amount: 10 },
		{ source: "aws_costs", item: "Amazon SageMaker", amount: 5 },
		{ source: "aws_costs", item: "Amazon EC2", amount: 100 },
		{ source: "azure_costs", item: "Azure OpenAI", amount: 7 },
	];

	it("counts only AI services", () => {
		expect(cloudAiAmount(rows, [])).toBe(22);
	});

	it("leaves out services an AI vendor connector already bills", () => {
		expect(cloudAiAmount(rows, ["aws_bedrock"])).toBe(12);
		expect(cloudAiAmount(rows, ["aws_bedrock", "azure_openai"])).toBe(5);
		expect(cloudAiAmount(rows, ["openai_costs"])).toBe(22);
	});
});

// SHIELD: bills come by the day; a window that starts or ends inside a day
// counts that day's bill in proportion, so a 24-hour window holds one day.
describe("dayShare", () => {
	const w = { start: new Date("2026-10-11T18:00:00Z"), end: new Date("2026-10-12T18:00:00Z") };
	it("weights a day by the hours the window covers", () => {
		expect(dayShare("2026-10-11", w)).toBe(0.25);
		expect(dayShare("2026-10-12", w)).toBe(0.75);
		expect(dayShare("2026-10-10", w)).toBe(0);
		expect(dayShare(undefined, w)).toBe(1);
	});

	it("counts one day of bills in a 24-hour window", async () => {
		const cost = await readAiCost("tenant-a", w, { seatCost: 0, chargedCost: 0, chargedByVendor: {} });
		// The SageMaker line (71.67, dated 2026-10-12) at 18 of 24 hours.
		expect(cost.cloudAi).toBeCloseTo(71.67 * 0.75, 2);
	});
});
