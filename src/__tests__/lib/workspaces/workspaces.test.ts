import * as en from "@/constants/messages/en";
import { SIDEBAR_ITEMS_V2 } from "@/constants/sidebar-v2";
import { WORKSPACE_MENUS } from "@/constants/workspace-menus";
import { visibleNavItems } from "@/components/(playground)/sidebar/use-nav-items";
import { moduleAccessOf } from "@/lib/modules/access";
import type { ModuleId } from "@/lib/modules/catalog";
import {
	WORKSPACES,
	WORKSPACE_IDS,
	availableWorkspaces,
	showsSwitcher,
	startingWorkspace,
	workspaceOfRoleView,
} from "@/lib/workspaces/catalog";
import { workspacesEnabled } from "@/lib/workspaces/flag";
import { buildWorkspaceMenu, indexLinks, workspaceForPath, workspacePages } from "@/lib/workspaces/menu";
import { workspaceOfRoute } from "@/lib/workspaces/routes";
import type { SidebarItemProps } from "@/types/sidebar";

const pathOf = (link: string) => link.split("?")[0];

// SHIELD: landing — Home is gone; no page sits outside every workspace menu.
const OUTSIDE_WORKSPACES: string[] = [];

const sourceLinks = () =>
	[...indexLinks(SIDEBAR_ITEMS_V2.filter((item) => !(item.type === "section" && item.id === "settings"))).keys()]
		.filter((link) => link.startsWith("/"))
		.map(pathOf);

const links = (items: SidebarItemProps[]) => [...indexLinks(items).keys()];

describe("workspace menus", () => {
	it("give every page of the menu a home", () => {
		const homed = new Set(WORKSPACE_IDS.flatMap((id) => workspacePages(WORKSPACE_MENUS[id])));
		const missing = sourceLinks().filter((link) => !homed.has(link) && !OUTSIDE_WORKSPACES.includes(link));
		expect(missing).toEqual([]);
	});

	it("name only pages the menu has", () => {
		const known = new Set(sourceLinks());
		const unknown = WORKSPACE_IDS.flatMap((id) => workspacePages(WORKSPACE_MENUS[id])).filter((link) => !known.has(link));
		expect(unknown).toEqual([]);
	});

	// SHIELD: workspace isolation — no exceptions: Security reads logs and traces at its own pages.
	it("give each page one home", () => {
		const seen = new Map<string, string[]>();
		for (const id of WORKSPACE_IDS) for (const page of new Set(workspacePages(WORKSPACE_MENUS[id]))) seen.set(page, [...(seen.get(page) || []), id]);
		const twice = [...seen].filter(([, ids]) => ids.length > 1).map(([page]) => page);
		expect(twice).toEqual([]);
	});

	it("open each workspace's home from its own menu", () => {
		for (const id of WORKSPACE_IDS) expect(workspaceForPath(WORKSPACE_MENUS, WORKSPACES[id].home)).toBe(id);
	});
});

describe("workspaceForPath", () => {
	it("finds the workspace of a page, the closest match winning", () => {
		expect(workspaceForPath(WORKSPACE_MENUS, "/cases/review")).toBe("security");
		expect(workspaceForPath(WORKSPACE_MENUS, "/compliance/rasp-decisions")).toBe("security");
		expect(workspaceForPath(WORKSPACE_MENUS, "/compliance/legal-holds")).toBe("security");
		expect(workspaceForPath(WORKSPACE_MENUS, "/compliance/controls/abc")).toBe("security");
		expect(workspaceForPath(WORKSPACE_MENUS, "/telemetry/kubernetes")).toBe("engineering");
		expect(workspaceForPath(WORKSPACE_MENUS, "/costs?range=30d")).toBe("finance");
	});

	// SHIELD: landing — Home is gone: no menu names /home (it only redirects), and
	// each workspace keeps its own home; the Security command center is Security's.
	it("names /home in no menu, and keeps each workspace's own home", () => {
		for (const id of WORKSPACE_IDS) expect(workspacePages(WORKSPACE_MENUS[id])).not.toContain("/home");
		expect(sourceLinks()).not.toContain("/home");
		expect(workspaceOfRoute("/home")).toBeNull();
		expect(Object.fromEntries(WORKSPACE_IDS.map((id) => [id, WORKSPACES[id].home]))).toEqual({ engineering: "/command", security: "/security", finance: "/finance" });
	});

	it("keeps the current workspace on Settings and Home", () => {
		for (const path of ["/settings/team", "/home", "/"]) {
			expect(workspaceForPath(WORKSPACE_MENUS, path)).toBeNull();
		}
	});

	// SHIELD: GitHub Copilot usage has a menu entry in Engineering and in the full sidebar.
	it("gives the GitHub Copilot usage page a menu entry", () => {
		expect(workspacePages(WORKSPACE_MENUS.engineering)).toContain("/coding-agents/copilot");
		expect(workspaceForPath(WORKSPACE_MENUS, "/coding-agents/copilot")).toBe("engineering");
		const item = indexLinks(SIDEBAR_ITEMS_V2).get("/coding-agents/copilot");
		expect(item?.text).toBe(en.COPILOT_PAGE_TITLE);
		const engineering = links(buildWorkspaceMenu(SIDEBAR_ITEMS_V2, WORKSPACE_MENUS.engineering));
		expect(engineering).toContain("/coding-agents/copilot");
	});

	// SHIELD: Engineering command center — /command is Engineering's, and its home.
	it("makes the command center Engineering's home", () => {
		expect(workspaceForPath(WORKSPACE_MENUS, "/command")).toBe("engineering");
		expect(WORKSPACES.engineering.home).toBe("/command");
	});

	// SHIELD: unified explore — Engineering reads logs and spans at /explore, Security at its own copy.
	it("gives logs and spans one home each", () => {
		expect(workspaceForPath(WORKSPACE_MENUS, "/explore")).toBe("engineering");
		expect(workspaceForPath(WORKSPACE_MENUS, "/explore/funnels")).toBe("engineering");
		expect(workspaceForPath(WORKSPACE_MENUS, "/explore/query")).toBe("engineering");
		expect(workspaceForPath(WORKSPACE_MENUS, "/security/explore")).toBe("security");
	});
});

describe("availableWorkspaces", () => {
	const holding = (...modules: ModuleId[]) => (module: ModuleId) => modules.includes(module);

	it("lists all three, locking those with no module held", () => {
		expect(availableWorkspaces({ holds: holding("observability", "finance") })).toEqual([
			{ id: "engineering", open: true },
			{ id: "security", open: false },
			{ id: "finance", open: true },
		]);
	});

	it("holds a role view to its own workspace, with no switcher", () => {
		// Auditor roleView is held to security (compliance merged into security).
		const auditor = availableWorkspaces({ holds: holding("compliance", "security"), roleView: "auditor" });
		expect(auditor).toEqual([{ id: "security", open: true }]);
		expect(showsSwitcher(auditor)).toBe(false);
		expect(availableWorkspaces({ holds: holding("finance"), roleView: "finance" })).toEqual([{ id: "finance", open: true }]);
		expect(workspaceOfRoleView(null)).toBeNull();
	});

	it("starts where the person was last, if it is still open", () => {
		const available = availableWorkspaces({ holds: holding("security", "compliance") });
		expect(startingWorkspace(available, "security")).toBe("security");
		expect(startingWorkspace(available, "finance")).toBe("security");
		expect(startingWorkspace(available, "nonsense")).toBe("security");
		expect(startingWorkspace(available, null)).toBe("security");
	});
});

describe("buildWorkspaceMenu", () => {
	const all = (granted: ModuleId[] = ["developer", "observability", "finance", "compliance", "security"], auditor: boolean = false) =>
		({
			navV2: true,
			isCloud: false,
			licenseRequired: false,
			inDemo: false,
			platformAdmin: false,
			moduleAccess: moduleAccessOf({ enforced: false, granted, channel: null, auditor, grants: [] }),
			lockedRoutePrefixes: [],
		}) as const;

	it("shows one workspace's sections, then Settings", () => {
		const items = visibleNavItems({ ...all(), workspace: "finance" });
		expect(items.map((item) => (item.type === "section" ? item.id : item.link))).toEqual(["fin-overview", "fin-spend", "fin-governance", "settings"]);
		expect(links(items)).toContain("/finance/chargeback");
		expect(links(items)).toContain("/costs");
		expect(links(items)).not.toContain("/detections");
	});

	it("gives a hub only the tabs that belong in the workspace", () => {
		const security = visibleNavItems({ ...all(), workspace: "security" });
		const explore = indexLinks(security).get("/security/explore");
		expect(explore?.children?.map((tab) => tab.link)).toEqual(["/activity-provenance"]);
		expect(indexLinks(security).has("/explore")).toBe(false);
		const engineering = visibleNavItems({ ...all(), workspace: "engineering" });
		// SHIELD: unified explore — Engineering's Explore carries the trace analyses, exceptions, metrics and Query as tabs.
		expect(indexLinks(engineering).get("/explore")?.children?.map((tab) => tab.link)).toEqual(["/explore/funnels", "/explore/compare", "/explore/exceptions", "/explore/metrics", "/explore/query"]);
		expect(indexLinks(engineering).has("/security/explore")).toBe(false);
		// Workspaces off: the whole menu, without the copies.
		expect(indexLinks(visibleNavItems({ ...all() })).has("/security/explore")).toBe(false);
	});

	// SHIELD: security navigation — each page someone looks for is a row, not a tab
	// they have to know about: Code security, WAF events, RASP rules.
	it("gives Security a section for each layer of app protection, every page a row", () => {
		const security = visibleNavItems({ ...all(), workspace: "security" });
		// SHIELD: security overview — first, and the workspace's home.
		expect(security[0]).toMatchObject({ type: "section", id: "sec-overview" });
		expect(WORKSPACES.security.home).toBe("/security");
		expect(workspaceForPath(WORKSPACE_MENUS, "/security")).toBe("security");
		const section = (id: string) => security.find((item) => item.type === "section" && item.id === id);
		const rows = (id: string) => (section(id)?.children || []).map((item) => [item.link, item.text]);
		// SHIELD: security consolidation — application security, WAF and RASP are one App protection section.
		for (const gone of ["sec-appsec", "sec-waf", "sec-rasp", "sec-policies"]) expect(section(gone)).toBeUndefined();
		expect(rows("sec-protect").map(([link]) => link)).toEqual(["/waf-rasp", "/security/events", "/security/vulnerabilities", "/security/rules", "/security/waf/edge", "/bot-check", "/security/identity-providers", "/security/uploads", "/security/red-team", "/compliance/rasp-decisions"]);
		expect(rows("sec-protect")[1]).toEqual(["/security/events", en.PEV_NAV]);
		expect(section("sec-protect")).toMatchObject({ title: en.WORKSPACE_SECTION_APP_PROTECTION });
		expect(indexLinks(security).get("/waf-rasp")?.children?.map((tab) => tab.link)).toEqual(["/application-security"]);
	});

	// SHIELD: one Security command center — AI Defense is a tab of it, not a row of its own; its URL is unchanged.
	it("makes AI Defense a tab of the one Security command center", () => {
		const security = visibleNavItems({ ...all(), workspace: "security" });
		const overview = security.find((item) => item.type === "section" && item.id === "sec-overview");
		expect((overview?.type === "section" ? overview.children || [] : []).map((item) => [item.link, item.text])).toEqual([["/security", en.SECURITY_OVERVIEW_TITLE]]);
		const hub = indexLinks(security).get("/security");
		expect(hub?.tabText).toBe(en.NAV_TAB_OVERVIEW);
		expect(hub?.children?.map((tab) => [tab.link, tab.text])).toEqual([
			["/security/ai-defense", en.AID_NAV],
			["/security/ai-defense/containment", en.AIDR_NAV],
			["/security/overview", en.SOV_NAV],
			["/security/live", en.SLV_NAV_LIVE],
			["/security/journey", en.SJ_NAV],
		]);
		expect(workspaceForPath(WORKSPACE_MENUS, "/security/ai-defense")).toBe("security");
		expect(workspaceOfRoute("/security/ai-defense#aid-roster")).toBe("security");
		expect(workspaceOfRoute("/security/ai-defense/containment")).toBe("security");
	});

	it("gives Engineering a row for what is broken, its errors and its targets", () => {
		const engineering = visibleNavItems({ ...all(), workspace: "engineering" });
		const monitor = engineering.find((item) => item.type === "section" && item.id === "eng-monitor");
		expect((monitor?.children || []).map((item) => item.link).slice(0, 6)).toEqual(["/telemetry/problems", "/telemetry/investigate", "/telemetry/services", "/telemetry/external-apis", "/telemetry/issues", "/telemetry/slos"]);
		expect(indexLinks(engineering).get("/telemetry/services")?.children?.map((tab) => tab.link)).toEqual(["/telemetry/service-map", "/telemetry/behavior", "/telemetry/feedback"]);
	});

	it("shows everything without a workspace, as before", () => {
		const items = visibleNavItems(all());
		expect(items.map((item) => (item.type === "section" ? item.id : item.link))).toEqual(SIDEBAR_ITEMS_V2.map((item) => (item.type === "section" ? item.id : item.link)));
	});

	it("shows only Settings to someone given no workspace", () => {
		const items = visibleNavItems({ ...all(), workspace: "none" });
		expect(items.map((item) => (item.type === "section" ? item.id : item.link))).toEqual(["settings"]);
		expect(startingWorkspace([], "security")).toBeNull();
	});

	it("drops pages the person cannot see, and sections left empty", () => {
		const source: SidebarItemProps[] = [{ id: "x", title: "X", type: "section", children: [{ type: "action", text: "Costs", link: "/costs" }] }];
		const built = buildWorkspaceMenu(source, WORKSPACE_MENUS.finance);
		expect(built.map((item) => (item.type === "section" ? item.id : ""))).toEqual(["fin-spend"]);
	});
});

describe("workspacesEnabled", () => {
	it("is on unless turned off", () => {
		expect(workspacesEnabled({})).toBe(true);
		expect(workspacesEnabled({ SHIELD360_WORKSPACES: "on" })).toBe(true);
		expect(workspacesEnabled({ SHIELD360_WORKSPACES: "off" })).toBe(false);
		expect(workspacesEnabled({ NEXT_PUBLIC_WORKSPACES: "false" })).toBe(false);
	});
});
