/**
 * @jest-environment jsdom
 */

// AGENTS.md: the organisation and project switchers sit in the header, and
// the breadcrumbs sit on their own row below it.

let pathname = "/home";
let customHeader: { title: string; breadcrumbs: { title: string; href: string }[] } | null = null;
const setHeader = jest.fn();

jest.mock("next/navigation", () => ({
	usePathname: () => pathname,
	useSearchParams: () => new URLSearchParams(""),
	useRouter: () => ({ push: jest.fn() }),
}));
jest.mock("@/selectors/page", () => ({
	usePageHeader: () => {
		const { generatePageHeader } = require("@/utils/breadcrumbs");
		return { header: customHeader || generatePageHeader(pathname), setHeader };
	},
}));
jest.mock("@/components/(playground)/sidebar/organisation-switch", () => function OrgSwitch() {
	return <button>Org switch</button>;
});
jest.mock("@/components/(playground)/header-project-switch", () => function ProjectSwitch() {
	return <button>Project switch</button>;
});
jest.mock("@/components/(playground)/sidebar/database-config-switch", () => function EnvironmentSwitch() {
	return <button>Environment switch</button>;
});
jest.mock("@/components/(playground)/chat/chat-floating-button", () => ({ ChatHeaderButton: () => null }));
jest.mock("@/components/(playground)/data-retention/data-retention-status", () => ({
	ContentStoredIndicator: () => null,
	DataRetentionNotice: () => null,
}));
jest.mock("@/components/(playground)/license/license-banner", () => function LicenseBanner() {
	return null;
});
jest.mock("@/components/(playground)/sidebar", () => function Sidebar() {
	return <nav aria-label="Main navigation" />;
});
jest.mock("@/components/(playground)/sidebar-brand", () => function SidebarBrand() {
	return <div>Brand</div>;
});

import { render, screen, within } from "@testing-library/react";
import { HeaderContextRow } from "@/components/(playground)/header";
import HeaderBreadcrumbs from "@/components/(playground)/header-breadcrumbs";
import { PortalProvider } from "@/components/(playground)/header-portal";
import PlaygroundShell from "@/components/(playground)/playground-shell";
import getMessage from "@/constants/messages";

const m = getMessage();

beforeEach(() => {
	pathname = "/home";
	customHeader = null;
	setHeader.mockClear();
});

describe("header layout", () => {
	it("keeps the switchers in the header row and the breadcrumbs out of it", () => {
		pathname = "/organisation/projects";
		const { container } = render(
			<PortalProvider>
				<HeaderContextRow />
			</PortalProvider>
		);
		expect(screen.getByText("Org switch")).toBeInTheDocument();
		expect(screen.getByText("Project switch")).toBeInTheDocument();
		expect(screen.getByText("Environment switch")).toBeInTheDocument();
		expect(container.querySelector("a")).toBeNull();
		expect(screen.queryByRole("navigation", { name: m.HEADER_BREADCRUMB_LABEL })).toBeNull();
	});

	it("draws the breadcrumb row below the header row, not inside it", () => {
		pathname = "/organisation/projects";
		render(
			<PortalProvider>
				<PlaygroundShell>
					<p>Page body</p>
				</PlaygroundShell>
			</PortalProvider>
		);
		const crumbs = screen.getByRole("navigation", { name: m.HEADER_BREADCRUMB_LABEL });
		const orgSwitch = screen.getByText("Org switch");
		expect(orgSwitch.contains(crumbs)).toBe(false);
		// The header row comes first in the document, then the breadcrumbs, then the page.
		expect(orgSwitch.compareDocumentPosition(crumbs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(crumbs.compareDocumentPosition(screen.getByText("Page body")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		const header = orgSwitch.closest("div.flex.shrink-0.border-b");
		expect(header).not.toBeNull();
		expect(header?.contains(crumbs)).toBe(false);
	});
});

describe("HeaderBreadcrumbs", () => {
	it("names an app page once, in the sidebar's words", () => {
		pathname = "/prompt-hub";
		render(<HeaderBreadcrumbs />);
		const nav = screen.getByRole("navigation", { name: m.HEADER_BREADCRUMB_LABEL });
		const items = within(nav).getAllByRole("listitem");
		expect(items).toHaveLength(1);
		expect(within(nav).getByRole("link", { name: m.SIDEBAR_PROMPT_HUB })).toHaveAttribute("aria-current", "page");
		expect(within(nav).queryByText("Prompts")).toBeNull();
	});

	it("does not repeat a differently worded title for the same page", () => {
		pathname = "/settings/license";
		render(<HeaderBreadcrumbs />);
		const nav = screen.getByRole("navigation", { name: m.HEADER_BREADCRUMB_LABEL });
		expect(within(nav).getAllByRole("listitem")).toHaveLength(1);
		expect(within(nav).getByText(m.LICENSE_NAV)).toBeInTheDocument();
	});

	it("ends with the page's own title on a page below an app", () => {
		pathname = "/fleet-hub/agent-1";
		customHeader = { title: "collector-eu-1", breadcrumbs: [{ title: "Fleet Hub", href: "/fleet-hub" }] };
		render(<HeaderBreadcrumbs />);
		const nav = screen.getByRole("navigation", { name: m.HEADER_BREADCRUMB_LABEL });
		expect(within(nav).getByRole("link", { name: m.SIDEBAR_FLEET_HUB })).not.toHaveAttribute("aria-current");
		expect(within(nav).getByText("collector-eu-1")).toHaveAttribute("aria-current", "page");
		expect(within(nav).getAllByRole("listitem")).toHaveLength(2);
	});

	it("draws no row when there is nothing to show", () => {
		pathname = "/onboarding";
		customHeader = { title: "", breadcrumbs: [] };
		const { container } = render(<HeaderBreadcrumbs />);
		expect(container).toBeEmptyDOMElement();
	});

	it("keeps the page header in step with the path", () => {
		pathname = "/telemetry";
		render(<HeaderBreadcrumbs />);
		expect(setHeader).toHaveBeenCalledWith(expect.objectContaining({ title: expect.any(String) }));
	});
});
