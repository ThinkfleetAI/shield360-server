import type { ModuleId } from "@/lib/modules/catalog";
import { roleLanding, type RoleView } from "@/lib/modules/role-views";
import { moduleForPagePath } from "@/lib/modules/routes";
import { WORKSPACE_IDS, WORKSPACES } from "./catalog";

// SHIELD: landing — where Shield360 opens: after sign-in, on "/" and on the
// old Home address (/home), which redirects here with its query kept. The
// Security command center is the main page. A role held to its own workspace
// (Auditor, finance staff) opens on that workspace's home, as Home sent them
// before; an organization without Security opens on the first workspace it
// does hold, never on an upgrade panel. Pure and client-safe; presentation
// only (every page and route still checks the person).

/** The Security command center: the main page. */
export const SECURITY_COMMAND_CENTER_PATH = WORKSPACES.security.home;

/**
 * Where sign-in, "/" and every "home" link send people: the old Home address,
 * which now holds no page and redirects to landingPath (app/(playground)/home/page.tsx).
 * On the portal and trust hosts the middleware serves its own overview there.
 */
export const LANDING_PATH = "/home";

export type LandingInput = {
	/** False where modules are not sold: nothing is locked. */
	enforced: boolean;
	/** Modules the person may use (the snapshot's, already narrowed by role and workspaces). */
	granted: readonly ModuleId[];
	roleView?: RoleView | null;
};

/** The page a signed-in person lands on. */
export function landingPath(input: LandingInput): string {
	const holds = (module: ModuleId | "core" | null) => !module || module === "core" || !input.enforced || input.granted.includes(module);
	const own = roleLanding(input.roleView);
	if (own && holds(moduleForPagePath(own))) return own;
	if (holds("security")) return SECURITY_COMMAND_CENTER_PATH;
	const open = WORKSPACE_IDS.find((id) => WORKSPACES[id].modules.some((module) => holds(module)));
	return open ? WORKSPACES[open].home : SECURITY_COMMAND_CENTER_PATH;
}

type Search = Record<string, string | string[] | undefined>;

/** A path with a request's query kept (the old /home's links and bookmarks). */
export function withSearch(path: string, search: Search | null | undefined): string {
	const q = new URLSearchParams();
	for (const [key, value] of Object.entries(search || {})) {
		for (const one of Array.isArray(value) ? value : value === undefined ? [] : [value]) q.append(key, one);
	}
	const rest = q.toString();
	return rest ? `${path}${path.includes("?") ? "&" : "?"}${rest}` : path;
}
