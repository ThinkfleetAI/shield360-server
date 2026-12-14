/** @jest-environment jsdom */
// SHIELD: four-pillar billing — Settings → Billing's usage per area: loading,
// error with retry, self-hosted "All features included" with no meters, and
// the SaaS view with included vs used, the estimated overage and the banners.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import PillarUsage from "@/components/base316/pillar-usage";
import getMessage from "@/constants/messages";
import { buildPillarUsageView } from "@/lib/billing/pillars";

const respond = (body: unknown, ok = true) => (global.fetch as jest.Mock).mockResolvedValue({ ok, json: async () => body });

beforeEach(() => {
	global.fetch = jest.fn() as unknown as typeof fetch;
});

it("self-hosted: all features included, no meters", async () => {
	respond({ data: { mode: "self_hosted" } });
	render(<PillarUsage />);
	await waitFor(() => expect(screen.getByTestId("pillar-usage-self-hosted")).toBeTruthy());
	expect(screen.getByText(getMessage().PILLAR_USAGE_SELF_HOSTED_TITLE)).toBeTruthy();
	expect(screen.queryByTestId("pillar-meter-spans")).toBeNull();
	expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe("/api/billing/pillar-usage");
});

it("SaaS: included against used, the overage labeled estimated, and the protected-apps banner", async () => {
	const view = buildPillarUsageView({
		month: "2026-11",
		tier: "team",
		free: false,
		modules: ["developer", "observability", "security"],
		meters: {
			spans: { used: 2_000_000, included: 1_000_000, projected: 4_000_000 },
			logGb: { used: 1, included: 10, projected: 2 },
			metricSamples: { used: 0, included: 100_000_000, projected: null },
			protectedApps: { used: 5, included: 3, projected: 5 },
			computers: { used: 1, included: 5, projected: 1 },
		},
		protectedApps: ["checkout", "search"],
	});
	respond({ data: view });
	render(<PillarUsage />);
	await waitFor(() => expect(screen.getByTestId("pillar-usage")).toBeTruthy());
	expect(screen.getByTestId("pillar-meter-spans").getAttribute("data-state")).toBe("over");
	expect(screen.getByTestId("pillar-meter-spans").textContent).toContain("2,000,000 of 1,000,000 included");
	expect(screen.getByTestId("pillar-meter-protectedApps").textContent).toContain("$38.00 overage (estimated)");
	expect(screen.getByTestId("pillar-usage-total").textContent).toContain("$39.50");
	expect(screen.getByTestId("pillar-banner-protected_apps_over")).toBeTruthy();
	expect(screen.getByTestId("pillar-finance").getAttribute("data-held")).toBe("false");
	expect(screen.getByTestId("pillar-protected-apps").textContent).toContain("checkout, search");
	expect(screen.getByTestId("pillar-usage-estimated")).toBeTruthy();
});

it("Free near its cap: the warning banner and no overage", async () => {
	const view = buildPillarUsageView({
		month: "2026-11",
		tier: "free",
		free: true,
		modules: ["developer", "observability"],
		meters: {
			spans: { used: 100_000, included: 100_000, projected: 300_000 },
			logGb: { used: 0, included: 1, projected: null },
			metricSamples: { used: 0, included: 10_000_000, projected: null },
			protectedApps: { used: 0, included: 1, projected: 0 },
			computers: { used: 0, included: 1, projected: 0 },
		},
	});
	respond({ data: view });
	render(<PillarUsage />);
	await waitFor(() => expect(screen.getByTestId("pillar-banner-free_cap_reached")).toBeTruthy());
	expect(screen.getByTestId("pillar-usage-total").textContent).toBe(getMessage().PILLAR_USAGE_NO_OVERAGE);
});

it("an error offers a retry", async () => {
	respond({}, false);
	render(<PillarUsage />);
	await waitFor(() => expect(screen.getByTestId("pillar-usage-error")).toBeTruthy());
	respond({ data: { mode: "self_hosted" } });
	fireEvent.click(screen.getByText(getMessage().PILLAR_USAGE_RETRY));
	await waitFor(() => expect(screen.getByTestId("pillar-usage-self-hosted")).toBeTruthy());
});

it("annual: says usage is billed once at the year's end, shows the year to date and this month, and the year-end projection", async () => {
	const view = buildPillarUsageView({
		month: "2026-11",
		tier: "team",
		free: false,
		interval: "annual",
		periodStart: "2026-03-01",
		periodEnd: "2027-03-01",
		modules: ["developer", "observability"],
		meters: {
			spans: { used: 10_000_000, included: 12_000_000, projected: 14_000_000, monthToDate: 900_000 },
			logGb: { used: 1, included: 120, projected: 2, monthToDate: 0.5 },
			metricSamples: { used: 0, included: 1_200_000_000, projected: null, monthToDate: 0 },
			protectedApps: { used: 0, included: 3, projected: 0 },
			computers: { used: 0, included: 5, projected: 0 },
		},
	});
	respond({ data: view });
	render(<PillarUsage />);
	await waitFor(() => expect(screen.getByTestId("pillar-usage-annual")).toBeTruthy());
	const m = getMessage();
	expect(screen.getByTestId("pillar-usage-annual").textContent).toBe(m.PILLAR_USAGE_ANNUAL_NOTE("2026-03-01", "2027-03-01"));
	expect(screen.getByTestId("pillar-meter-spans").textContent).toContain("10,000,000 of 12,000,000 included this year");
	expect(screen.getByTestId("pillar-meter-spans").textContent).toContain("Projected 14,000,000 by year end");
	expect(screen.getByTestId("pillar-meter-spans-month").textContent).toContain("This month: 900,000");
	expect(screen.getByTestId("pillar-banner-annual_allowance_warning")).toBeTruthy();
	expect(screen.getByTestId("pillar-usage-total").textContent).toContain("end of your annual period");
});

it("paid plan near its safety ceiling: explains it, how to raise it, and says new data is dropped once reached", async () => {
	const view = buildPillarUsageView({
		month: "2026-11",
		tier: "team",
		free: false,
		modules: ["developer", "observability"],
		meters: {
			spans: { used: 10_000_000, included: 1_000_000, projected: 12_000_000 },
			logGb: { used: 1, included: 10, projected: 2 },
			metricSamples: { used: 0, included: 100_000_000, projected: null },
			protectedApps: { used: 0, included: 3, projected: 0 },
			computers: { used: 0, included: 5, projected: 0 },
		},
		ceilings: [{ signal: "spans", ceiling: 10_000_000, used: 10_000_000, percent: 100, reached: true, periodEnd: "2026-12-01" }],
	});
	respond({ data: view });
	render(<PillarUsage />);
	await waitFor(() => expect(screen.getByTestId("pillar-ceilings")).toBeTruthy());
	const m = getMessage();
	expect(screen.getByText(m.PILLAR_CEILING_EXPLAIN)).toBeTruthy();
	expect(screen.getByTestId("pillar-ceiling-spans").getAttribute("data-reached")).toBe("true");
	expect(screen.getByTestId("pillar-ceiling-spans").textContent).toContain(m.PILLAR_CEILING_REACHED);
	expect(screen.getByTestId("pillar-banner-ceiling_reached")).toBeTruthy();
	// SaaS telemetry lives in Shield360-managed ClickHouse: no lines of its own for a customer's ClickHouse.
	expect(screen.queryByTestId("pillar-meter-spansByo")).toBeNull();
	expect(screen.queryByText(/your own ClickHouse/i)).toBeNull();
});
