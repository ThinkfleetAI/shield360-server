/**
 * @jest-environment node
 */
jest.mock("@/lib/platform/collector/spend-report", () => ({ getSpendReport: jest.fn() }));
jest.mock("@/lib/platform/identity/read", () => ({ directoryByUser: jest.fn() }));
jest.mock("@/lib/platform/spend/ai-cost", () => ({ readAiCost: jest.fn() }));
jest.mock("@/lib/platform/ai-code/queries", () => ({ scorecardAiCode: jest.fn(), summariseAiCode: jest.fn() }));
jest.mock("@/lib/platform/ai-code/settings", () => ({
	readAiCodeSettings: jest.fn(),
	reworkCost: (settings: { hourlyRate: number; minutesPerLine: number }, lines: number) => {
		const hours = (lines * settings.minutesPerLine) / 60;
		return { hours, cost: settings.hourlyRate > 0 ? hours * settings.hourlyRate : null };
	},
}));
jest.mock("@/lib/platform/spend/cloud-read", () => ({ cloudSpend: jest.fn() }));
jest.mock("@/lib/platform/spend/reconcile", () => ({ reconcileSpend: jest.fn() }));

import { assemble, executiveSummary } from "@/lib/platform/executive/summary";
import { getSpendReport } from "@/lib/platform/collector/spend-report";
import { reconcileSpend } from "@/lib/platform/spend/reconcile";
import { directoryByUser } from "@/lib/platform/identity/read";
import { readAiCost } from "@/lib/platform/spend/ai-cost";
import { actualSpend } from "@/lib/platform/spend/actuals";
import { scorecardAiCode, summariseAiCode } from "@/lib/platform/ai-code/queries";
import { readAiCodeSettings } from "@/lib/platform/ai-code/settings";
import { cloudSpend } from "@/lib/platform/spend/cloud-read";

const window = { start: new Date("2026-09-01T00:00:00Z"), end: new Date("2026-09-30T00:00:00Z") };
const settings = { hourlyRate: 120, minutesPerLine: 3, windowDays: 30 };

describe("executiveSummary reads", () => {
	it("reads the window's spend report once and hands it to reconciliation", async () => {
		// SHIELD: reconciliation read the same report again: about seventeen queries twice.
		const sharedReport = { byPerson: { rows: [] }, totals: { seatCost: 0, chargedCost: 0 } };
		(getSpendReport as jest.Mock).mockResolvedValue(sharedReport);
		(reconcileSpend as jest.Mock).mockImplementation(async (_t, _w, _p, options) => {
			expect(await options.report).toBe(sharedReport);
			return { api: { actual: 0, estimate: 0, variancePct: null }, seats: { actual: 0, configured: 0 }, byPerson: [], connected: false, currency: "USD" };
		});
		(cloudSpend as jest.Mock).mockResolvedValue({ connected: false, currency: "USD", total: 0, ai: { amount: 0, share: 0 } });
		(readAiCodeSettings as jest.Mock).mockResolvedValue(settings);
		(summariseAiCode as jest.Mock).mockResolvedValue({ aiLinesWritten: 0, aiLinesReworked: 0, reworkRate: null, reworkHours: 0, reworkCost: null, findings: { agent: 0, human: 0 }, repos: [] });
		(scorecardAiCode as jest.Mock).mockResolvedValue([]);
		(directoryByUser as jest.Mock).mockResolvedValue(new Map());
		(readAiCost as jest.Mock).mockResolvedValue({ ...actualSpend({ seatCost: 0, chargedCost: 0, apiBilled: null, scoped: false }), apiConnected: false, cloudConnected: false });
		await executiveSummary("cfg_a", "proj_a", window, { timeLimit: { start: window.start, end: window.end, type: "CUSTOM" } });
		expect(getSpendReport).toHaveBeenCalledTimes(1);
		expect(reconcileSpend).toHaveBeenCalledTimes(1);
		expect(summariseAiCode).toHaveBeenCalledWith("cfg_a", expect.anything(), settings);
		// The total AI cost is the shared one, from the same report's seats and usage.
		expect(readAiCost).toHaveBeenCalledWith("cfg_a", window, sharedReport.totals);
	});
});

const reconciliation = {
	connected: true,
	currency: "USD",
	window: { start: "", end: "" },
	api: { actual: 1000, estimate: 800, variance: 200, variancePct: 0.2 },
	seats: { actual: 600, configured: 600, variance: 0 },
	byVendor: [],
	byModel: [],
	byDay: [],
	byPerson: [
		{ userName: "ana", keys: 1, actual: 700, estimate: 500, variance: 200, variancePct: 0.29 },
		{ userName: "bob", keys: 0, actual: 0, estimate: 300, variance: -300, variancePct: null },
	],
	estimateParts: { collectorCharged: 800, sdkApps: 0, platform: 0 },
	reasons: { unseenKeySpend: 0, unseenKeys: 0, unkeyedSpend: 0, unpricedResponses: 0, untrackedValue: 0, unknownKeys: 0 },
};
const cloud = { connected: true, currency: "USD", total: 5000, ai: { amount: 400, share: 0.08 }, byProvider: [], byService: [], byProject: [], byDay: [] };
const code = {
	aiLinesWritten: 10000,
	aiSessions: 40,
	aiLinesReworked: 1000,
	aiLinesChurned: 200,
	reworkEvents: { high: 2, medium: 20, low: 5 },
	agentFixEvents: 3,
	reworkRate: 0.1,
	reworkHours: 50,
	reworkCost: 6000,
	findings: { agent: 12, human: 3 },
	findingsByDriver: [],
	repos: [{ repoKey: "github.com/acme/app", aiLinesWritten: 10000, aiLinesReworked: 1000, reworkEvents: 22, findings: 12 }],
	settings,
};
const personCode = [
	{ dimension: "person" as const, key: "ana", aiLinesWritten: 6000, aiLinesReworked: 300, reworkEvents: 10, reworkRate: 0.05 },
	{ dimension: "person" as const, key: "bob", aiLinesWritten: 4000, aiLinesReworked: 700, reworkEvents: 12, reworkRate: 0.175 },
	{ dimension: "vendor" as const, key: "claude-code", aiLinesWritten: 10000, aiLinesReworked: 1000, reworkEvents: 22, reworkRate: 0.1 },
];
const report = { byPerson: { rows: [{ key: "ana", seatCost: 200 }, { key: "bob", seatCost: 200 }, { key: "cara", seatCost: 200 }, { key: "unknown", seatCost: 999 }] } };
const directory = new Map([
	["ana", { department: "Platform", displayName: "Ana Lima" }],
	["bob", { department: "Platform", displayName: "" }],
]);
// Seats 600, vendor API bill 1000, cloud AI 400: the shared definition.
const aiCost = { ...actualSpend({ seatCost: 600, chargedCost: 50, apiBilled: 1000, scoped: false, cloudAi: 400 }), apiConnected: true, cloudConnected: true };

describe("assemble", () => {
	it("takes Cost of AI and its parts from the shared total, not from the month's invoice", () => {
		const invoiced = { ...reconciliation, seats: { actual: 1800, configured: 60, variance: 1740 } };
		const s = assemble({ reconciliation: invoiced, cloud, code, personCode, report, directory, settings, window, aiCost } as never);
		expect(s.ai.billedSeats).toBe(600);
		expect(s.ai.total).toBe(aiCost.total);
		const estimated = { ...actualSpend({ seatCost: 60, chargedCost: 25, apiBilled: null, scoped: false, cloudAi: null }), apiConnected: false, cloudConnected: false };
		const e = assemble({ reconciliation, cloud, code, personCode, report, directory, settings, window, aiCost: estimated } as never);
		expect(e.ai).toMatchObject({ billedSeats: 60, billedApi: 25, cloudAiServices: 0, total: 85, apiEstimated: true });
	});

	it("joins a person named by email to the directory user with that sign-in, not a second row", () => {
		const named = new Map([
			["ana", { department: "Platform", displayName: "Ana Lima", upn: "ana.lima@acme.example" }],
			["bob", { department: "Platform", displayName: "", upn: "" }],
		]);
		const byEmail = { ...reconciliation, byPerson: [...reconciliation.byPerson, { userName: "Ana.Lima@acme.example", keys: 1, actual: 50, estimate: 0, variance: 50, variancePct: null }, { userName: "zed@acme.example", keys: 1, actual: 5, estimate: 0, variance: 5, variancePct: null }] };
		const s = assemble({ reconciliation: byEmail, cloud, code, personCode, report, directory: named, settings, window, aiCost } as never);
		expect(s.people.filter((p) => p.displayName === "Ana Lima")).toHaveLength(1);
		expect(s.people.find((p) => p.userName === "ana")!.apiSpend).toBe(750);
		expect(s.people.some((p) => p.userName.toLowerCase() === "ana.lima@acme.example")).toBe(false);
		// Nobody in the directory with that sign-in: kept as given.
		expect(s.people.find((p) => p.userName === "zed@acme.example")!.apiSpend).toBe(5);
	});

	it("names people by the directory's display name where it has one", () => {
		const s = assemble({ reconciliation, cloud, code, personCode, report, directory, settings, window, aiCost } as never);
		expect(s.people.find((p) => p.userName === "ana")!.displayName).toBe("Ana Lima");
		expect(s.people.find((p) => p.userName === "bob")!.displayName).toBe("");
		expect(s.people.find((p) => p.userName === "cara")!.displayName).toBe("");
	});

	it("joins bills, seats, code and fixes by person, and rolls them up by department", () => {
		const s = assemble({ reconciliation, cloud, code, personCode, report, directory, settings, window, aiCost } as never);

		expect(s.ai).toEqual({ billedApi: 1000, billedSeats: 600, estimateApi: 800, variancePct: 0.2, cloudAiServices: 400, total: 2000, apiEstimated: false, vendorsConnected: true });
		expect(s.code.aiLinesKept).toBe(9000);
		// (2000 cost of AI + 6000 fixing) / 9000 kept lines
		expect(s.code.costPerKeptLine).toBeCloseTo(0.89, 2);

		const ana = s.people.find((p) => p.userName === "ana")!;
		expect(ana).toMatchObject({ department: "Platform", seatCost: 200, apiSpend: 700, apiSpendIsEstimate: false, aiLinesWritten: 6000, aiLinesReworked: 300, reworkRate: 0.05 });
		expect(ana.reworkCost).toBe(1800); // 300 lines × 3 min / 60 × 120
		expect(ana.costOfAi).toBe(2700);
		expect(ana.costPerKeptLine).toBeCloseTo(0.47, 2);

		const bob = s.people.find((p) => p.userName === "bob")!;
		expect(bob).toMatchObject({ apiSpend: 300, apiSpendIsEstimate: true, aiLinesReworked: 700 });

		const cara = s.people.find((p) => p.userName === "cara")!;
		expect(cara).toMatchObject({ seatCost: 200, apiSpend: 0, aiLinesWritten: 0, reworkRate: null, costOfAi: 200, costPerKeptLine: null, department: "" });
		expect(s.people.find((p) => p.userName === "unknown")).toBeUndefined();

		expect(s.people.map((p) => p.userName)).toEqual(["bob", "ana", "cara"]); // by cost of AI, descending
		expect(s.departments).toEqual([
			{ department: "Platform", people: 2, seatCost: 400, apiSpend: 1000, aiLinesWritten: 10000, aiLinesReworked: 1000, reworkCost: 6000, costOfAi: 7400 },
			{ department: "", people: 1, seatCost: 200, apiSpend: 0, aiLinesWritten: 0, aiLinesReworked: 0, reworkCost: 0, costOfAi: 200 },
		]);
		expect(s.repos).toEqual(code.repos);
	});

	it("shows hours, not money, when no rate is set", () => {
		const s = assemble({ reconciliation, cloud, code: { ...code, reworkCost: null }, personCode, report, directory, settings: { ...settings, hourlyRate: 0 }, window, aiCost } as never);
		expect(s.code.reworkCost).toBeNull();
		expect(s.people[0].reworkCost).toBeNull();
		expect(s.departments[0].reworkCost).toBeNull();
	});
});
