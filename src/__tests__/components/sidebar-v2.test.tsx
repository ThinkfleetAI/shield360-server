/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import Sidebar from "@/components/(playground)/sidebar";
import { NavVersionProvider } from "@/components/(playground)/sidebar/nav-version";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import HubTabs from "@/components/(playground)/hub-tabs";
import SettingsNav from "@/components/(playground)/settings-nav";
import {
	SidebarLayoutProvider,
	useSidebarLayout,
} from "@/components/(playground)/sidebar-layout-context";
import * as en from "@/constants/messages/en";

// Navigation v2 behind its flag: off shows the v1 sidebar unchanged, on shows
// one list under headings (v4), marks one entry per URL and names the group in
// eyebrows.

let pathname = "/home";
let searchParams = "";
let mockUserId: string | undefined = "user_a";

jest.mock("@/selectors/user", () => ({
	...jest.requireActual("@/selectors/user"),
	getCurrentUserId: () => mockUserId,
}));

jest.mock("next/navigation", () => ({
	usePathname: () => pathname,
	useRouter: () => ({ push: jest.fn() }),
	useSearchParams: () => new URLSearchParams(searchParams),
}));
jest.mock("@/components/(playground)/sidebar/user-actions", () => ({
	__esModule: true,
	default: () => <button>User menu</button>,
}));
jest.mock("@/components/(playground)/sidebar/otter-sidebar", () => ({
	__esModule: true,
	default: () => <div>Rex sidebar</div>,
}));
jest.mock("@/components/(playground)/sidebar/theme-switch", () => ({
	__esModule: true,
	default: () => <button>Theme switch</button>,
}));
jest.mock("@/components/ui/tooltip", () => ({
	TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
	Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
	TooltipTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
	TooltipContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
jest.mock("@/components/ui/command", () => ({
	CommandDialog: ({ open, children }: { open: boolean; children: React.ReactNode }) => (open ? <div role="dialog">{children}</div> : null),
	CommandInput: ({ placeholder }: { placeholder: string }) => <input placeholder={placeholder} />,
	CommandList: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
	CommandEmpty: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
	CommandGroup: ({ children, heading }: { children: React.ReactNode; heading?: string }) => <div role="group" aria-label={heading}>{children}</div>,
	CommandItem: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

function CollapseButton() {
	const { toggleSidebar } = useSidebarLayout();
	return <button type="button" onClick={toggleSidebar}>Toggle sidebar</button>;
}

function renderSidebar(navV2: boolean) {
	return render(
		<NavVersionProvider navV2={navV2}>
			<SidebarLayoutProvider>
				<CollapseButton />
				<Sidebar />
			</SidebarLayoutProvider>
		</NavVersionProvider>
	);
}

const toggleLabel = (group: string) => en.NAV_GROUP_TOGGLE.replace("{group}", group);
const nav = () => screen.getByRole("navigation", { name: en.SIDEBAR_PRODUCT_NAVIGATION });

beforeEach(() => {
	pathname = "/home";
	searchParams = "";
	window.localStorage.clear();
});

describe("sidebar with navigation v2 off", () => {
	it("shows the v1 sections and none of the v2 groups", () => {
		renderSidebar(false);
		expect(within(nav()).getByRole("button", { name: new RegExp(en.SIDEBAR_MONITOR) })).toBeInTheDocument();
		expect(within(nav()).getByRole("button", { name: new RegExp(en.SIDEBAR_DEVELOP) })).toBeInTheDocument();
		expect(screen.queryByText(en.NAV_V2_SHADOW_AI)).not.toBeInTheDocument();
	});
});

describe("sidebar with navigation v2 on", () => {
	it("lists every heading in one place, with no area switcher", () => {
		renderSidebar(true);
		for (const heading of [en.NAV_GROUP_OVERVIEW, en.NAV_GROUP_MONITORING, en.NAV_GROUP_TELEMETRY, en.NAV_GROUP_SECURITY, en.NAV_GROUP_AI_AGENTS, en.NAV_GROUP_COST, en.NAV_GROUP_GOVERNANCE, en.NAV_GROUP_MANAGE]) {
			expect(screen.getByRole("button", { name: toggleLabel(heading) })).toBeInTheDocument();
		}
		expect(within(nav()).queryByRole("group")).not.toBeInTheDocument();
	});

	it("starts with Monitoring and Security open, and Telemetry, AI agents, Cost and Governance folded", () => {
		renderSidebar(true);
		for (const heading of [en.NAV_GROUP_MONITORING, en.NAV_GROUP_SECURITY]) {
			expect(screen.getByRole("button", { name: toggleLabel(heading) })).toHaveAttribute("aria-expanded", "true");
		}
		for (const heading of [en.NAV_GROUP_TELEMETRY, en.NAV_GROUP_AI_AGENTS, en.NAV_GROUP_COST, en.NAV_GROUP_GOVERNANCE]) {
			expect(screen.getByRole("button", { name: toggleLabel(heading) })).toHaveAttribute("aria-expanded", "false");
		}
		expect(within(nav()).getByRole("link", { name: en.COMMAND_VIEW_NAV })).toHaveAttribute("href", "/command");
		// SHIELD: security consolidation — application security, WAF and RASP are one App protection hub.
		expect(within(nav()).getByRole("link", { name: en.WORKSPACE_SECTION_APP_PROTECTION })).toHaveAttribute("href", "/application-security");
		expect(within(nav()).getByRole("link", { name: en.UPTIME_TITLE })).toHaveAttribute("href", "/telemetry/uptime");
		expect(within(nav()).queryByRole("link", { name: en.NAV_HUB_AI_INVENTORY_USAGE })).not.toBeInTheDocument();
		expect(within(nav()).queryByRole("link", { name: en.NAV_V2_SPANS })).not.toBeInTheDocument();
		// A hub is one row; its tabs are on the page.
		expect(within(nav()).queryByRole("link", { name: en.SIDEBAR_CASES })).not.toBeInTheDocument();
		// Settings is one link to its own page, under Manage.
		expect(screen.queryByRole("button", { name: toggleLabel(en.SIDEBAR_SETTINGS) })).not.toBeInTheDocument();
		expect(within(nav()).getByRole("link", { name: en.SIDEBAR_SETTINGS })).toHaveAttribute("href", "/settings");
		expect(within(nav()).queryByRole("link", { name: en.NAV_V2_PROFILE })).not.toBeInTheDocument();
	});

	it("remembers a folded heading per person", () => {
		const first = renderSidebar(true);
		fireEvent.click(screen.getByRole("button", { name: toggleLabel(en.NAV_GROUP_GOVERNANCE) }));
		expect(screen.getByRole("link", { name: en.NAV_HUB_AI_INVENTORY_USAGE })).toHaveAttribute("href", "/compliance/ai-inventory");
		first.unmount();

		const again = renderSidebar(true);
		expect(screen.getByRole("button", { name: toggleLabel(en.NAV_GROUP_GOVERNANCE) })).toHaveAttribute("aria-expanded", "true");
		again.unmount();

		mockUserId = "user_b";
		renderSidebar(true);
		expect(screen.getByRole("button", { name: toggleLabel(en.NAV_GROUP_GOVERNANCE) })).toHaveAttribute("aria-expanded", "false");
	});

	it("opens the heading that holds the open page", () => {
		pathname = "/telemetry/traces/abc";
		renderSidebar(true);
		expect(screen.getByRole("button", { name: toggleLabel(en.NAV_GROUP_TELEMETRY) })).toHaveAttribute("aria-expanded", "true");
		// SHIELD: unified explore — a span's page lives under Explore.
		expect(screen.getByRole("link", { name: en.NAV_EXPLORE })).toHaveAttribute("aria-current", "page");
	});

	it("marks exactly one entry for a detail page", () => {
		pathname = "/visibility/person";
		searchParams = "id=alice";
		renderSidebar(true);
		const current = within(nav()).getAllByRole("link").filter((link) => link.getAttribute("aria-current") === "page");
		expect(current.map((link) => link.textContent)).toEqual([en.NAV_HUB_AI_INVENTORY_USAGE]);
	});

	it("marks Costs for a Costs tab, which has no row of its own", () => {
		pathname = "/costs";
		searchParams = "tab=budgets";
		renderSidebar(true);
		expect(screen.getByRole("link", { name: en.NAV_TAB_COSTS })).toHaveAttribute("aria-current", "page");
		expect(within(nav()).queryByRole("link", { name: en.NAV_V2_BUDGETS })).not.toBeInTheDocument();
	});

	it("marks Settings for any settings page", () => {
		pathname = "/connectors";
		renderSidebar(true);
		expect(within(nav()).getByRole("link", { name: en.SIDEBAR_SETTINGS })).toHaveAttribute("aria-current", "page");
	});

	it("pins a link to the top of the sidebar and unpins it", () => {
		renderSidebar(true);
		fireEvent.click(screen.getByRole("button", { name: en.NAV_PIN.replace("{page}", en.NAV_HUB_DETECTIONS) }));
		expect(screen.getByText(en.NAV_PINNED)).toBeInTheDocument();
		expect(within(nav()).getAllByRole("link", { name: en.NAV_HUB_DETECTIONS })).toHaveLength(2);
		fireEvent.click(screen.getAllByRole("button", { name: en.NAV_UNPIN.replace("{page}", en.NAV_HUB_DETECTIONS) })[0]);
		expect(screen.queryByText(en.NAV_PINNED)).not.toBeInTheDocument();
	});

	it("uses group fly-outs on the collapsed rail, marking the group in use", () => {
		pathname = "/compliance/audit-log";
		renderSidebar(true);
		fireEvent.click(screen.getByRole("button", { name: "Toggle sidebar" }));
		const monitor = within(nav()).getByRole("button", { name: en.NAV_GROUP_TELEMETRY });
		expect(monitor.className).toMatch(/bg-stone-100/);
		expect(within(nav()).getByRole("button", { name: en.NAV_GROUP_COST }).className).not.toMatch(/bg-stone-100 /);
		fireEvent.click(monitor);
		expect(screen.getByRole("link", { name: en.NAV_EXPLORE })).toHaveAttribute("aria-current", "page");
	});
});

describe("page eyebrow", () => {
	const renderHeader = (navV2: boolean, description?: string) =>
		render(
			<NavVersionProvider navV2={navV2}>
				<FeaturePageHeader eyebrow={en.SIDEBAR_MONITOR} title={en.COSTS_TITLE} description={description} icon={null} />
			</NavVersionProvider>
		);

	it("keeps the page's own eyebrow with the flag off", () => {
		pathname = "/costs";
		renderHeader(false);
		expect(screen.getByText(en.SIDEBAR_MONITOR)).toBeInTheDocument();
	});

	// SHIELD: navigation v5 — the slim header: the breadcrumb names the group, so the header shows none.
	it("shows no eyebrow with the flag on, on any page", () => {
		for (const page of ["/costs", "/chat/settings"]) {
			pathname = page;
			const { unmount } = renderHeader(true);
			expect(screen.queryByText(en.SIDEBAR_MONITOR)).not.toBeInTheDocument();
			expect(screen.queryByText(en.NAV_GROUP_COST)).not.toBeInTheDocument();
			expect(screen.getByRole("heading", { level: 1, name: en.COSTS_TITLE })).toBeInTheDocument();
			unmount();
		}
	});

	it("keeps the description as a hover tip that screen readers still read", () => {
		pathname = "/costs";
		renderHeader(true, "What AI costs and where the money goes.");
		const tip = screen.getByRole("button", { name: "What AI costs and where the money goes." });
		expect(tip).toBeInTheDocument();
	});
});

describe("hub tabs", () => {
	const renderTabs = (navV2 = true) =>
		render(
			<NavVersionProvider navV2={navV2}>
				<HubTabs />
			</NavVersionProvider>
		);
	const tabs = () => screen.getByRole("navigation", { name: en.NAV_HUB_TABS_LABEL.replace("{hub}", en.NAV_HUB_AI_INVENTORY_USAGE) });

	it("shows the hub's pages as tabs, marking the one open", () => {
		pathname = "/visibility/person";
		searchParams = "id=alice";
		renderTabs();
		const links = within(tabs()).getAllByRole("link");
		expect(links.map((link) => link.getAttribute("href"))).toEqual([
			"/compliance/ai-inventory",
			"/compliance/ai-inventory/risk-tiering",
			"/visibility",
			"/visibility/people",
			"/visibility/computers",
			"/visibility/ai-accounts",
			"/visibility/coverage",
			"/sensitive-data",
			"/scanner",
			"/settings/collection",
		]);
		expect(within(tabs()).getByRole("link", { name: en.NAV_HUB_AI_USAGE })).not.toHaveAttribute("aria-current");
		expect(within(tabs()).getByRole("link", { name: en.SIDEBAR_PEOPLE })).toHaveAttribute("aria-current", "page");
		expect(within(tabs()).getByRole("link", { name: en.NAV_HUB_SETTINGS.replace("{hub}", en.NAV_HUB_AI_INVENTORY_USAGE) })).toHaveAttribute("href", "/settings/collection");
	});

	it("joins Alerts and Cases in one hub, and shows the rules beside them", () => {
		pathname = "/cases/review";
		renderTabs();
		const hub = screen.getByRole("navigation", { name: en.NAV_HUB_TABS_LABEL.replace("{hub}", en.NAV_HUB_ALERTS_INCIDENTS) });
		expect(within(hub).getByRole("link", { name: en.SIDEBAR_REVIEW_QUEUE })).toHaveAttribute("aria-current", "page");
		expect(within(hub).getByRole("link", { name: en.NAV_V2_ALERT_RULES })).toHaveAttribute("href", "/alerts/rules");
		expect(within(hub).getByRole("link", { name: en.ALERTS_TAB_INBOX })).toHaveAttribute("href", "/alerts");
	});

	it("shows a service's pages as Services tabs, releases and feature flags included", () => {
		// SHIELD: navigation v5 — what changed in a service sits beside its health.
		pathname = "/telemetry/feedback";
		renderTabs();
		const serviceTabs = () => screen.getByRole("navigation", { name: en.NAV_HUB_TABS_LABEL.replace("{hub}", en.APM_SERVICES_TITLE) });
		expect(within(serviceTabs()).getByRole("link", { name: en.FEEDBACK_TITLE })).toHaveAttribute("aria-current", "page");
		expect(within(serviceTabs()).getByRole("link", { name: en.NAV_TAB_SERVICE_CATALOG })).toHaveAttribute("href", "/telemetry/services");
		expect(within(serviceTabs()).getByRole("link", { name: en.RELEASES_TITLE })).toHaveAttribute("href", "/releases");
		expect(within(serviceTabs()).getByRole("link", { name: en.SIDEBAR_FEATURE_FLAGS })).toHaveAttribute("href", "/feature-flags");
	});

	it("shows Kubernetes as a tab of Infrastructure", () => {
		pathname = "/telemetry/kubernetes";
		renderTabs();
		const infra = screen.getByRole("navigation", { name: en.NAV_HUB_TABS_LABEL.replace("{hub}", en.INFRA_TITLE) });
		expect(within(infra).getByRole("link", { name: en.KUBE_TITLE })).toHaveAttribute("aria-current", "page");
		expect(within(infra).getByRole("link", { name: en.NAV_TAB_HOSTS })).toHaveAttribute("href", "/telemetry/infrastructure");
	});

	it("shows nothing on a page outside a hub, or with the flag off", () => {
		for (const page of ["/bot-check", "/telemetry/uptime", "/traffic"]) {
			pathname = page;
			const { container, unmount } = renderTabs();
			expect(container).toBeEmptyDOMElement();
			unmount();
		}
		pathname = "/visibility";
		const off = renderTabs(false);
		expect(off.container).toBeEmptyDOMElement();
	});

	it("shows the playground as a Prompts tab", () => {
		pathname = "/openground";
		renderTabs();
		const nav = screen.getByRole("navigation");
		expect(within(nav).getByRole("link", { name: en.SIDEBAR_PROMPT_HUB })).toHaveAttribute("href", "/prompt-hub");
		expect(within(nav).getByRole("link", { name: en.SIDEBAR_OPENGROUND })).toHaveAttribute("aria-current", "page");
	});
});

describe("settings menu", () => {
	const renderSettings = () =>
		render(
			<NavVersionProvider navV2>
				<SettingsNav>
					<p>page body</p>
				</SettingsNav>
			</NavVersionProvider>
		);

	it("sits beside every settings page, grouped, marking the page open", () => {
		pathname = "/connectors";
		renderSettings();
		const menu = screen.getByRole("navigation", { name: en.NAV_SETTINGS_MENU_LABEL });
		expect(within(menu).getByText(en.NAV_SETTINGS_INTEGRATIONS)).toBeInTheDocument();
		expect(within(menu).getByRole("link", { name: en.SIDEBAR_CONNECTORS })).toHaveAttribute("aria-current", "page");
		expect(within(menu).getByRole("link", { name: en.AI_PROVIDERS_NAV })).toHaveAttribute("href", "/settings/ai-providers");
		expect(screen.getByText("page body")).toBeInTheDocument();
	});

	it("leaves other pages alone", () => {
		pathname = "/telemetry";
		renderSettings();
		expect(screen.queryByRole("navigation", { name: en.NAV_SETTINGS_MENU_LABEL })).not.toBeInTheDocument();
		expect(screen.getByText("page body")).toBeInTheDocument();
	});
});

describe("command palette with navigation v2", () => {
	it("finds tabs, places inside pages and actions, each with its group", () => {
		renderSidebar(true);
		fireEvent.click(screen.getByRole("button", { name: en.SIDEBAR_SEARCH_LABEL }));
		const dialog = screen.getByRole("dialog");
		const pages = within(dialog).getByRole("group", { name: en.SIDEBAR_COMMAND_GROUP });
		expect(within(pages).getByRole("link", { name: new RegExp(en.SIDEBAR_PEOPLE) })).toHaveAttribute("href", "/visibility/people");
		expect(within(pages).getByRole("link", { name: new RegExp(en.NAV_V2_PROFILE) })).toHaveAttribute("href", "/settings/profile");
		const inside = within(dialog).getByRole("group", { name: en.NAV_COMMAND_SHORTCUTS });
		expect(within(inside).getByRole("link", { name: new RegExp(en.NAV_V2_BUDGETS) })).toHaveAttribute("href", "/costs?tab=budgets");
		const actions = within(dialog).getByRole("group", { name: en.NAV_COMMAND_ACTIONS });
		expect(within(actions).getByRole("link", { name: en.NAV_ACTION_NEW_PROMPT })).toHaveAttribute("href", "/prompt-hub/new");
	});
});
