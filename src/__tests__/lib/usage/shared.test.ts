/**
 * @jest-environment node
 *
 * SHIELD: usage metering — what was bought, the 90%/100% warnings, the 10%
 * buffer, company-wide terms and calendar months.
 */
import {
	bufferCeiling,
	companyWideHeadcount,
	licenseAllowances,
	meterStatus,
	monthOf,
	monthRange,
	parseCompanyWide,
	planAllowances,
	shiftMonth,
	thresholdReached,
	thresholdToAlert,
	usageWarnings,
} from "@/lib/usage/shared";

describe("meters", () => {
	it("the buffer is 10% over, rounded up, in whole numbers", () => {
		expect(bufferCeiling(100)).toBe(110);
		expect(bufferCeiling(5)).toBe(6);
		expect(bufferCeiling(1)).toBe(2);
	});

	it("levels: under 90%, from 90%, at 100%, past the buffer; unlimited without an allowance", () => {
		expect(meterStatus(89, 100).level).toBe("ok");
		expect(meterStatus(90, 100).level).toBe("warning");
		expect(meterStatus(100, 100).level).toBe("limit");
		expect(meterStatus(110, 100).level).toBe("limit");
		expect(meterStatus(111, 100)).toEqual({ used: 111, allowed: 100, ceiling: 110, percent: 111, level: "beyond_buffer" });
		expect(meterStatus(5000, null)).toEqual({ used: 5000, allowed: null, ceiling: null, percent: null, level: "unlimited" });
	});

	it("thresholds alert once each, and a jump past both alerts 100 only", () => {
		expect(thresholdReached(89, 100)).toBe(0);
		expect(thresholdReached(95, 100)).toBe(90);
		expect(thresholdReached(130, 100)).toBe(100);
		expect(thresholdToAlert(95, 100, 0)).toBe(90);
		expect(thresholdToAlert(96, 100, 90)).toBeNull();
		expect(thresholdToAlert(100, 100, 90)).toBe(100);
		expect(thresholdToAlert(140, 100, 100)).toBeNull();
		expect(thresholdToAlert(140, 100, 0)).toBe(100);
		expect(thresholdToAlert(10_000, null, 0)).toBeNull();
	});

	it("warnings name the meters at 90% or more", () => {
		expect(usageWarnings({ users: meterStatus(92, 100), apps: meterStatus(1, 10) })).toEqual([{ meter: "users", used: 92, allowed: 100, level: "warning" }]);
		expect(usageWarnings({ users: meterStatus(92, null), apps: meterStatus(12, 10) })).toEqual([{ meter: "apps", used: 12, allowed: 10, level: "beyond_buffer" }]);
	});
});

describe("allowances", () => {
	it("a license's users and apps; company-wide covers its headcount when users is absent", () => {
		expect(licenseAllowances({ users: 400, apps: 10 })).toEqual({ source: "license", users: 400, apps: 10 });
		expect(licenseAllowances({ companyWide: { headcount: 1200 } })).toEqual({ source: "license", users: 1200, apps: null, companyWide: { headcount: 1200 } });
		expect(licenseAllowances({ users: 300, companyWide: { band: "251-1000" } }).users).toBe(300);
		expect(licenseAllowances({ companyWide: { band: "25001+" } }).users).toBeNull();
	});

	it("a license without usage terms, or none, is unlimited", () => {
		expect(licenseAllowances({})).toEqual({ source: "none", users: null, apps: null });
		expect(licenseAllowances(null)).toEqual({ source: "none", users: null, apps: null });
	});

	it("the hosted plan: the most monitored-employee seats a subscription names", () => {
		const grant = (module: "finance" | "security" | "developer", seats: number | null, source: "subscription" | "grandfathered" = "subscription") => ({
			module,
			source,
			seats,
			startsAt: null,
			endsAt: null,
		});
		expect(planAllowances([grant("finance", 50), grant("security", 200), grant("developer", 900)])).toEqual({ source: "plan", users: 200, apps: null });
		expect(planAllowances([grant("developer", 900)]).users).toBeNull();
		expect(planAllowances([grant("finance", 50), grant("security", null, "grandfathered")]).users).toBeNull();
	});

	it("company-wide terms: a headcount or a band, exactly one", () => {
		expect(parseCompanyWide({ headcount: 1200 })).toEqual({ headcount: 1200 });
		expect(parseCompanyWide({ band: "1001-5000" })).toEqual({ band: "1001-5000" });
		expect(companyWideHeadcount({ band: "1001-5000" })).toBe(5000);
		for (const bad of [null, {}, { headcount: 0 }, { headcount: 1.5 }, { band: "huge" }, { headcount: 10, band: "1-250" }, [1], "1-250"]) {
			expect(parseCompanyWide(bad)).toBeNull();
		}
	});
});

describe("months", () => {
	it("are UTC calendar months", () => {
		expect(monthOf(new Date("2026-10-31T23:59:59Z"))).toBe("2026-10");
		expect(monthRange("2026-12")).toEqual({ start: new Date("2026-12-01T00:00:00Z"), end: new Date("2027-01-01T00:00:00Z") });
		expect(shiftMonth("2026-01", 1)).toBe("2025-12");
		expect(shiftMonth("2026-01", 12)).toBe("2025-01");
		expect(() => monthRange("2026-13")).toThrow();
	});
});
