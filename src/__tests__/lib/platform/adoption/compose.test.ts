/**
 * @jest-environment node
 *
 * SHIELD: adoption & ROI — the join. Active people per app and department,
 * daily/weekly/monthly; seats paid for against seats used, priced as the
 * ledger's seat lines are and reconciled with the ledger; spend per active
 * person from the ledger; time saved only from assumptions an administrator
 * set, labelled an estimate and never added to spend; and no person named
 * anywhere in the report or its exports.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), connectorDataCollector: jest.fn(), dataCollector: jest.fn() }));

import { composeAdoption, windowDays, type ComposeInput } from "@/lib/platform/adoption/compose";
import { adoptionCsv, adoptionPackModel } from "@/lib/platform/adoption/pack";
import { changedTypes, minutesFromJson, parseAssumptionsPatch } from "@/lib/platform/adoption/assumptions";
import { seatWindowCost, type TenantSubscription } from "@/lib/platform/collector/cost";

const WINDOW = { start: new Date("2026-10-01T00:00:00Z"), end: new Date("2026-10-07T23:59:59Z") };
const NOT_IN_DIRECTORY = "Not in the directory";

const SEATS: TenantSubscription = {
	id: "sub_claude",
	name: "Claude Team",
	vendor: "anthropic",
	plan: "team",
	currency: "USD",
	seatCostMonthly: 30,
	seatsPurchased: 5,
	matchTools: ["claude-code"],
	matchPlans: [],
	seatUsers: new Set(["ana.lima", "bo.chen", "cy.diaz"]),
};

function input(patch: Partial<ComposeInput> = {}): ComposeInput {
	const seatTotal = seatWindowCost(SEATS, WINDOW).total;
	return {
		window: WINDOW,
		usage: [
			{ source: "tool", app: "claude-code", plan: "team", user: "ana.lima", activity: 120, days: 5 },
			{ source: "tool", app: "claude-code", plan: "team", user: "bo.chen", activity: 30, days: 2 },
			{ source: "tool", app: "codex", plan: "", user: "dee.ekwe", activity: 10, days: 1 },
			{ source: "browser", app: "chatgpt", plan: "", user: "ana.lima", activity: 7200, days: 3 },
		],
		appStats: [
			{ source: "tool", app: "claude-code", wau: 2, mau: 3, previous: 1 },
			{ source: "tool", app: "codex", wau: 1, mau: 1, previous: 0 },
			{ source: "browser", app: "chatgpt", wau: 1, mau: 2, previous: 2 },
		],
		overall: { wau: 3, mau: 4, previous: 2 },
		daily: [
			{ day: "2026-10-01", source: "tool", app: "claude-code", users: 2 },
			{ day: "2026-10-02", source: "tool", app: "claude-code", users: 1 },
		],
		dailyOverall: [
			{ day: "2026-10-01", users: 3 },
			{ day: "2026-10-02", users: 1 },
			{ day: "2026-10-03", users: 3 },
		],
		actions: [
			{ person: "ana.lima@acme.test", agent: "claude-code", actionType: "file_edit", actions: 40 },
			{ person: "bo.chen", agent: "claude-code", actionType: "shell", actions: 60 },
		],
		subscriptions: [SEATS],
		directory: new Map([
			["ana.lima", { department: "Engineering", upn: "ana.lima@acme.test" }],
			["bo.chen", { department: "Engineering" }],
			["cy.diaz", { department: "Finance" }],
			["eve.fox", { department: "Finance" }],
		]),
		notInDirectory: NOT_IN_DIRECTORY,
		ledger: {
			total: 500,
			estimated: 50,
			currency: "USD",
			byDepartment: [
				{ key: "Engineering", label: "Engineering", amount: 300, estimated: 40 },
				{ key: NOT_IN_DIRECTORY, label: NOT_IN_DIRECTORY, amount: 20, estimated: 10 },
			],
			parts: [{ key: "seats", amount: Math.round(seatTotal * 100) / 100, basis: "contract", lines: [], href: "" }],
		},
		assumptions: { minutesPerAction: {}, updatedAt: null },
		hourlyRate: 0,
		recording: true,
		...patch,
	};
}

describe("composeAdoption", () => {
	it("counts people active per app and overall, daily on average, weekly and monthly", () => {
		const r = composeAdoption(input());
		expect(windowDays(WINDOW)).toHaveLength(7);
		expect(r.window.days).toBe(7);
		// ana, bo and dee: ana in two apps is one person.
		expect(r.totals).toMatchObject({ activeUsers: 3, previousActiveUsers: 2, wau: 3, mau: 4, dau: 1 });
		const claude = r.apps.find((a) => a.key === "tool:claude-code")!;
		expect(claude).toMatchObject({ activeUsers: 2, previousActiveUsers: 1, wau: 2, mau: 3, activity: 150, activeDaysPerUser: 3.5, activityPerUser: 75 });
		expect(claude.trend.slice(0, 3)).toEqual([2, 1, 0]);
		expect(claude.dau).toBe(0.4);
		expect(claude.stickiness).toBeCloseTo(0.133, 3);
		// Browser time is shown in hours.
		expect(r.apps.find((a) => a.key === "browser:chatgpt")).toMatchObject({ activity: 2, activityPerUser: 2 });
	});

	it("prices seats as the ledger's seat lines do, counts the unused ones, and reconciles with the ledger", () => {
		const r = composeAdoption(input());
		const [s] = r.seats;
		const cost = seatWindowCost(SEATS, WINDOW);
		// Five paid for, three held, two of the holders used a covered tool.
		expect(s).toMatchObject({ seatsPurchased: 5, seatsHeld: 3, activeHolders: 2, unusedSeats: 3 });
		expect(s.adoptionRate).toBeCloseTo(0.4);
		expect(s.seatCost).toBeCloseTo(cost.total, 2);
		// Unused: two unassigned seats plus the idle holder's seat.
		expect(s.unusedSeatCost).toBeCloseTo(cost.unassigned + cost.byUser.get("cy.diaz")!, 2);
		expect(s.costPerActiveUser).toBeCloseTo(cost.total / 2, 2);
		expect(r.totals).toMatchObject({ licensedSeats: 5, activeSeatHolders: 2, unusedSeats: 3 });
		expect(r.checks.seatsMatchLedger).toBe(true);
		// A ledger that says otherwise fails the check, visibly.
		const off = composeAdoption(input({ ledger: { ...input().ledger, parts: [{ key: "seats", amount: 1, basis: "contract", lines: [], href: "" }] } }));
		expect(off.checks.seatsMatchLedger).toBe(false);
	});

	it("does not count a seat holder whose usage is on a tool the subscription does not cover", () => {
		const r = composeAdoption(input({ usage: [{ source: "tool", app: "codex", plan: "", user: "ana.lima", activity: 5, days: 1 }] }));
		expect(r.seats[0].activeHolders).toBe(0);
	});

	it("reads spend from the ledger: per active person overall and per department, estimates marked", () => {
		const r = composeAdoption(input());
		expect(r.totals).toMatchObject({ spend: 500, spendEstimated: 50, costPerActiveUser: 166.67 });
		const eng = r.departments.find((d) => d.department === "Engineering")!;
		expect(eng).toMatchObject({ activeUsers: 2, people: 2, adoptionRate: 1, cost: 300, costEstimated: 40, costPerActiveUser: 150, responses: 150 });
		const unknown = r.departments.find((d) => d.department === NOT_IN_DIRECTORY)!;
		expect(unknown).toMatchObject({ activeUsers: 1, people: null, cost: 20 });
		const spend = r.trail.find((e) => e.figure === "AI spend")!;
		expect(spend.basis).toBe("estimate");
	});

	it("shows no department cost when the ledger splits nothing by department", () => {
		const r = composeAdoption(input({ directory: new Map(), ledger: { ...input().ledger, byDepartment: [] } }));
		expect(r.directoryConnected).toBe(false);
		expect(r.departments).toEqual([expect.objectContaining({ department: NOT_IN_DIRECTORY, activeUsers: 3, cost: null, people: null })]);
	});

	it("estimates no time saved until an administrator sets minutes", () => {
		const r = composeAdoption(input());
		expect(r.roi).toMatchObject({ configured: false, hoursSaved: 0, valueEstimate: null });
		expect(r.useCases.map((u) => [u.actionType, u.actions, u.minutes])).toEqual([
			["ai_response", 160, null],
			["shell", 60, null],
			["file_edit", 40, null],
		]);
	});

	it("estimates time saved as counted work × minutes, values it at the hourly rate, and keeps it out of spend", () => {
		const r = composeAdoption(input({ assumptions: { minutesPerAction: { ai_response: 3, file_edit: 6 }, updatedAt: "2026-10-02T00:00:00.000Z" }, hourlyRate: 100 }));
		// 160 responses × 3 min = 8 h; 40 edits × 6 min = 4 h; shell unset = 0.
		expect(r.roi).toMatchObject({ configured: true, hoursSaved: 12, valueEstimate: 1200, hourlyRate: 100 });
		expect(r.totals.spend).toBe(500);
		expect(r.apps.find((a) => a.key === "tool:claude-code")!.hoursSaved).toBe(11.5);
		// The edits were ana's (by email, the directory's sign-in name): Engineering.
		expect(r.departments.find((d) => d.department === "Engineering")!.hoursSaved).toBe(11.5);
		const hours = r.trail.find((e) => e.figure === "Time saved (estimate)")!;
		expect(hours).toMatchObject({ basis: "estimate" });
		expect(hours.inputs).toContain("160 × 3 min");
		expect(r.trail.filter((e) => e.basis === "assumption").map((e) => e.value)).toEqual(["3 min", "6 min"]);
		expect(r.trail.find((e) => e.figure === "Value of time saved (estimate)")!.inputs).toContain("$100.00");
	});

	it("says use cases lack agent actions when the organization does not record provenance", () => {
		const r = composeAdoption(input({ actions: [], recording: false }));
		expect(r.provenance).toEqual({ recording: false, actions: 0 });
		expect(r.useCases.map((u) => u.actionType)).toEqual(["ai_response"]);
	});

	it("names nobody, in the report or either export", () => {
		const r = composeAdoption(input({ assumptions: { minutesPerAction: { shell: 1 }, updatedAt: null } }));
		const csv = adoptionCsv(r);
		const pdf = JSON.stringify(adoptionPackModel(r, "Main / production (cfg_a)", new Date("2026-10-08T00:00:00Z")));
		for (const text of [JSON.stringify(r), csv, pdf]) {
			for (const person of ["ana.lima", "bo.chen", "cy.diaz", "dee.ekwe", "acme.test"]) expect(text).not.toContain(person);
		}
	});

	it("exports the calculation trail with estimates labeled, and quotes formula-looking cells", () => {
		const r = composeAdoption(input({ usage: [{ source: "tool", app: "=cmd|calc", plan: "", user: "x", activity: 1, days: 1 }] }));
		const csv = adoptionCsv(r);
		expect(csv).toContain("How these figures are calculated");
		expect(csv).toContain("Estimate");
		expect(csv).toContain("'=cmd|calc");
		expect(csv).not.toMatch(/(^|,)=cmd/m);
		const model = adoptionPackModel(r, "env", new Date());
		expect(model.sections.map((s) => s.id)).toEqual(["headline", "apps", "seats", "departments", "use-cases", "trail"]);
	});
});

describe("ROI assumptions", () => {
	it("accept known kinds with minutes from 0 to 480; 0 or null clears one", () => {
		expect(parseAssumptionsPatch({ minutesPerAction: { file_edit: 3.25, shell: 0, git: null } })).toEqual({ ok: true, value: { file_edit: 3.3 } });
		expect(parseAssumptionsPatch({ minutesPerAction: { prompts: 1 } })).toEqual({ ok: false, key: "prompts" });
		expect(parseAssumptionsPatch({ minutesPerAction: { shell: 481 } })).toEqual({ ok: false, key: "shell" });
		expect(parseAssumptionsPatch({ minutesPerAction: { shell: -1 } })).toEqual({ ok: false, key: "shell" });
		expect(parseAssumptionsPatch({ minutesPerAction: [] })).toEqual({ ok: false });
		expect(parseAssumptionsPatch(null)).toEqual({ ok: false });
	});

	it("read stored minutes defensively", () => {
		expect(minutesFromJson({ file_edit: 3, nope: 2, shell: "4", git: -1, iac: 9999 })).toEqual({ file_edit: 3 });
		expect(minutesFromJson("garbage")).toEqual({});
		expect(changedTypes({ file_edit: 3 }, { file_edit: 3, shell: 1 })).toEqual(["shell"]);
	});
});
