/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import Sidebar from "@/components/(playground)/sidebar";
import HubTabs from "@/components/(playground)/hub-tabs";
import { NavVersionProvider } from "@/components/(playground)/sidebar/nav-version";
import { SidebarLayoutProvider, useSidebarLayout } from "@/components/(playground)/sidebar-layout-context";
import { DemoProvider } from "@/components/(playground)/demo/demo-banner";
import { moduleAccessOf } from "@/lib/modules/access";
import type { DemoSnapshot } from "@/lib/demo/snapshot";
import type { SidebarItemProps } from "@/types/sidebar";
import * as en from "@/constants/messages/en";

// SHIELD: landing — Home is gone: the Security command center is the main
// page, so the sidebar has no Home link (expanded, collapsed or in the demo),
// and the command center is the Security workspace's first row.
// SHIELD: one Security command center — AI Defense is a tab of it.

let pathname = "/security";
let mockItems: SidebarItemProps[] = [];

jest.mock("next/navigation", () => ({
	usePathname: () => pathname,
	useRouter: () => ({ push: jest.fn() }),
	useSearchParams: () => new URLSearchParams(""),
}));
jest.mock("@/components/(playground)/sidebar/use-nav-items", () => ({
	...jest.requireActual("@/components/(playground)/sidebar/use-nav-items"),
	useNavItems: () => mockItems,
}));
jest.mock("@/components/(playground)/sidebar/user-actions", () => ({ __esModule: true, default: () => <button>User menu</button> }));
jest.mock("@/components/(playground)/sidebar/otter-sidebar", () => ({ __esModule: true, default: () => <div>Rex sidebar</div> }));
jest.mock("@/components/(playground)/sidebar/theme-switch", () => ({ __esModule: true, default: () => <button>Theme switch</button> }));
jest.mock("@/components/ui/tooltip", () => ({
	TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
	Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
	TooltipTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
	TooltipContent: ({ children }: { children: React.ReactNode }) => <div data-testid="tooltip">{children}</div>,
}));
jest.mock("@/components/ui/command", () => ({
	CommandDialog: ({ open, children }: { open: boolean; children: React.ReactNode }) => (open ? <div role="dialog">{children}</div> : null),
	CommandInput: ({ placeholder }: { placeholder: string }) => <input placeholder={placeholder} />,
	CommandList: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
	CommandEmpty: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
	CommandGroup: ({ children, heading }: { children: React.ReactNode; heading?: string }) => <div aria-label={heading}>{children}</div>,
	CommandItem: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const { visibleNavItems } = jest.requireActual("@/components/(playground)/sidebar/use-nav-items");

const securityMenu = (): SidebarItemProps[] =>
	visibleNavItems({
		navV2: true,
		isCloud: false,
		licenseRequired: false,
		inDemo: false,
		platformAdmin: false,
		moduleAccess: moduleAccessOf({ enforced: false, granted: ["developer", "observability", "finance", "compliance", "security"], channel: null, auditor: false, grants: [] }),
		lockedRoutePrefixes: [],
		workspace: "security",
	});

function CollapseButton() {
	const { toggleSidebar } = useSidebarLayout();
	return <button type="button" onClick={toggleSidebar}>Toggle sidebar</button>;
}

function renderShell(snapshot: DemoSnapshot | null = null) {
	return render(
		<NavVersionProvider navV2>
			<DemoProvider snapshot={snapshot}>
				<SidebarLayoutProvider>
					<CollapseButton />
					<Sidebar />
					<HubTabs />
				</SidebarLayoutProvider>
			</DemoProvider>
		</NavVersionProvider>
	);
}

const productNav = () => screen.getByRole("navigation", { name: en.SIDEBAR_PRODUCT_NAVIGATION });

beforeEach(() => {
	pathname = "/security";
	mockItems = securityMenu();
	window.localStorage.clear();
});

describe("no Home in the sidebar", () => {
	it("has no Home link; the Security command center is the open page", () => {
		renderShell();
		expect(within(productNav()).queryByRole("link", { name: "Home" })).not.toBeInTheDocument();
		expect(within(productNav()).queryAllByRole("link").map((link) => link.getAttribute("href"))).not.toContain("/home");
		expect(within(productNav()).getByRole("link", { name: en.SECURITY_OVERVIEW_TITLE })).toHaveAttribute("aria-current", "page");
	});

	it("has none in the collapsed sidebar either", () => {
		renderShell();
		fireEvent.click(screen.getByRole("button", { name: "Toggle sidebar" }));
		expect(within(productNav()).queryAllByRole("link").map((link) => link.getAttribute("href"))).not.toContain("/home");
		expect(screen.queryAllByTestId("tooltip").map((tip) => tip.textContent)).not.toContain("Home");
	});

	it("has none in the demo", () => {
		renderShell({ signUpUrl: "/login" });
		expect(within(productNav()).queryAllByRole("link").map((link) => link.getAttribute("href"))).not.toContain("/home");
	});
});

describe("the one Security command center", () => {
	const tabsNav = () => screen.getByRole("navigation", { name: en.NAV_HUB_TABS_LABEL.replace("{hub}", en.SECURITY_OVERVIEW_TITLE) });

	it("is one sidebar row, with AI Defense as a tab", () => {
		pathname = "/security";
		renderShell();
		expect(within(productNav()).queryByRole("link", { name: en.AID_NAV })).not.toBeInTheDocument();
		const tabs = within(tabsNav()).getAllByRole("link");
		expect(tabs.map((tab) => [tab.textContent, tab.getAttribute("href")])).toEqual([
			[en.NAV_TAB_OVERVIEW, "/security"],
			[en.AID_NAV, "/security/ai-defense"],
			[en.AIDR_NAV, "/security/ai-defense/containment"],
			[en.SOV_NAV, "/security/overview"],
			[en.SLV_NAV_LIVE, "/security/live"],
			[en.SJ_NAV, "/security/journey"],
		]);
		expect(within(tabsNav()).getByRole("link", { name: en.NAV_TAB_OVERVIEW })).toHaveAttribute("aria-current", "page");
	});

	it("lands a deep link into AI Defense on its tab, with the hub row lit", () => {
		pathname = "/security/ai-defense";
		renderShell();
		expect(within(tabsNav()).getByRole("link", { name: en.AID_NAV })).toHaveAttribute("aria-current", "page");
		expect(within(tabsNav()).getByRole("link", { name: en.NAV_TAB_OVERVIEW })).not.toHaveAttribute("aria-current");
		expect(within(productNav()).getByRole("link", { name: en.SECURITY_OVERVIEW_TITLE })).toHaveAttribute("aria-current", "page");
	});

	it("lands AI containment (was Rules → AI Defense) on its own tab, not AI Defense's", () => {
		pathname = "/security/ai-defense/containment";
		renderShell();
		expect(within(tabsNav()).getByRole("link", { name: en.AIDR_NAV })).toHaveAttribute("aria-current", "page");
		expect(within(tabsNav()).getByRole("link", { name: en.AID_NAV })).not.toHaveAttribute("aria-current");
	});
});
