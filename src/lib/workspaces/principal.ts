import { reachesEveryWorkspace, workspacesForPerson, workspacesGranted } from "@/lib/workspaces/access";
import type { WorkspaceId } from "@/lib/workspaces/catalog";

// SHIELD: workspaces — the workspaces a signed-in person (or an API key, which
// acts as the person who made it) may enter: their organisation role's, and
// every one their access groups add (lib/workspaces/groups.ts). Never a
// project role's: `workspace.*` is an organisation-level permission
// (rbac/catalog.ts ORGANISATION_LEVEL_PERMISSIONS).

export type WorkspaceCaller = {
	userId?: string;
	organisationId?: string;
	permissions?: Iterable<string>;
	organisationPermissions?: Iterable<string>;
};

/** The caller's role grants, or null when the caller carries none (then nothing is decided here). */
export function roleGrantsOf(caller: WorkspaceCaller | null | undefined): Iterable<string> | null {
	return caller?.organisationPermissions ?? caller?.permissions ?? null;
}

/** The workspaces a caller reaches; null when the caller carries no grants to judge by. */
export async function workspacesOfCaller(caller: WorkspaceCaller | null | undefined): Promise<WorkspaceId[] | null> {
	const grants = roleGrantsOf(caller);
	if (!grants) return null;
	const list = Array.from(grants);
	// A role reaching all three needs no groups: they could only add.
	if (reachesEveryWorkspace(workspacesGranted(list))) return workspacesGranted(list);
	if (!caller?.organisationId || !caller.userId) return workspacesForPerson(list);
	const { groupWorkspacesFor } = await import("@/lib/workspaces/groups");
	return workspacesForPerson(list, await groupWorkspacesFor(caller.organisationId, caller.userId));
}
