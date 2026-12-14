/**
 * @jest-environment node
 *
 * SHIELD: where Claude Enterprise costs count. They are billed usage (an
 * actual) in the API-billed part of the one total and the ledger, on the
 * Anthropic line; they cover no metered usage, so Shield360's estimate for
 * Anthropic API keys still counts unless the Console bill (anthropic_costs) is
 * connected; and they stay out of the reconciliation, key attribution and the
 * bill-against-estimate check, which compare metered API usage only.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
jest.mock("@/helpers/server/platform", () => ({ EXCLUDE_CODING_AGENT_WHERE: "1 = 1" }));
jest.mock("@/helpers/server/trace", () => ({ getTraceMappingKeyFullPath: (k: string) => `gen_ai.${k}` }));
jest.mock("@/lib/platform/llm/cost", () => ({ getProviderKeyPath: () => ({ paths: [], keyPath: "SpanAttributes['gen_ai.system']" }) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { dataCollector } from "@/lib/platform/common";
import { readAiCost, vendorsBilled } from "@/lib/platform/spend/ai-cost";
import { BILL_COVERS_VENDOR, NOT_PLAN_USAGE_SOURCES, USAGE_BILLED_SOURCES, USAGE_BILLED_TYPES } from "@/lib/platform/spend/types";
import { composeLedger } from "@/lib/platform/finance/ledger";
import { vendorForConnector } from "@/lib/platform/governance/inventory/assemble";
import { vendorOfBillSource } from "@/lib/platform/analyst/checks/data";
import { windowOf } from "@/lib/platform/spend/sync";
import type { SpendReport } from "@/lib/platform/collector/spend-report";
import type { AiCostReport } from "@/lib/platform/spend/ai-cost";

const dc = dataCollector as jest.Mock;
const window = { start: new Date("2026-10-01T00:00:00Z"), end: new Date("2026-10-02T00:00:00Z") };

/** The vendor-cost table holds `bills`; every other read is empty. */
function tableWith(bills: { source: string; amount: number }[]) {
	dc.mockImplementation(async ({ query }: { query: string }) => {
		if (!query.includes("vendor") || !query.includes(USAGE_BILLED_SOURCES)) return { data: [], err: null };
		if (query.includes("count()")) return { data: bills.map((b) => ({ source: b.source, amount: 1 })), err: null };
		return { data: bills.map((b) => ({ source: b.source, day: "2026-10-01", amount: b.amount })), err: null };
	});
}

beforeEach(() => dc.mockReset());

describe("Claude Enterprise in the cost model", () => {
	it("is a usage bill that covers no metered vendor", () => {
		expect(USAGE_BILLED_TYPES).toContain("claude_enterprise");
		expect(BILL_COVERS_VENDOR.claude_enterprise).toBeNull();
		expect(Array.from(vendorsBilled(["claude_enterprise"]))).toEqual([]);
		expect(Array.from(vendorsBilled(["claude_enterprise", "anthropic_costs"]))).toEqual(["anthropic"]);
	});

	it("adds to the API bill without dropping the estimate for Anthropic API keys", async () => {
		tableWith([{ source: "claude_enterprise", amount: 100 }]);
		const cost = await readAiCost("cfg_a", window, { seatCost: 0, chargedCost: 30, chargedByVendor: { anthropic: 30 } });
		expect(cost.apiBilled).toBe(100);
		expect(cost.apiBySource).toEqual([{ source: "claude_enterprise", amount: 100 }]);
		expect(cost.usageByVendor).toEqual([{ vendor: "anthropic", endpoints: 30, apps: 0, billed: false }]);
		expect(cost.estimated).toBe(30);
		expect(cost.total).toBe(130);
	});

	it("does not count twice with the Console bill: each covers its own organization", async () => {
		tableWith([
			{ source: "claude_enterprise", amount: 100 },
			{ source: "anthropic_costs", amount: 40 },
		]);
		const cost = await readAiCost("cfg_a", window, { seatCost: 0, chargedCost: 30, chargedByVendor: { anthropic: 30 } });
		expect(cost.apiBilled).toBe(140);
		// Metered Anthropic usage is in the Console bill now, so it is not added again.
		expect(cost.usageByVendor).toEqual([{ vendor: "anthropic", endpoints: 30, apps: 0, billed: true }]);
		expect(cost.total).toBe(140);
	});

	it("alone does not mark usage without a vendor split as billed", async () => {
		tableWith([{ source: "claude_enterprise", amount: 100 }]);
		const cost = await readAiCost("cfg_a", window, { seatCost: 0, chargedCost: 30 });
		expect(cost.estimated).toBe(30);
		expect(cost.total).toBe(130);
	});

	it("is labeled on the ledger's API part and split to Anthropic", () => {
		const report = {
			totals: { seatCost: 0, unassignedSeatCost: 0, chargeCost: 0, chargedCost: 0, coveredValue: 0, untrackedValue: 0, unpricedResponses: 0 },
			byPerson: { rows: [], distinct: 0 },
			byDepartment: { rows: [], distinct: 0 },
			unpriced: [],
		} as unknown as SpendReport;
		const aiCost = {
			total: 100,
			subscriptions: 0,
			apiBilled: 100,
			estimated: 0,
			cloudAi: null,
			apiBySource: [{ source: "claude_enterprise", amount: 100 }],
			usageByVendor: [],
			cloudAiLines: [],
			cloudBilledElsewhere: [],
			cloudDaily: [],
		} as unknown as AiCostReport;
		const ledger = composeLedger({ window, zone: "UTC", report, aiCost, previousTotal: null, subscriptions: [], charges: [], idle: { seats: 0, monthlyCost: 0 }, lastBillDay: null });
		const api = ledger.parts.find((p) => p.key === "api")!;
		expect(api).toMatchObject({ amount: 100, basis: "invoice" });
		expect(api.lines).toEqual([expect.objectContaining({ label: "Claude Enterprise", amount: 100, source: "Claude Enterprise billing connector" })]);
		expect(ledger.byVendor).toEqual([expect.objectContaining({ key: "anthropic", amount: 100, estimated: 0 })]);
		expect(ledger.checks.partsSumToTotal && ledger.checks.vendorsSumToTotal).toBe(true);
	});

	it("is Anthropic in the inventory, and not compared against the metered estimate", () => {
		expect(vendorForConnector("claude_enterprise")).toBe("anthropic");
		expect(vendorOfBillSource("claude_enterprise")).toBe("other");
		expect(NOT_PLAN_USAGE_SOURCES).toBe("source NOT IN ('claude_enterprise')");
	});

	it("never reads further back than the API serves, so older stored days are not replaced", () => {
		const now = new Date("2027-06-01T12:00:00Z");
		expect(windowOf("claude_enterprise", {}, now).start.toISOString()).toBe("2026-06-02T00:00:00.000Z");
		expect(windowOf("claude_enterprise", {}, new Date("2026-10-15T09:00:00Z")).start.toISOString()).toBe("2026-01-01T00:00:00.000Z");
		expect(windowOf("claude_enterprise", { backfill: false, lookbackDays: "31" }, new Date("2026-10-15T09:00:00Z")).start.toISOString()).toBe("2026-09-15T00:00:00.000Z");
	});
});
