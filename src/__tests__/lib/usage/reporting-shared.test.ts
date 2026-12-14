/**
 * @jest-environment node
 *
 * SHIELD: usage reporting — the payload rules (only counts, months, ids and
 * the version; anything else refused), the true-up arithmetic (licensed +
 * 10%, rounded up, peak month in the quarter), the stale flag (35 days), the
 * backoff and the opt-out switch.
 */
import {
	REPORT_FIELDS,
	backoffHours,
	isStale,
	parseReportPayload,
	parseStatementPayload,
	previousQuarter,
	quarterMonths,
	quarterOf,
	quarterTrueUp,
	usageReportingSwitchedOff,
} from "@/lib/usage/reporting-shared";

const report = (overrides: Record<string, unknown> = {}) => ({
	v: 1,
	kind: "report",
	licenseId: "lic_123",
	deploymentId: "s360d_AAAAAAAAAAAAAAAAAAAA",
	month: "2026-11",
	monitoredPeople: 120,
	productionApps: 4,
	appCalls: 98765,
	productVersion: "2.4.1",
	computedAt: "2026-11-10T00:41:00.000Z",
	...overrides,
});

describe("report payload", () => {
	it("accepts exactly the listed fields", () => {
		expect(parseReportPayload(report())).toEqual(report());
		expect(Object.keys(report()).every((key) => REPORT_FIELDS.includes(key))).toBe(true);
		expect(REPORT_FIELDS).not.toEqual(expect.arrayContaining(["email", "name", "organisation", "apps", "users"]));
	});

	it.each([["email", "ada@example.com"], ["organisation", "Acme"], ["apps", [{ name: "billing-bot", calls: 3 }]], ["people", ["ada@example.com"]], ["hostname", "laptop-1"]])(
		"refuses a payload carrying %s",
		(field, value) => {
			expect(parseReportPayload(report({ [field]: value }))).toBeNull();
		}
	);

	it("refuses malformed counts, months and ids", () => {
		expect(parseReportPayload(report({ monitoredPeople: -1 }))).toBeNull();
		expect(parseReportPayload(report({ productionApps: 1.5 }))).toBeNull();
		expect(parseReportPayload(report({ month: "2026-13" }))).toBeNull();
		expect(parseReportPayload(report({ computedAt: "yesterday" }))).toBeNull();
		expect(parseReportPayload(report({ deploymentId: "s360d/../x" }))).toBeNull();
		expect(parseReportPayload(report({ kind: "statement" }))).toBeNull();
		expect(parseReportPayload(report({ publicKey: "not base64!" }))).toBeNull();
	});

	it("checks a statement's months the same way, with no repeats", () => {
		const statement = {
			v: 1,
			kind: "statement",
			licenseId: "lic_123",
			deploymentId: "s360d_AAAAAAAAAAAAAAAAAAAA",
			productVersion: "2.4.1",
			publicKey: "MCowBQYDK2VwAyEAGOsh/AvR6CPa0t9YrK1mKs1x5kzr8dGf7RR+lyds++4=",
			generatedAt: "2026-11-10T08:00:00.000Z",
			months: [{ month: "2026-11", monitoredPeople: 1, productionApps: 1, appCalls: 1, computedAt: "2026-11-10T00:41:00.000Z", final: false }],
		};
		expect(parseStatementPayload(statement)).not.toBeNull();
		expect(parseStatementPayload({ ...statement, months: [...statement.months, ...statement.months] })).toBeNull();
		expect(parseStatementPayload({ ...statement, months: [{ ...statement.months[0], apps: [] }] })).toBeNull();
		expect(parseStatementPayload({ ...statement, customer: "Acme" })).toBeNull();
	});
});

describe("quarters and true-up", () => {
	it("names quarters and their months", () => {
		expect(quarterOf("2026-11")).toBe("2026-Q4");
		expect(quarterOf("2026-01")).toBe("2026-Q1");
		expect(quarterMonths("2026-Q4")).toEqual(["2026-10", "2026-11", "2026-12"]);
		expect(previousQuarter("2026-Q1")).toBe("2025-Q4");
	});

	const months = (people: number[], start = 10) => people.map((n, i) => ({ month: `2026-${String(start + i).padStart(2, "0")}`, monitoredPeople: n, productionApps: 1 }));

	it("is due only past licensed + 10%, rounded up", () => {
		// 100 licensed: up to 110 is inside the buffer.
		expect(quarterTrueUp("2026-Q4", months([90, 110, 105]), { users: 100, apps: null }).due).toBe(false);
		const over = quarterTrueUp("2026-Q4", months([90, 111, 105]), { users: 100, apps: null });
		expect(over).toMatchObject({ due: true, peopleOver: true, peakPeople: 111, peopleCeiling: 110 });
		// 15 licensed: 10% is 1.5, rounded up to 2 → ceiling 17.
		expect(quarterTrueUp("2026-Q4", months([17]), { users: 15, apps: null }).due).toBe(false);
		expect(quarterTrueUp("2026-Q4", months([18]), { users: 15, apps: null }).due).toBe(true);
	});

	it("looks at the peak month of that quarter only, and each meter on its own", () => {
		// September (Q3) far over; Q4 within.
		const rows = [...months([500], 9), ...months([100, 100, 100])];
		expect(quarterTrueUp("2026-Q4", rows, { users: 100, apps: null }).due).toBe(false);
		expect(quarterTrueUp("2026-Q3", rows, { users: 100, apps: null }).due).toBe(true);
		const apps = quarterTrueUp("2026-Q4", [{ month: "2026-12", monitoredPeople: 1, productionApps: 12 }], { users: 100, apps: 10 });
		expect(apps).toMatchObject({ due: true, appsOver: true, peopleOver: false, appsCeiling: 11 });
	});

	it("is never due where the license sets no number or nothing was reported", () => {
		expect(quarterTrueUp("2026-Q4", months([10_000]), { users: null, apps: null }).due).toBe(false);
		expect(quarterTrueUp("2026-Q4", [], { users: 1, apps: 1 })).toMatchObject({ due: false, peakPeople: null });
	});
});

describe("stale", () => {
	const now = new Date("2026-11-10T00:00:00Z");
	const daysAgo = (n: number) => new Date(now.getTime() - n * 24 * 60 * 60 * 1000);
	it("flags no report for more than 35 days", () => {
		expect(isStale(daysAgo(35), daysAgo(400), now)).toBe(false);
		expect(isStale(daysAgo(36), daysAgo(400), now)).toBe(true);
	});
	it("measures a deployment that never reported from its registration", () => {
		expect(isStale(null, daysAgo(10), now)).toBe(false);
		expect(isStale(null, daysAgo(40), now)).toBe(true);
	});
});

describe("backoff and opt-out", () => {
	it("waits 1, 2, 4 … up to 24 hours", () => {
		expect([0, 1, 2, 3, 4, 5, 6, 12].map(backoffHours)).toEqual([0, 1, 2, 4, 8, 16, 24, 24]);
	});
	it("is on unless SHIELD360_USAGE_REPORTING turns it off", () => {
		expect(usageReportingSwitchedOff({})).toBe(false);
		expect(usageReportingSwitchedOff({ SHIELD360_USAGE_REPORTING: "on" })).toBe(false);
		for (const value of ["off", "OFF", "false", "0", "no", "disabled"]) expect(usageReportingSwitchedOff({ SHIELD360_USAGE_REPORTING: value })).toBe(true);
	});
});
