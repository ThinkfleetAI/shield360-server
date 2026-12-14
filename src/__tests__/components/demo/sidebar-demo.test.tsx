/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import Sidebar from "@/components/(playground)/sidebar";
import { SidebarLayoutProvider } from "@/components/(playground)/sidebar-layout-context";
import { DemoProvider } from "@/components/(playground)/demo/demo-banner";
import type { DemoSnapshot } from "@/lib/demo/snapshot";

// SHIELD: demo — the navigation leaves out pages with nothing to show in the
// public demo (hiddenInDemo) and Rex, which the demo turns off.

const pushMock = jest.fn();
const pathname = "/home";
const searchParams = "";

jest.mock("next/navigation", () => ({
	usePathname: () => pathname,
	useRouter: () => ({ push: pushMock }),
	useSearchParams: () => new URLSearchParams(searchParams),
}));

jest.mock("@/constants/sidebar", () => {
	const React = require("react");
	const icon = (name: string) => React.createElement("span", { "data-testid": `${name}-icon` });

	return {
		ICON_CLASSES: "size-5",
		SIDEBAR_ITEMS: [
			{ icon: icon("home"), text: "Home", link: "/home", type: "action" },
			{ icon: icon("fleet"), text: "Fleet Hub", link: "/fleet-hub", type: "action", hiddenInDemo: true },
			{ icon: icon("prompt"), text: "Prompt Hub", link: "/prompt-hub", type: "action" },
			{
				title: "Settings",
				type: "section",
				children: [
					{ icon: icon("profile"), text: "Profile", link: "/settings/profile", type: "action" },
					{ icon: icon("collectors"), text: "Collectors", link: "/collectors", type: "action", hiddenInDemo: true },
				],
			},
		],
	};
});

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
	CommandDialog: ({ open, children }: { open: boolean; children: React.ReactNode }) => open ? <div role="dialog">{children}</div> : null,
	CommandInput: ({ placeholder }: { placeholder: string }) => <input placeholder={placeholder} />,
	CommandList: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
	CommandEmpty: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
	CommandGroup: ({ children, heading }: { children: React.ReactNode; heading?: string }) => <div aria-label={heading}>{children}</div>,
	CommandItem: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

function renderSidebar(snapshot: DemoSnapshot | null) {
	return render(
		<SidebarLayoutProvider>
			<DemoProvider snapshot={snapshot}>
				<Sidebar />
			</DemoProvider>
		</SidebarLayoutProvider>
	);
}

describe("Sidebar in the demo", () => {
	beforeEach(() => window.localStorage.clear());

	it("shows every entry and Rex outside the demo", () => {
		renderSidebar(null);
		expect(screen.getAllByRole("link", { name: "Fleet Hub" }).length).toBeGreaterThan(0);
		expect(screen.getByRole("link", { name: /Rex/ })).toHaveAttribute("href", "/chat");
	});

	it("leaves out hiddenInDemo entries and Rex in the demo", () => {
		renderSidebar({ signUpUrl: "/login" });
		expect(screen.queryByRole("link", { name: "Fleet Hub" })).not.toBeInTheDocument();
		expect(screen.getAllByRole("link", { name: "Prompt Hub" }).length).toBeGreaterThan(0);
		expect(screen.queryByRole("link", { name: /Rex/ })).not.toBeInTheDocument();
	});

	it("leaves hiddenInDemo entries inside sections out of the command palette too", () => {
		renderSidebar({ signUpUrl: "/login" });
		fireEvent.keyDown(window, { key: "k", metaKey: true });
		const dialog = screen.getByRole("dialog");
		expect(within(dialog).getByText("Profile")).toBeInTheDocument();
		expect(within(dialog).queryByText("Collectors")).not.toBeInTheDocument();
	});
});
