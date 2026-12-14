/**
 * @jest-environment node
 *
 * SHIELD: workspace isolation — one owner per page, and the gates that keep a
 * page's links inside its workspace (lib/workspaces/routes.ts).
 */
import { readFileSync } from "fs";
import { join } from "path";
import { WORKSPACE_MENUS } from "@/constants/workspace-menus";
import { WORKSPACE_IDS } from "@/lib/workspaces/catalog";
import { workspacePages, type WorkspaceMenus } from "@/lib/workspaces/menu";
import {
	SHARED_ROUTES,
	heldWorkspaces,
	hrefForHolder,
	hrefInWorkspace,
	isSharedRoute,
	routeOwners,
	WORKSPACE_LEGACY_PAGES,
	workspaceOfRoute,
} from "@/lib/workspaces/routes";

describe("workspaceOfRoute", () => {
	it("gives every page of a workspace's menu to that workspace", () => {
		for (const id of WORKSPACE_IDS) for (const page of workspacePages(WORKSPACE_MENUS[id])) expect([page, workspaceOfRoute(page)]).toEqual([page, id]);
	});

	it("gives logs and traces to Engineering, and Security its own copies", () => {
		expect(workspaceOfRoute("/logs")).toBe("engineering");
		expect(workspaceOfRoute("/logs/traces?services=api")).toBe("engineering");
		expect(workspaceOfRoute("/security/logs")).toBe("security");
		expect(workspaceOfRoute("/security/traces")).toBe("security");
	});

	it("lets the closest page decide, and a detail page follow its list", () => {
		expect(workspaceOfRoute("/compliance/policies")).toBe("security");
		expect(workspaceOfRoute("/compliance/legal-holds")).toBe("security");
		expect(workspaceOfRoute("/compliance")).toBe("security");
		expect(workspaceOfRoute("/agents/abc?tab=performance")).toBe("security");
		expect(workspaceOfRoute("/telemetry/traces/s1")).toBe("engineering");
		expect(workspaceOfRoute("/costs?tab=models")).toBe("finance");
	});

	it("falls back to a page's module where no menu names it", () => {
		expect(workspaceOfRoute("/coding-agents/users/u1")).toBe("engineering");
		expect(workspaceOfRoute("/d/board-1")).toBe("engineering");
		expect(workspaceOfRoute("/analyst/findings")).toBe("security");
		expect(workspaceOfRoute("/evidence")).toBe("security");
	});

	it("owns no shared page, core page, API path or foreign link", () => {
		for (const path of ["/settings", "/settings/team", "/organisation/members", "/home", "/chat", "/connectors", "/", "/api/costs", "https://x.test/costs", "//x.test", "costs", ""]) {
			expect([path, workspaceOfRoute(path)]).toEqual([path, null]);
		}
		expect(SHARED_ROUTES).toEqual(["/settings", "/organisation"]);
		// SHIELD: Engineering command center — /command is Engineering's, so no other workspace links to it.
		expect(workspaceOfRoute("/command")).toBe("engineering");
		expect(isSharedRoute("/command")).toBe(false);
		expect(isSharedRoute("/settings/collection")).toBe(true);
		expect(isSharedRoute("/settingsx")).toBe(false);
	});

	// SHIELD: security consolidation — a page folded into another screen only redirects now; it stays Security's, so old links stay links.
	it("keeps a folded page with the workspace whose menu held it, its sub-pages too", () => {
		for (const [id, pages] of Object.entries(WORKSPACE_LEGACY_PAGES)) {
			for (const page of pages || []) {
				expect(workspaceOfRoute(page)).toBe(id);
				expect(workspacePages(WORKSPACE_MENUS[id as keyof typeof WORKSPACE_MENUS])).not.toContain(page);
			}
		}
		expect(workspaceOfRoute("/compliance/policies/violations")).toBe("security");
		expect(workspaceOfRoute("/rule-engine/detections/r1")).toBe("security");
		expect(workspaceOfRoute("/compliance/legal-holds")).toBe("security");
		const twice = { engineering: ["/compliance/legal-holds"] };
		expect(() => routeOwners(WORKSPACE_MENUS, twice)).toThrow(/\/compliance\/legal-holds is in the/);
	});

	it("refuses a page in two menus", () => {
		const twice = { ...WORKSPACE_MENUS, finance: [...WORKSPACE_MENUS.finance, { id: "x", title: "x", entries: [{ link: "/explore" }] }] } as WorkspaceMenus;
		expect(() => routeOwners(twice)).toThrow(/\/explore is in the engineering and finance menus/);
		expect(() => routeOwners()).not.toThrow();
	});
});

describe("hrefInWorkspace", () => {
	it("keeps a link to the workspace's own page, a shared page, or from a page no workspace owns", () => {
		expect(hrefInWorkspace("engineering", "/telemetry/traces/s1?from=x")).toBe("/telemetry/traces/s1?from=x");
		expect(hrefInWorkspace("finance", "/settings/team")).toBe("/settings/team");
		expect(hrefInWorkspace(null, "/agents/k")).toBe("/agents/k");
	});

	it("refuses a link into another workspace", () => {
		expect(hrefInWorkspace("finance", "/agents/k")).toBeNull();
		expect(hrefInWorkspace("engineering", "/costs?tab=models")).toBeNull();
		expect(hrefInWorkspace("security", "/telemetry/slos/1")).toBeNull();
		expect(hrefInWorkspace("security", "/logs/other")).toBeNull();
		expect(hrefInWorkspace("security", "")).toBeNull();
	});

	it("turns Engineering's logs and traces into Security's own copies, query kept", () => {
		expect(hrefInWorkspace("security", "/logs?services=edge&q=pod")).toBe("/security/logs?services=edge&q=pod");
		expect(hrefInWorkspace("security", "/logs/traces?services=api")).toBe("/security/traces?services=api");
		expect(hrefInWorkspace("finance", "/logs/traces")).toBeNull();
	});

	it("opens one trace or log in the side panel of Security's own explorer", () => {
		expect(hrefInWorkspace("security", "/telemetry/traces/span%201?from=%2Fsecurity&traceId=t1")).toBe("/security/traces?selected=span+1&traceId=t1");
		expect(hrefInWorkspace("security", "/telemetry/logs/77?from=x")).toBe("/security/logs?selected=77");
		expect(hrefInWorkspace("security", "/telemetry/traces")).toBe("/security/traces");
		expect(hrefInWorkspace("security", "/telemetry/exceptions/s1")).toBeNull();
		expect(hrefInWorkspace("security", "/telemetry/traces/a/b")).toBeNull();
	});
});

describe("the Command Center", () => {
	const available = [
		{ id: "engineering", open: true },
		{ id: "security", open: false },
		{ id: "finance", open: true },
	] as const;

	it("holds only the workspaces given and open on the plan", () => {
		expect(heldWorkspaces([...available])).toEqual(["engineering", "finance"]);
	});

	it("links only into workspaces the person holds", () => {
		const held = heldWorkspaces([...available]);
		expect(hrefForHolder(held, "/agents")).toBeNull();
		expect(hrefForHolder(held, "/alerts/incidents")).toBe("/alerts/incidents");
		expect(hrefForHolder(held, "/costs")).toBe("/costs");
		expect(hrefForHolder(held, "/settings/team")).toBe("/settings/team");
		expect(hrefForHolder(held, "")).toBeNull();
	});
});

// SHIELD: the switcher offers workspaces only. /command is Engineering's home,
// so a separate "command center" entry would open Engineering's page without
// switching to Engineering (a cross-workspace link).
describe("the workspace switcher", () => {
	it("opens nothing but a workspace's home", () => {
		const source = readFileSync(join(__dirname, "../../../components/(playground)/workspaces/workspace-switcher.tsx"), "utf8");
		const pushes = [...source.matchAll(/router\.push\(([^)]*)\)/g)].map((match) => match[1]);
		expect(pushes).toEqual(["WORKSPACES[id].home"]);
	});
});
