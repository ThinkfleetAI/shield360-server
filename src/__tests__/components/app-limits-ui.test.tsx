/** @jest-environment jsdom */
// SHIELD: app limits (SaaS) — on screen: Free's /agents is the applications
// list (no agents), with how many more apps the plan does not show; Settings
// → Billing lists the refused apps with Add apps (paid tiers) and Upgrade.
import { render, screen, waitFor } from "@testing-library/react";

jest.mock("next/link", () => ({
	__esModule: true,
	default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));
jest.mock("next/navigation", () => ({
	usePathname: () => "/agents",
	useRouter: () => ({ replace: jest.fn() }),
	useSearchParams: () => new URLSearchParams(),
}));
const mockNarrowed = jest.fn();
jest.mock("@/features/module-access", () => ({ useModuleAccess: () => ({ narrowedModuleFor: mockNarrowed }) }));
jest.mock("posthog-js/react", () => ({ usePostHog: () => null }));

import AgentsPage from "@/app/(playground)/agents/page";
import AppLimitsPanel from "@/components/base316/app-limits-panel";
import getMessage from "@/constants/messages";

const respond = (body: unknown) => (global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => body });

beforeEach(() => {
	global.fetch = jest.fn() as unknown as typeof fetch;
	mockNarrowed.mockReturnValue("security");
});

describe("/agents without Security", () => {
	it("lists the applications only, and says how many more the plan does not show", async () => {
		respond({
			data: [{ name: "checkout", environments: ["production"], models: ["gpt-4o"], providers: [], requests24h: 12, sdkLanguage: "python", firstSeen: "", lastSeen: "2026-10-28T00:00:00Z", counted: true }],
			nextCursor: null,
			applicationsOnly: { limit: 1, hidden: 2 },
		});
		render(<AgentsPage />);
		await waitFor(() => expect(screen.getByTestId("applications-only-table")).toBeTruthy());
		expect(screen.getAllByTestId("applications-only-row")).toHaveLength(1);
		expect(screen.getByText("checkout")).toBeTruthy();
		expect(screen.getByText("Counted this month")).toBeTruthy();
		expect(screen.getByTestId("applications-only-hidden").textContent).toContain("2 more applications are not shown: your plan includes 1 production app.");
		expect(screen.getByText("Add Security").getAttribute("href")).toBe("/settings/billing");
		expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe("/api/agents?view=inventory");
	});

	it("shows the SDK set-up when nothing is connected, and an error with a retry", async () => {
		respond({ data: [], nextCursor: null, applicationsOnly: { limit: 1, hidden: 0 } });
		const { unmount } = render(<AgentsPage />);
		await waitFor(() => expect(screen.getByText(getMessage().AGENTS_NO_SDK_AGENTS_TITLE)).toBeTruthy());
		unmount();
		(global.fetch as jest.Mock).mockResolvedValue({ ok: false, json: async () => ({}) });
		render(<AgentsPage />);
		await waitFor(() => expect(screen.getByTestId("applications-only-error")).toBeTruthy());
	});
});

describe("Settings → Billing", () => {
	const view = {
		month: "2026-10",
		limit: 3,
		used: 3,
		tier: "team",
		addOnsAvailable: true,
		apps: [{ name: "a", source: "ingest", admittedAt: "" }],
		refused: [{ name: "search", refusedSpans: 42, firstRefusedAt: "2026-10-10T00:00:00Z", lastRefusedAt: "2026-10-11T00:00:00Z" }],
	};

	it("lists the refused apps with Add apps and Upgrade", async () => {
		respond({ data: view });
		render(<AppLimitsPanel />);
		await waitFor(() => expect(screen.getByTestId("app-limits-refused")).toBeTruthy());
		expect(screen.getByText("search")).toBeTruthy();
		expect(screen.getByTestId("app-limits-used").textContent).toBe("3 of 3 counted");
		expect(screen.getByTestId("app-limits-add-apps")).toBeTruthy();
		expect(screen.getByTestId("app-limits-upgrade")).toBeTruthy();
	});

	it("offers Free an upgrade, not add-ons, and hides itself where apps are not limited", async () => {
		respond({ data: { ...view, tier: "free", limit: 1, used: 1, addOnsAvailable: false } });
		const { unmount } = render(<AppLimitsPanel />);
		await waitFor(() => expect(screen.getByTestId("app-limits-upgrade")).toBeTruthy());
		expect(screen.queryByTestId("app-limits-add-apps")).toBeNull();
		unmount();
		respond({ data: { ...view, limit: null, refused: [] } });
		const { container } = render(<AppLimitsPanel />);
		await waitFor(() => expect(screen.queryByTestId("app-limits-loading")).toBeNull());
		expect(container.textContent).toBe("");
	});
});
