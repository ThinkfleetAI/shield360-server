import { SIDEBAR_ITEMS } from "@/constants/sidebar";
import type { SidebarActionItem, SidebarItemProps } from "@/types/sidebar";

/** Every action item in the tree, however it is nested. */
function allActions(items: SidebarItemProps[]): SidebarActionItem[] {
	return items.flatMap((item) => {
		if (item.type !== "section") return [item];
		return [
			...(item.children || []),
			...(item.groups || []).flatMap((group) => group.children),
		];
	});
}

describe("the hosted edition's settings links", () => {
	// Base316 owns tenancy, plans and invoices, so these pages exist only in the
	// cloud edition. They were first added to `getSettingsTabs`, which nothing
	// calls — so they rendered nowhere. The sidebar is the real navigation.
	it.each([["/settings/team"], ["/settings/billing"]])(
		"puts %s in the sidebar",
		(link) => {
			const item = allActions(SIDEBAR_ITEMS).find((entry) => entry.link === link);
			expect(item).toBeDefined();
		}
	);

	// Plan and invoices are one screen: the same question asked a moment apart.
	it("does not keep a separate subscription link", () => {
		const links = allActions(SIDEBAR_ITEMS).map((entry) => entry.link);
		expect(links).not.toContain("/settings/subscription");
	});

	it("marks them cloud-only, so an installed deployment does not link to billing it has none of", () => {
		for (const link of ["/settings/team", "/settings/billing"]) {
			const item = allActions(SIDEBAR_ITEMS).find((entry) => entry.link === link);
			expect(item?.cloudOnly).toBe(true);
		}
	});

	it("leaves the links every edition has unmarked", () => {
		for (const link of ["/settings/profile", "/settings/api-keys", "/organisation"]) {
			const item = allActions(SIDEBAR_ITEMS).find((entry) => entry.link === link);
			expect(item?.cloudOnly).toBeUndefined();
		}
	});
});
