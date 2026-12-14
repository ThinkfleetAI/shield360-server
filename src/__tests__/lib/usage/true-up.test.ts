/**
 * @jest-environment node
 *
 * SHIELD: usage true-up — the pure calculation behind Settings → True-up:
 * the 10% buffer rounded up, the peak month per quarter (the super admin
 * flag's own function), nothing due within the buffer, company-wide and
 * unlimited terms, quarter boundaries, missing months, and the CSV.
 */
import { quarterTrueUp } from "@/lib/usage/reporting-shared";
import type { UsageMonthView } from "@/lib/usage/shared";
import { quarterEndDate, trueUpCsv, trueUpView, type TrueUpInput, type TrueUpTerms } from "@/lib/usage/true-up";

const row = (month: string, monitoredPeople: number, productionApps = 1, over: Partial<UsageMonthView> = {}): UsageMonthView => ({
	month,
	monitoredPeople,
	peopleBySource: { machine: monitoredPeople, browser: 0, gateway: 0 },
	unattributedPeople: 0,
	productionApps,
	appCalls: 100,
	apps: [],
	final: true,
	computedAt: "2026-11-02T00:41:00.000Z",
	...over,
});

const NOW = new Date("2026-11-15T12:00:00Z"); // Q4 2026: Oct, Nov, Dec. Previous: Q3 (Jul, Aug, Sep).
const terms = (over: Partial<TrueUpTerms> = {}): TrueUpTerms => ({ source: "license", users: 100, apps: 10, ...over });
const input = (months: UsageMonthView[], over: Partial<TrueUpInput> = {}): TrueUpInput => ({
	now: NOW,
	channel: "self-hosted",
	scope: "deployment",
	terms: terms(),
	months,
	contractEndsAt: "2027-06-30T00:00:00.000Z",
	...over,
});

describe("the buffer", () => {
	it("is licensed + 10%, rounded up to a whole number", () => {
		expect(trueUpView(input([])).users).toEqual({ applies: "applies", licensed: 100, allowed: 110 });
		expect(trueUpView(input([], { terms: terms({ users: 15, apps: 3 }) })).users.allowed).toBe(17);
		expect(trueUpView(input([], { terms: terms({ users: 15, apps: 3 }) })).apps.allowed).toBe(4);
		expect(trueUpView(input([], { terms: terms({ users: 1, apps: 1 }) })).users.allowed).toBe(2);
	});

	it("is not due within the buffer, and adds peak − licensed past it", () => {
		const within = trueUpView(input([row("2026-10", 105), row("2026-11", 110)]));
		expect(within.quarters[0].users).toMatchObject({ peak: 110, peakMonth: "2026-11", allowed: 110, over: false, additional: 0 });
		expect(within.quarters[0].due).toBe(false);

		const over = trueUpView(input([row("2026-10", 111), row("2026-11", 108)]));
		expect(over.quarters[0].users).toMatchObject({ peak: 111, peakMonth: "2026-10", over: true, additional: 11 });
		expect(over.quarters[0].due).toBe(true);
	});

	it("judges apps on their own", () => {
		const view = trueUpView(input([row("2026-10", 50, 12)]));
		expect(view.quarters[0].users.over).toBe(false);
		expect(view.quarters[0].apps).toMatchObject({ peak: 12, allowed: 11, over: true, additional: 2 });
		expect(view.quarters[0].due).toBe(true);
	});
});

describe("the peak month", () => {
	it("is the quarter's highest month, the earliest on a tie, and matches the super admin flag", () => {
		const months = [row("2026-12", 120), row("2026-10", 130), row("2026-11", 130)];
		const view = trueUpView(input(months, { now: new Date("2026-12-20T00:00:00Z") }));
		expect(view.quarters[0].users).toMatchObject({ peak: 130, peakMonth: "2026-10" });
		const flag = quarterTrueUp("2026-Q4", months, { users: 100, apps: 10 });
		expect(flag).toMatchObject({ peakPeople: 130, peakPeopleMonth: "2026-10", due: true });
		expect(view.quarters[0].due).toBe(flag.due);
	});
});

describe("quarters", () => {
	it("are the current and previous calendar quarters, with review on the quarter's last day", () => {
		const view = trueUpView(input([row("2026-09", 500), row("2026-10", 90)]));
		expect(view.quarters.map((q) => q.quarter)).toEqual(["2026-Q4", "2026-Q3"]);
		expect(view.quarters[0]).toMatchObject({ inProgress: true, reviewDate: "2026-12-31", upcomingMonths: ["2026-12"] });
		expect(view.quarters[1]).toMatchObject({ inProgress: false, reviewDate: "2026-09-30", upcomingMonths: [] });
		// September (Q3) far over does not make Q4 due.
		expect(view.quarters[0].due).toBe(false);
		expect(view.quarters[1].due).toBe(true);
		expect(view.quarters[1].users.additional).toBe(400);
		expect(view.nextReviewDate).toBe("2026-12-31");
	});

	it("crosses the year end", () => {
		const view = trueUpView(input([row("2026-12", 200), row("2027-01", 90)], { now: new Date("2027-01-03T00:00:00Z") }));
		expect(view.quarters.map((q) => q.quarter)).toEqual(["2027-Q1", "2026-Q4"]);
		expect(view.quarters[0].due).toBe(false);
		expect(view.quarters[1]).toMatchObject({ due: true, reviewDate: "2026-12-31" });
		expect(view.nextReviewDate).toBe("2027-03-31");
		expect(quarterEndDate("2028-Q1")).toBe("2028-03-31");
	});

	it("lists months with no count, and judges on the months it has", () => {
		const view = trueUpView(input([row("2026-08", 120)]));
		expect(view.quarters[1]).toMatchObject({ missingMonths: ["2026-07", "2026-09"], due: true });
		expect(view.quarters[0]).toMatchObject({ missingMonths: ["2026-10", "2026-11"], due: false });
		expect(view.quarters[0].users).toMatchObject({ peak: null, peakMonth: null, over: false, additional: 0 });
	});

	it("ignores months after now", () => {
		const view = trueUpView(input([row("2026-12", 999)]));
		expect(view.quarters[0].users.peak).toBeNull();
		expect(view.history.find((h) => h.month === "2026-12")).toBeUndefined();
	});
});

describe("terms", () => {
	it("company-wide: no user true-up whatever the count, apps still trued up", () => {
		const view = trueUpView(input([row("2026-10", 5000, 20)], { terms: { source: "license", users: null, apps: 10, companyWide: { band: "251-1000" } } }));
		expect(view.users).toEqual({ applies: "company_wide", licensed: null, allowed: null });
		expect(view.companyWide).toEqual({ terms: { band: "251-1000" }, headcount: 1000 });
		expect(view.quarters[0].users).toMatchObject({ applies: "company_wide", over: false, additional: 0, peak: 5000 });
		expect(view.quarters[0].apps).toMatchObject({ over: true, additional: 10 });
		expect(view.quarters[0].due).toBe(true);
	});

	it("unlimited: nothing to true up", () => {
		const view = trueUpView(input([row("2026-10", 100_000, 500)], { terms: { source: "none", users: null, apps: null } }));
		expect(view.users.applies).toBe("unlimited");
		expect(view.apps.applies).toBe("unlimited");
		expect(view.quarters.every((q) => !q.due)).toBe(true);
		expect(view.quarters[0].users).toMatchObject({ peak: 100_000, allowed: null, additional: 0 });
	});

	it("a hosted plan's seats are the users quantity; apps have no plan quantity", () => {
		const view = trueUpView(input([row("2026-10", 30, 4)], { channel: "hosted", scope: "organisation", terms: { source: "plan", users: 25, apps: null } }));
		expect(view.quarters[0].users).toMatchObject({ allowed: 28, over: true, additional: 5 });
		expect(view.apps.applies).toBe("unlimited");
	});
});

describe("history and latest month", () => {
	it("has a row for each of the last 12 months, oldest first, empty where not counted", () => {
		const view = trueUpView(input([row("2026-11", 40, 2, { final: false }), row("2025-11", 9), row("2025-12", 10)]));
		expect(view.history).toHaveLength(12);
		expect(view.history[0].month).toBe("2025-12");
		expect(view.history[11]).toMatchObject({ month: "2026-11", monitoredPeople: 40, final: false });
		expect(view.history[1]).toEqual({ month: "2026-01", monitoredPeople: null, productionApps: null, appCalls: null, final: null });
	});

	it("takes people by source from the counts, and applications from the organization's own rows", () => {
		const measured = [row("2026-11", 40, 3, { peopleBySource: { machine: 20, browser: 25, gateway: 5 }, apps: [{ name: "other-org-app", calls: 9 }] })];
		const own = [
			row("2026-11", 10, 2, {
				apps: Array.from({ length: 12 }, (_, i) => ({ name: `app-${i}`, calls: i })),
			}),
		];
		const view = trueUpView(input(measured, { appMonths: own }));
		expect(view.latest).toMatchObject({ month: "2026-11", monitoredPeople: 40, peopleBySource: { machine: 20, browser: 25, gateway: 5 } });
		expect(view.topApps?.apps).toHaveLength(10);
		expect(view.topApps?.apps[0]).toEqual({ name: "app-11", calls: 11 });
		expect(JSON.stringify(view.topApps)).not.toContain("other-org-app");
	});

	it("has no latest month before the first count", () => {
		const view = trueUpView(input([]));
		expect(view.latest).toBeNull();
		expect(view.topApps).toBeNull();
		expect(view.history.every((h) => h.monitoredPeople === null)).toBe(true);
	});
});

describe("CSV", () => {
	const headers = { month: "Month", people: "People", licensedUsers: "Licensed people", allowedUsers: "Allowed, people", apps: "Apps", licensedApps: "L apps", allowedApps: "A apps", calls: "Calls", final: "=Final" };

	it("has a header and one line per month, quoting and defusing what needs it", () => {
		const csv = trueUpCsv(trueUpView(input([row("2026-11", 40, 2)])), headers, "yes", "no");
		const lines = csv.trimEnd().split("\r\n");
		expect(lines).toHaveLength(13);
		expect(lines[0]).toBe('Month,People,Licensed people,"Allowed, people",Apps,L apps,A apps,Calls,\'=Final');
		expect(lines[12]).toBe("2026-11,40,100,110,2,10,11,100,yes");
		expect(lines[1]).toBe("2025-12,,100,110,,10,11,,");
	});

	it("leaves the limits empty where there are none", () => {
		const csv = trueUpCsv(trueUpView(input([row("2026-11", 40, 2)], { terms: { source: "none", users: null, apps: null } })), headers, "yes", "no");
		expect(csv.trimEnd().split("\r\n")[12]).toBe("2026-11,40,,,2,,,100,yes");
	});
});
