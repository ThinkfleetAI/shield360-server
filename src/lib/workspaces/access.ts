import { normalisePermission } from "@/lib/rbac/catalog";
import type { ModuleId, ModuleOrCore } from "@/lib/modules/catalog";
import { WORKSPACE_IDS, WORKSPACES, type WorkspaceId } from "@/lib/workspaces/catalog";

// SHIELD: workspaces — who may enter which workspace. A workspace is granted
// by the person's role (a `workspace.<id>` permission, or `workspace.*`) and,
// adding to it, by the groups they belong to. The organisation's plan still
// decides whether a granted workspace is open or shown locked.
//
// A role that names no workspace at all was made before workspaces existed
// (every system role but Owner and Administrator, which grant everything,
// and every customer role made before 2026-11): it reaches them all, so
// nobody loses access when workspaces arrive. Naming one workspace in a role
// limits it to the workspaces it names.
//
// On the server the grant narrows the modules a person may use, and module
// enforcement refuses the rest (lib/modules/enforcement.ts). Pure.

export const WORKSPACE_PERMISSION_PREFIX = "workspace.";

/** The permission that grants one workspace. */
export const workspacePermission = (id: WorkspaceId) => `${WORKSPACE_PERMISSION_PREFIX}${id}`;

/** The workspaces a set of grants (one role's, or a person's combined) reaches. */
export function workspacesGranted(grants: Iterable<string>): WorkspaceId[] {
	const keys = Array.from(grants, normalisePermission);
	if (keys.includes("*") || keys.includes(`${WORKSPACE_PERMISSION_PREFIX}*`)) return [...WORKSPACE_IDS];
	if (!keys.some((key) => key.startsWith(WORKSPACE_PERMISSION_PREFIX))) return [...WORKSPACE_IDS];
	return WORKSPACE_IDS.filter((id) => keys.includes(workspacePermission(id)));
}

/** A person's workspaces: their role's, and every group's added to it. */
export function workspacesForPerson(roleGrants: Iterable<string>, groupWorkspaces: Iterable<WorkspaceId> = []): WorkspaceId[] {
	const reached = new Set<WorkspaceId>([...workspacesGranted(roleGrants), ...groupWorkspaces]);
	return WORKSPACE_IDS.filter((id) => reached.has(id));
}

/** Whether these are all three: nothing is narrowed. */
export const reachesEveryWorkspace = (workspaces: readonly WorkspaceId[]) => WORKSPACE_IDS.every((id) => workspaces.includes(id));

/** The modules a set of workspaces opens. */
export function modulesOfWorkspaces(workspaces: readonly WorkspaceId[]): ModuleId[] {
	return Array.from(new Set(workspaces.flatMap((id) => WORKSPACES[id].modules)));
}

/** Whether a set of workspaces reaches any of these modules. The platform ("core") is everyone's. */
export function workspacesReach(workspaces: readonly WorkspaceId[], modules: readonly ModuleOrCore[]): boolean {
	if (modules.includes("core")) return true;
	const open = modulesOfWorkspaces(workspaces);
	return modules.some((module) => module !== "core" && open.includes(module));
}
