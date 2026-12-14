import { MODULE_IDS, type ModuleId } from "@/lib/modules/catalog";
import { ROLE_VIEWS, roleViewOf, type RoleView } from "@/lib/modules/role-views";
import type { ModuleGrantView } from "@/lib/modules/entitlements";
import type { SeatWarning } from "@/lib/modules/seats";
// SHIELD: usage metering — monitored people and production apps against what was bought.
import type { UsageWarning } from "@/lib/usage/shared";
// SHIELD: workspaces — the workspaces a person's role and groups give them narrow their modules.
import { modulesOfWorkspaces, reachesEveryWorkspace } from "@/lib/workspaces/access";
import type { WorkspaceId } from "@/lib/workspaces/catalog";

// SHIELD: product modules — what the UI is told about the current
// organisation's modules: which are held, for the sidebar's locks, the page
// gate's upgrade panel and Home's teasers. Presentation only: every API route
// enforces its module itself (enforcement.ts).

export type ModuleAccessSnapshot = {
	/** False where modules are not sold: nothing is locked. */
	enforced: boolean;
	/** Modules the current person may use: the organisation's, narrowed by their role view. */
	granted: ModuleId[];
	channel: "hosted" | "self-hosted" | null;
	/** An Auditor sees Compliance only, whatever else the organisation holds. */
	auditor: boolean;
	/** SHIELD: role views — the narrowed view this person's role gives them, if any (role-views.ts). */
	roleView?: RoleView | null;
	/** Where each held module comes from, for the billing and licence pages. */
	grants: ModuleGrantView[];
	/**
	 * Modules not held whose read-only discovery view is open (Security's,
	 * in the hosted SaaS): their discovery pages show, with an upsell.
	 */
	discover?: ModuleId[];
	/** Modules using more seats than they have. Owners and admins only; a warning, never a lock. */
	seatWarnings?: SeatWarning[];
	/** SHIELD: usage metering — meters at 90% or more of the licence or plan. Owners and admins only; never a lock. */
	usageWarnings?: UsageWarning[];
	/** SHIELD: workspaces — the workspaces this person was given; absent means all four. */
	workspaces?: WorkspaceId[];
};

export const OPEN_MODULE_SNAPSHOT: ModuleAccessSnapshot = Object.freeze({
	enforced: false,
	granted: [...MODULE_IDS],
	channel: null,
	auditor: false,
	grants: [],
	discover: [],
	seatWarnings: [],
	usageWarnings: [],
}) as ModuleAccessSnapshot;

/** Roles shown the seat banner: the people who can buy more. */
export const SEAT_WARNING_ROLES: readonly string[] = Object.freeze(["owner", "admin"]);

/** SHIELD: role views — the view a narrowed role gets where nothing else limits it. */
const narrowedSnapshot = (roleView: RoleView, channel: ModuleAccessSnapshot["channel"]): ModuleAccessSnapshot => ({
	...OPEN_MODULE_SNAPSHOT,
	enforced: true,
	channel,
	granted: [...ROLE_VIEWS[roleView].modules],
	auditor: roleView === "auditor",
	roleView,
});

/** SHIELD: workspaces — the person's role view and, when narrower than all four, their workspaces. */
async function currentReach(): Promise<{ roleView: RoleView | null; workspaces: WorkspaceId[] | null }> {
	const { currentPrincipal } = await import("@/lib/rbac/permissions");
	const principal = await currentPrincipal().catch(() => null);
	const { workspacesOfCaller } = await import("@/lib/workspaces/principal");
	const workspaces = await workspacesOfCaller(principal).catch(() => null);
	return { roleView: roleViewOf(principal), workspaces: workspaces && !reachesEveryWorkspace(workspaces) ? workspaces : null };
}

/** SHIELD: workspaces — a snapshot held to the person's workspaces as well. */
function withinWorkspaces(snapshot: ModuleAccessSnapshot, workspaces: WorkspaceId[] | null): ModuleAccessSnapshot {
	if (!workspaces) return snapshot;
	const open = modulesOfWorkspaces(workspaces);
	return {
		...snapshot,
		enforced: true,
		granted: snapshot.granted.filter((module) => open.includes(module)),
		discover: (snapshot.discover || []).filter((module) => open.includes(module)),
		workspaces,
	};
}

/** The snapshot for the signed-in person's current organisation. Never throws: a failure locks nothing. */
export async function moduleAccessSnapshot(): Promise<ModuleAccessSnapshot> {
	const reach = await currentReach().catch(() => ({ roleView: null, workspaces: null }));
	return withinWorkspaces(await organisationSnapshot(reach.roleView), reach.workspaces);
}

async function organisationSnapshot(principalView: RoleView | null): Promise<ModuleAccessSnapshot> {
	try {
		const { entitlementsFor, moduleChannel } = await import("@/lib/modules/entitlements");
		const channel = moduleChannel();
		// SHIELD: role views — a narrowed role is narrowed where modules are not sold too.
		if (!channel) return principalView ? narrowedSnapshot(principalView, null) : OPEN_MODULE_SNAPSHOT;
		const { getCurrentUser } = await import("@/lib/session");
		const user = await getCurrentUser();
		if (!user?.id) return OPEN_MODULE_SNAPSHOT;
		const { default: prisma } = await import("@/lib/prisma");
		const membership = await prisma.organisationUser.findFirst({
			where: { userId: user.id, isCurrent: true },
			select: { organisationId: true, role: true },
		});
		if (!membership?.organisationId) return OPEN_MODULE_SNAPSHOT;
		const entitlements = await entitlementsFor(membership.organisationId);
		const roleView = principalView ?? roleViewOf({ roleKey: membership.role });
		// Unknown: lock nothing on screen; the routes apply whenUnknown.
		if (!entitlements.known) return roleView ? narrowedSnapshot(roleView, channel) : { ...OPEN_MODULE_SNAPSHOT, channel };
		const auditor = roleView === "auditor";
		const granted = roleView ? entitlements.modules.filter((m) => ROLE_VIEWS[roleView].modules.includes(m)) : entitlements.modules;
		// SHIELD: public demo — a prospect never sees seat or plan-limit banners; its data is synthetic.
		const { isDemoOrganisationId } = await import("@/lib/demo/config");
		const warned = SEAT_WARNING_ROLES.includes(membership.role) && !isDemoOrganisationId(membership.organisationId);
		// Per-module seats warn the people who can buy more; nothing is locked.
		const { seatWarningsFor } = await import("@/lib/modules/seats");
		const seatWarnings = warned ? await seatWarningsFor(membership.organisationId, entitlements.grants) : [];
		// SHIELD: usage metering — the same people are warned at 90% and 100% of monitored people and production apps.
		const { usageWarningsFor } = await import("@/lib/usage/store");
		const usageWarnings = warned ? await usageWarningsFor(membership.organisationId, entitlements.grants) : [];
		return {
			enforced: true,
			granted,
			channel,
			auditor,
			roleView,
			grants: roleView ? [] : entitlements.grants,
			// A narrowed role sees what it is narrowed to: no discovery view either.
			discover: roleView ? [] : entitlements.discover,
			seatWarnings,
			usageWarnings,
		};
	} catch {
		return OPEN_MODULE_SNAPSHOT;
	}
}
