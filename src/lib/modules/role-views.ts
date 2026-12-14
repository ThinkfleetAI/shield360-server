import { AUDITOR_MODULES, FINANCE_ROLE_MODULES, type ModuleId, type ModuleOrCore } from "@/lib/modules/catalog";
import { eitherModulesForPage, moduleForPagePath, normalisePath, sharedModulesForPage } from "@/lib/modules/routes";
import { AUDITOR_ROLE_KEY, FINANCE_ROLE_KEY } from "@/lib/rbac/catalog";

// SHIELD: role views — the roles that see one part of Shield360, not all of it.
// A site owner or security analyst gets the whole menu. An Auditor gets
// Compliance. Finance staff get cost.
//
// Three readers, one table:
//   - the server gate (enforcement.ts) refuses a module outside `modules`, on
//     every route, with a 403, in every deployment;
//   - the snapshot (snapshot.ts) narrows what the page gate and the sidebar's
//     locks are told;
//   - the sidebar (use-nav-items.ts) lists `sections` and, of the platform's
//     pages, only `corePages`.
//
// Only the first enforces anything. Core routes are closed by the role's
// permissions instead: neither role grants alerts, connectors' management or
// anything else a core page here leaves out. Pure and client-safe.

export type RoleView = "auditor" | "finance";

export type RoleViewDefinition = {
	/** The role's own key in rbac/catalog.ts. */
	roleKey: string;
	/** The modules the role may reach. Enforced on the server. */
	modules: readonly ModuleId[];
	/** Where the person lands after signing in. */
	home: string;
	/** The sidebar headings they see (constants/sidebar-v2.tsx ids). */
	sections: readonly string[];
	/** The platform's pages they see, each covering what is beneath it. */
	corePages: readonly string[];
	/** Pages of a module they reach, left out of the menu because their role reads nothing there. */
	hiddenPages?: readonly string[];
	/** API paths of a module it reaches that the role still may not use, each covering what is beneath it. */
	refusedApiPaths?: readonly string[];
};

const PERSONAL_PAGES = ["/home", "/settings/profile", "/organisation"];

export const ROLE_VIEWS: Readonly<Record<RoleView, RoleViewDefinition>> = Object.freeze({
	auditor: {
		roleKey: AUDITOR_ROLE_KEY,
		modules: AUDITOR_MODULES,
		home: "/compliance",
		sections: ["overview", "monitoring", "telemetry", "security", "governance", "settings"],
		corePages: [...PERSONAL_PAGES, "/compliance/audit-log", "/compliance/ai-inventory"],
		hiddenPages: ["/compliance/ai-interactions"],
	},
	finance: {
		roleKey: FINANCE_ROLE_KEY,
		modules: FINANCE_ROLE_MODULES,
		home: "/finance",
		sections: ["overview", "cost", "settings"],
		corePages: [...PERSONAL_PAGES, "/settings/billing", "/settings/true-up", "/settings/license"],
		// Memory has no permissions of its own, so the role's grants cannot keep them out.
		refusedApiPaths: ["/api/memory"],
	},
});

const VIEW_IDS = Object.keys(ROLE_VIEWS) as RoleView[];

export type RoleViewCaller = { roleKey?: string | null; projectRoleKey?: string | null };

/**
 * The view a person is held to: by their organisation role, or by the project
 * role they work under. An organisation role keeps its view under any project
 * role, as an Auditor's does, so a project role never widens it.
 */
export function roleViewOf(caller: RoleViewCaller | null | undefined): RoleView | null {
	if (!caller) return null;
	return (
		VIEW_IDS.find((id) => ROLE_VIEWS[id].roleKey === caller.roleKey) ??
		VIEW_IDS.find((id) => ROLE_VIEWS[id].roleKey === caller.projectRoleKey) ??
		null
	);
}

/** Whether a view reaches a module. The platform is everybody's; its permissions decide. */
export const roleViewAllows = (view: RoleView, module: ModuleOrCore): boolean =>
	module === "core" || ROLE_VIEWS[view].modules.includes(module);

const covers = (base: string, path: string) => path === base || path.startsWith(`${base}/`);

/** Whether a view refuses an API path inside a module it otherwise reaches. */
export const roleViewRefusesApi = (view: RoleView, path: string): boolean =>
	ROLE_VIEWS[view].refusedApiPaths?.some((base) => covers(base, normalisePath(path))) ?? false;

/**
 * Whether a sidebar link stays out of a view's menu: outside its modules, one
 * of its hidden pages, or a platform page it does not list. A page no route
 * table claims is left out too, so a new screen is never shown by accident.
 */
export function hiddenFromRoleView(view: RoleView, link: string): boolean {
	const definition = ROLE_VIEWS[view];
	if (!link.startsWith("/")) return false;
	const path = normalisePath(link);
	if (definition.hiddenPages?.some((page) => covers(page, path))) return true;
	const owner = moduleForPagePath(path);
	// A page more than one module opens is theirs through any of them (routes.ts SHARED_PAGE_ROUTES, EITHER_MODULE_PAGE_ROUTES).
	if (owner && owner !== "core") return ![owner, ...sharedModulesForPage(path), ...eitherModulesForPage(path)].some((module) => roleViewAllows(view, module));
	return !definition.corePages.some((page) => covers(page, path));
}

/** The page a person lands on after signing in, when their role has its own. */
export function roleLanding(view: RoleView | null | undefined): string | null {
	return view ? ROLE_VIEWS[view].home : null;
}
