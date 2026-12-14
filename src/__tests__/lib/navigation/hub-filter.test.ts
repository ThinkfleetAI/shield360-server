import { filterHub, filterHubs } from "@/lib/navigation/hub-filter";
import type { SidebarActionItem } from "@/types/sidebar";

const hub: SidebarActionItem = {
	type: "action",
	text: "Records",
	tabText: "AI interactions",
	link: "/compliance/ai-interactions",
	settingsLink: "/settings/data-retention",
	children: [
		{ type: "action", text: "Legal holds", link: "/compliance/legal-holds" },
		{ type: "action", text: "Audit log", link: "/compliance/audit-log" },
	],
};

const allow = (...links: string[]) => (item: SidebarActionItem) => links.includes(item.link || "");

describe("filterHub", () => {
	it("keeps a hub and the tabs the person may see", () => {
		const kept = filterHub(hub, allow("/compliance/ai-interactions", "/compliance/audit-log"));
		expect(kept?.link).toBe("/compliance/ai-interactions");
		expect(kept?.children?.map((tab) => tab.link)).toEqual(["/compliance/audit-log"]);
	});

	it("lets the first visible tab stand in for a hidden hub page, under the hub's name", () => {
		const kept = filterHub(hub, allow("/compliance/legal-holds", "/compliance/audit-log"));
		expect(kept).toMatchObject({
			text: "Records",
			tabText: "Legal holds",
			link: "/compliance/legal-holds",
			settingsLink: "/settings/data-retention",
		});
		expect(kept?.children?.map((tab) => tab.link)).toEqual(["/compliance/audit-log"]);
	});

	it("drops a hub with nothing visible, and filters plain links as before", () => {
		expect(filterHub(hub, allow())).toBeNull();
		const plain: SidebarActionItem = { type: "action", text: "Home", link: "/home" };
		expect(filterHubs([plain, hub], allow("/home"))).toEqual([plain]);
	});
});
