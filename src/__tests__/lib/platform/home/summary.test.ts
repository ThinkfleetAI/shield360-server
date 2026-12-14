/**
 * @jest-environment node
 */
jest.mock("@/lib/platform/collector/spend-report", () => ({ getSpendReport: jest.fn() }));
jest.mock("@/lib/platform/collector/roster", () => ({ listRoster: jest.fn() }));
jest.mock("@/lib/platform/collector/policy", () => ({ getCollectorPolicy: jest.fn() }));
jest.mock("@/lib/platform/spend/read", () => ({ vendorSpend: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(),
	connectorDataCollector: jest.fn(),
	dataCollector: jest.fn(),
}));
import { dataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import { clearSharedSpend } from "@/lib/platform/collector/spend-report-shared";
import { getSpendReport } from "@/lib/platform/collector/spend-report";
import { listRoster } from "@/lib/platform/collector/roster";
import { getCollectorPolicy } from "@/lib/platform/collector/policy";
import { vendorSpend } from "@/lib/platform/spend/read";
import { getHomeSummary } from "@/lib/platform/home/summary";

const read = intelligenceDataCollector as jest.Mock;
const window = { start: new Date("2026-09-01T00:00:00Z"), end: new Date("2026-09-19T00:00:00Z") };

const spendRow = (key: string, cost: number, responses = 10) => ({
	key,
	responses,
	tokens: 1000,
	chargedCost: cost,
	coveredValue: 0,
	untrackedValue: 0,
	seatCost: 0,
	withSubscriptions: cost,
	withoutSubscriptions: cost * 2,
	unpricedResponses: 0,
});

beforeEach(() => {
	jest.clearAllMocks();
	clearSharedSpend();
	(dataCollector as jest.Mock).mockResolvedValue({ data: [], err: null });
	read.mockResolvedValue({ data: [], err: null });
	(getCollectorPolicy as jest.Mock).mockResolvedValue({ agentGuard: "block", agentGuardFiles: true });
	(vendorSpend as jest.Mock).mockResolvedValue({
		connected: true,
		total: 500,
		currency: "USD",
		byProduct: [{ source: "openai", product: "ChatGPT", amount: 500, currency: "USD" }],
		seats: [{ product: "ChatGPT", idle: 2 }],
		idleSeats: [{ monthlyCost: 30 }, { monthlyCost: 30 }],
	});
	(listRoster as jest.Mock).mockResolvedValue([
		{ name: "ana", displayName: "Ana Smith", department: "Engineering", jobTitle: "Dev", activeHours: 3.456, responses: 20, tokens: 5000, tools: ["claude-code"], models: [], spend: 1, lastSeen: "2026-09-18 10:00:00" },
	]);
	(getSpendReport as jest.Mock).mockResolvedValue({
		totals: {
			billed: 120, withSubscriptions: 120, withoutSubscriptions: 300, savings: 180, seatCost: 100,
			unassignedSeatCost: 20, chargedCost: 20, coveredValue: 0, untrackedValue: 0, apiEquivalent: 300,
			responses: 30, tokens: 6000, unpricedResponses: 5,
		},
		granularity: "day",
		overTime: [{ bucket: "2026-09-18", chargedCost: 20, coveredValue: 0, untrackedValue: 0, tokens: 6000 }],
		byPerson: { rows: [spendRow("ana", 80, 20), spendRow("bo", 40, 0)], distinct: 2 },
		byMachine: { rows: [], distinct: 0 },
		byProject: { rows: [], distinct: 0 },
		byModel: { rows: [spendRow("gpt-4o", 30)], distinct: 1 },
		byTool: { rows: [spendRow("claude-code", 90)], distinct: 1 },
		byDepartment: { rows: [spendRow("Engineering", 120)], distinct: 1 },
		unpriced: [],
		output: [],
		shadow: { items: [{ name: "Perplexity", status: "shadow", people: ["ana"], value: 12 }, { name: "ChatGPT", status: "sanctioned", people: ["bo"], value: 5 }], summary: {} },
	});
});

describe("home summary", () => {
	it("puts each person's spend beside what they did, and keeps seat holders the collector never saw", async () => {
		const home = await getHomeSummary("tenant-a", window);
		expect(home.people[0]).toMatchObject({ name: "ana", department: "Engineering", cost: 80, listValue: 160, activeHours: 3.5, responses: 20 });
		// "bo" holds a seat but reported nothing; they still cost money.
		expect(home.people.map((p) => p.name)).toEqual(["ana", "bo"]);
		expect(home.people[1]).toMatchObject({ name: "bo", cost: 40, activeHours: 0 });
	});

	it("divides the bill by the people who actually cost something", async () => {
		const home = await getHomeSummary("tenant-a", window);
		expect(home.spend.perPerson).toBe(60); // (100 seats + 20 API use) / 2 people
		// SHIELD: the label names the count it divides by.
		expect(home.spend.peopleCounted).toBe(2);
	});

	it("says what needs attention, and nothing that does not", async () => {
		const home = await getHomeSummary("tenant-a", window);
		expect(home.attention.map((a) => a.id)).toEqual(["unassigned-seats", "idle-seats", "unpriced", "shadow"]);
		expect(home.attention.find((a) => a.id === "idle-seats")?.text).toContain("$60.00");

		(getCollectorPolicy as jest.Mock).mockResolvedValue({ agentGuard: "off" });
		expect((await getHomeSummary("tenant-a", window)).attention[0].id).toBe("guard-off");
	});

	it("counts only unsanctioned tools as AI nobody pays for", async () => {
		const home = await getHomeSummary("tenant-a", window);
		expect(home.shadow).toEqual([{ name: "Perplexity", people: 1, value: 12 }]);
	});

	it("leaves sensitive-data counts to the Compliance card", async () => {
		const home = await getHomeSummary("tenant-a", window);
		expect(home).not.toHaveProperty("protection");
		const queries = read.mock.calls.map((call) => String(call[0]?.query || ""));
		expect(queries.some((q) => q.includes("guard_events"))).toBe(false);
	});

	it("survives parts being unavailable", async () => {
		(vendorSpend as jest.Mock).mockRejectedValue(new Error("no tables"));
		(listRoster as jest.Mock).mockRejectedValue(new Error("no tables"));
		const home = await getHomeSummary("tenant-a", window);
		expect(home.invoiced.connected).toBe(false);
		// With no roster, people come from what they cost, dearest first.
		expect(home.people.map((p) => p.name)).toEqual(["ana", "bo"]);
	});
});
