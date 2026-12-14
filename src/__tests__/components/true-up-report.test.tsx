/** @jest-environment jsdom */
import { fireEvent, render, screen, within } from "@testing-library/react";
import TrueUpReport, { type TrueUpPayload } from "@/components/(playground)/settings/usage/true-up-report";
import { withoutCloudOnly } from "@/components/(playground)/sidebar/use-nav-items";
import { SIDEBAR_ITEMS_V2 } from "@/constants/sidebar-v2";
import type { SidebarItemProps, SidebarSection } from "@/types/sidebar";
import type { UsageMonthView } from "@/lib/usage/shared";
import { trueUpView, type TrueUpInput } from "@/lib/usage/true-up";

// SHIELD: usage true-up — Settings → True-up on screen: loading, failed
// (with retry), nothing counted yet, the quarters with a true-up due and
// what it adds, company-wide terms, the CSV export, hosted and self-hosted
// reporting, and the Settings entry shown only where something is bought.

jest.mock("recharts", () => {
	const Stub = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
	return { Bar: Stub, ComposedChart: Stub, CartesianGrid: Stub, Legend: Stub, Line: Stub, ResponsiveContainer: Stub, Tooltip: Stub, XAxis: Stub, YAxis: Stub };
});
jest.mock("sonner", () => ({ toast: { loading: jest.fn(), success: jest.fn(), error: jest.fn() } }));
const mockFetch = { state: { data: null as unknown, error: null as unknown, isLoading: false }, fireRequest: jest.fn() };
jest.mock("@/utils/hooks/useFetchWrapper", () => ({
	__esModule: true,
	default: () => ({ ...mockFetch.state, fireRequest: mockFetch.fireRequest }),
}));

const row = (month: string, monitoredPeople: number, productionApps: number): UsageMonthView => ({
	month,
	monitoredPeople,
	peopleBySource: { machine: 80, browser: 60, gateway: 10 },
	unattributedPeople: 3,
	productionApps,
	appCalls: 1234,
	apps: [{ name: "claims-bot", calls: 900 }],
	final: true,
	computedAt: "2026-11-02T00:41:00.000Z",
});

const payload = (over: Partial<TrueUpInput> = {}, extra: Partial<TrueUpPayload> = {}): TrueUpPayload => ({
	...trueUpView({
		now: new Date("2026-11-15T00:00:00Z"),
		channel: "self-hosted",
		scope: "deployment",
		terms: { source: "license", users: 100, apps: 10 },
		months: [row("2026-08", 90, 4), row("2026-10", 120, 5), row("2026-11", 104, 6)],
		contractEndsAt: "2027-06-30T00:00:00.000Z",
		...over,
	}),
	reporting: null,
	canDownloadStatement: false,
	...extra,
});

beforeEach(() => {
	mockFetch.fireRequest.mockReset();
	mockFetch.state = { data: null, error: null, isLoading: false };
});

describe("Settings → True-up", () => {
	it("loads /api/usage/true-up and shows a loading state", () => {
		mockFetch.state.isLoading = true;
		render(<TrueUpReport />);
		expect(mockFetch.fireRequest).toHaveBeenCalledWith(expect.objectContaining({ url: "/api/usage/true-up", requestType: "GET" }));
		expect(screen.getByTestId("true-up-loading")).toBeTruthy();
	});

	it("shows a failure with retry", () => {
		mockFetch.state.error = "boom";
		render(<TrueUpReport />);
		expect(screen.getByTestId("true-up-error")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		expect(mockFetch.fireRequest).toHaveBeenCalledTimes(2);
	});

	it("says nothing has been counted yet, still showing the terms", () => {
		mockFetch.state.data = payload({ months: [] });
		render(<TrueUpReport />);
		expect(screen.getByTestId("true-up-empty").textContent).toContain("nothing has been counted yet");
		expect(screen.getByTestId("true-up-terms-users").textContent).toContain("110");
		expect(screen.queryByTestId("true-up-history")).toBeNull();
	});

	it("shows the quarters, the true-up due and what it adds, never backdated, at the locked rate", () => {
		mockFetch.state.data = payload();
		render(<TrueUpReport />);
		const current = screen.getByTestId("true-up-quarter-2026-Q4");
		expect(current.textContent).toContain("Q4 2026 (this quarter, so far)");
		const users = within(current).getByTestId("true-up-quarter-users");
		expect(users.textContent).toContain("True-up due");
		expect(users.textContent).toContain("Adds 20 monitored people from the next period on.");
		expect(within(current).getByTestId("true-up-quarter-apps").textContent).toContain("Within what is included");
		const previous = screen.getByTestId("true-up-quarter-2026-Q3");
		expect(previous.textContent).toContain("Not counted:");
		const terms = screen.getByTestId("true-up-terms").textContent;
		expect(terms).toContain("never backdated");
		expect(terms).toContain("charged at your locked rate");
		expect(terms).toContain("Next true-up review");
		expect(screen.getByTestId("true-up-chart-users").getAttribute("aria-label")).toContain("Licensed 100, included up to 110");
		expect(screen.getByTestId("true-up-history").querySelectorAll("tbody tr")).toHaveLength(12);
		expect(screen.getByTestId("true-up-latest").textContent).toContain("claims-bot");
	});

	it("company-wide: says no user true-up applies", () => {
		mockFetch.state.data = payload({ terms: { source: "license", users: null, apps: 10, companyWide: { band: "251-1000" } } });
		render(<TrueUpReport />);
		expect(screen.getByTestId("true-up-company-wide").textContent).toContain("no true-up applies to monitored people");
		expect(screen.getByTestId("true-up-terms-users").textContent).toContain("Covered company-wide");
		expect(within(screen.getByTestId("true-up-quarter-2026-Q4")).getByTestId("true-up-quarter-users").textContent).toContain("No true-up");
	});

	it("exports the monthly table as CSV", () => {
		const createObjectURL = jest.fn(() => "blob:csv");
		Object.assign(URL, { createObjectURL, revokeObjectURL: jest.fn() });
		const click = jest.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
		mockFetch.state.data = payload();
		render(<TrueUpReport />);
		fireEvent.click(screen.getByTestId("true-up-export"));
		expect(createObjectURL).toHaveBeenCalledTimes(1);
		expect(click).toHaveBeenCalledTimes(1);
		click.mockRestore();
	});

	it("self-hosted: last report sent and the statement download for license admins", () => {
		mockFetch.state.data = payload({}, { reporting: { state: "on", destination: "portal.shield360.ai", lastSentAt: "2026-11-14T00:23:00.000Z", lastSentMonth: "2026-11", lastAttemptAt: null, lastError: null, nextAttemptAt: null, keyFingerprint: null, keyPinned: false }, canDownloadStatement: true });
		render(<TrueUpReport />);
		const card = screen.getByTestId("true-up-reporting");
		expect(card.textContent).toContain("Last sent");
		expect(within(card).getByTestId("true-up-statement-download")).toBeTruthy();
	});

	it("hosted: counts are reported automatically, no download", () => {
		mockFetch.state.data = payload({ channel: "hosted", scope: "organisation", terms: { source: "plan", users: 100, apps: null } });
		render(<TrueUpReport />);
		const card = screen.getByTestId("true-up-reporting");
		expect(card.textContent).toContain("reported to Shield360 automatically");
		expect(within(card).queryByTestId("true-up-statement-download")).toBeNull();
		expect(screen.getByTestId("true-up-terms").textContent).toContain("Plan renews");
	});
});

describe("the Settings entry", () => {
	const links = (items: SidebarItemProps[]) =>
		(items.find((item): item is SidebarSection => item.type === "section" && item.page === "/settings")?.groups || []).flatMap((group) =>
			group.children.map((child) => child.link)
		);

	it("shows in the hosted edition and where a license is required, not elsewhere or in the demo", () => {
		expect(links(withoutCloudOnly(SIDEBAR_ITEMS_V2, true, false, false, false))).toContain("/settings/true-up");
		expect(links(withoutCloudOnly(SIDEBAR_ITEMS_V2, false, true, false, false))).toContain("/settings/true-up");
		expect(links(withoutCloudOnly(SIDEBAR_ITEMS_V2, false, false, false, false))).not.toContain("/settings/true-up");
		expect(links(withoutCloudOnly(SIDEBAR_ITEMS_V2, true, false, true, false))).not.toContain("/settings/true-up");
	});
});
