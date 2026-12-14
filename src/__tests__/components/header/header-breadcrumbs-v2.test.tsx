/**
 * @jest-environment jsdom
 */

// Navigation v2: the breadcrumb trail starts with the sidebar group and names
// the page as the v2 sidebar does. With the flag off it is unchanged.

let pathname = "/home";
let search = "";

jest.mock("next/navigation", () => ({
	usePathname: () => pathname,
	useSearchParams: () => new URLSearchParams(search),
	useRouter: () => ({ push: jest.fn() }),
}));
jest.mock("@/selectors/page", () => ({
	usePageHeader: () => {
		const { generatePageHeader } = require("@/utils/breadcrumbs");
		return { header: generatePageHeader(pathname), setHeader: jest.fn() };
	},
}));

import { render, screen, within } from "@testing-library/react";
import HeaderBreadcrumbs from "@/components/(playground)/header-breadcrumbs";
import { NavVersionProvider } from "@/components/(playground)/sidebar/nav-version";
import * as en from "@/constants/messages/en";

const crumbs = (navV2: boolean) => {
	render(
		<NavVersionProvider navV2={navV2}>
			<HeaderBreadcrumbs />
		</NavVersionProvider>
	);
	return within(screen.getByTestId("header-breadcrumbs"))
		.getAllByRole("listitem")
		.map((item) => (item.textContent || "").replace(/^\//, ""));
};

describe("breadcrumbs with navigation v2", () => {
	it("starts the trail with the group", () => {
		pathname = "/costs";
		expect(crumbs(true)).toEqual([en.NAV_GROUP_COST, en.NAV_TAB_COSTS]);
	});

	it("files a detail page under its v2 entry", () => {
		pathname = "/compliance/audit-log";
		const trail = crumbs(true);
		expect(trail.slice(0, 2)).toEqual([en.NAV_GROUP_TELEMETRY, en.SIDEBAR_AUDIT_LOG]);
		expect(trail).not.toContain(en.SIDEBAR_COMPLIANCE);
	});

	it("does not link the group, which has no page of its own", () => {
		// SHIELD: unified explore — /telemetry redirects to /explore, Telemetry's first entry.
		pathname = "/explore";
		render(
			<NavVersionProvider navV2>
				<HeaderBreadcrumbs />
			</NavVersionProvider>
		);
		const nav = screen.getByTestId("header-breadcrumbs");
		expect(within(nav).queryByRole("link", { name: en.NAV_GROUP_TELEMETRY })).not.toBeInTheDocument();
		expect(within(nav).getAllByText(en.NAV_GROUP_TELEMETRY)[0]).not.toHaveAttribute("aria-current");
	});

	it("names a hub's tab as its tab bar does, whatever the page's own tab", () => {
		pathname = "/costs";
		search = "tab=budgets";
		try {
			expect(crumbs(true)).toEqual([en.NAV_GROUP_COST, en.NAV_TAB_COSTS]);
		} finally {
			search = "";
		}
	});

	it("keeps the trail in order when the page's own trail names the app partway", () => {
		pathname = "/organisation/projects";
		const trail = crumbs(true);
		expect(trail[trail.length - 1]).toBe(en.SIDEBAR_PROJECTS);
		expect(trail).not.toContain(en.ORGANISATION);
	});

	it("is unchanged with the flag off", () => {
		pathname = "/costs";
		expect(crumbs(false)).toEqual([en.COSTS_TITLE]);
	});
});
