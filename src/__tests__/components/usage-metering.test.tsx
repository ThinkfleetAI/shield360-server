/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EnterpriseFeatureAccessProvider, EnterpriseFeatureRouteGate } from "@/components/enterprise-feature-access-provider";
import UsageMeters from "@/components/(playground)/settings/usage/usage-meters";
import type { ModuleAccessSnapshot } from "@/lib/modules/snapshot";
import { meterStatus } from "@/lib/usage/shared";

// SHIELD: usage metering — on screen: the admin banner at 90% and 100%
// (dismissible, never a lock), and the usage card's meters, buffer and
// loading, empty and failed states.

jest.mock("next/navigation", () => ({ usePathname: () => "/home", useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }) }));
jest.mock("next/link", () => ({
	__esModule: true,
	default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));
const mockFetch = { state: { data: null as unknown, error: null as unknown, isLoading: false }, fireRequest: jest.fn() };
jest.mock("@/utils/hooks/useFetchWrapper", () => ({
	__esModule: true,
	default: () => ({ ...mockFetch.state, fireRequest: mockFetch.fireRequest }),
}));

const snapshot = (over: Partial<ModuleAccessSnapshot> = {}): ModuleAccessSnapshot => ({
	enforced: true,
	granted: ["developer", "finance", "security", "compliance"],
	channel: "self-hosted",
	auditor: false,
	grants: [],
	discover: [],
	seatWarnings: [],
	usageWarnings: [],
	...over,
});

const wrap = (modules: ModuleAccessSnapshot) => (
	<EnterpriseFeatureAccessProvider snapshot={{ accounts: [], selectedAccountId: "", accessByAccountId: {}, modules }}>
		<EnterpriseFeatureRouteGate>
			<p>home</p>
		</EnterpriseFeatureRouteGate>
	</EnterpriseFeatureAccessProvider>
);

beforeEach(() => {
	window.sessionStorage.clear();
	mockFetch.fireRequest.mockReset();
	mockFetch.state = { data: null, error: null, isLoading: false };
});

describe("the usage banner", () => {
	it("warns owners and admins, links to the license, keeps the page, and can be dismissed", () => {
		render(wrap(snapshot({ usageWarnings: [{ meter: "users", used: 372, allowed: 400, level: "warning" }] })));
		expect(screen.getByText("home")).toBeTruthy();
		const banner = screen.getByTestId("usage-threshold-banner");
		expect(banner.textContent).toContain("Monitored people: 372 of 400 (near limit).");
		expect(banner.textContent).toContain("Nothing is blocked");
		expect(banner.querySelector("a")?.getAttribute("href")).toBe("/settings/license");
		fireEvent.click(screen.getByLabelText("Dismiss the usage warning"));
		expect(screen.queryByTestId("usage-threshold-banner")).toBeNull();
	});

	it("shows nothing without warnings", () => {
		render(wrap(snapshot()));
		expect(screen.queryByTestId("usage-threshold-banner")).toBeNull();
	});

	it("points the hosted plan at billing", () => {
		render(wrap(snapshot({ channel: "hosted", usageWarnings: [{ meter: "apps", used: 12, allowed: 10, level: "limit" }] })));
		expect(screen.getByTestId("usage-threshold-banner").querySelector("a")?.getAttribute("href")).toBe("/settings/billing");
	});
});

describe("the usage card", () => {
	const view = {
		month: "2026-10",
		current: {
			month: "2026-10",
			monitoredPeople: 372,
			peopleBySource: { machine: 300, browser: 250, gateway: 40 },
			unattributedPeople: 3,
			productionApps: 4,
			appCalls: 120000,
			apps: [{ name: "support-bot", calls: 100000 }],
			final: false,
			computedAt: "2026-10-19T00:41:00.000Z",
		},
		history: [],
		allowances: { source: "license", users: 400, apps: null },
		measured: { scope: "deployment", monitoredPeople: 372, productionApps: 4 },
		meters: { users: meterStatus(372, 400), apps: meterStatus(4, null) },
		warnPercent: 90,
		bufferPercent: 10,
	};

	it("loads /api/usage and shows each meter against the license, with the buffer", async () => {
		mockFetch.state = { data: view, error: null, isLoading: false };
		render(<UsageMeters />);
		await waitFor(() => expect(mockFetch.fireRequest).toHaveBeenCalledWith(expect.objectContaining({ url: "/api/usage" })));
		expect(screen.getByTestId("usage-meter-users").textContent).toContain("372 of 400 monitored people");
		expect(screen.getByTestId("usage-meter-users").textContent).toContain("Up to 440 included");
		expect(screen.getByTestId("usage-meter-apps").textContent).toContain("no limit");
		expect(screen.getByTestId("usage-meters").textContent).toContain("Up to 10% over is included");
		expect(screen.getByText("support-bot")).toBeTruthy();
	});

	// SHIELD: application logs — measured, shown, never limited.
	it("shows the logs sent this month, and says when they have not been measured", () => {
		mockFetch.state = { data: { ...view, current: { ...view.current, logBytes: 2_340_000_000 } }, error: null, isLoading: false };
		const { unmount } = render(<UsageMeters />);
		expect(screen.getByTestId("usage-log-bytes").textContent).toContain("Logs this month");
		expect(screen.getByTestId("usage-log-bytes").textContent).toContain("2.3 GB");
		unmount();
		mockFetch.state = { data: view, error: null, isLoading: false };
		render(<UsageMeters />);
		expect(screen.getByTestId("usage-log-bytes").textContent).toContain("Not measured yet");
	});

	it("says so when the month has not been counted yet, or the read failed", () => {
		mockFetch.state = { data: { ...view, current: null }, error: null, isLoading: false };
		const { unmount } = render(<UsageMeters />);
		expect(screen.getByTestId("usage-meters").textContent).toContain("has not run yet");
		unmount();
		mockFetch.state = { data: null, error: "boom", isLoading: false };
		const { unmount: unmountFailed } = render(<UsageMeters />);
		expect(screen.getByText("Usage could not be loaded.")).toBeTruthy();
		unmountFailed();
		// Settings → Licence: someone without billing.read sees nothing rather than an error.
		const { container } = render(<UsageMeters hideOnError />);
		expect(container.textContent).toBe("");
	});
});
