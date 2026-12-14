import type { ModuleId } from "@/lib/modules/catalog";
import type { RoleView } from "@/lib/modules/role-views";

// SHIELD: workspaces — Shield360 as three products on one platform. Each
// workspace is built for the people who use it: its own home, its own menu,
// its own words. They share one login, one bill and one database.
//
//   engineering  DevOps and developers: services, logs, traces, infrastructure,
//                uptime, websites, releases, feature flags, AI apps, code cost
//   security     SOC, analysts, risk, legal and auditors: detections, cases,
//                live traffic, WAF and RASP, Bot Check, agents, Shadow AI,
//                sensitive data, AI inventory, frameworks, audits, legal holds
//   finance      finance and governance staff: spend, budgets, adoption,
//                reports, cost guardrails, AI agent compliance
//
// A workspace is presentation only. What a person may open is still decided
// by their modules and permissions on the server (lib/modules/enforcement.ts);
// a workspace is open when the person holds one of its modules. Pure and
// client-safe.

export const WORKSPACE_IDS = ["engineering", "security", "finance"] as const;

export type WorkspaceId = (typeof WORKSPACE_IDS)[number];

export const isWorkspaceId = (value: unknown): value is WorkspaceId =>
	typeof value === "string" && (WORKSPACE_IDS as readonly string[]).includes(value);

export type WorkspaceDefinition = {
	id: WorkspaceId;
	/** Holding any one of these opens the workspace. */
	modules: readonly ModuleId[];
	/** Where the workspace opens. */
	home: string;
	/** The role view (role-views.ts) held to this workspace alone, if any. */
	roleView?: RoleView;
};

// SHIELD: landing — Home (/home) is gone; where Shield360 opens is
// landing.ts (the Security command center, the security workspace's home).

export const WORKSPACES: Readonly<Record<WorkspaceId, WorkspaceDefinition>> = Object.freeze({
	// SHIELD: Engineering command center — Engineering opens on its command
	// center (/command): services, logs, performance, risks, code and code
	// cost. It was the view across every workspace until each workspace became
	// its own product; the switcher reaches it as Engineering's home only.
	engineering: { id: "engineering", modules: ["observability", "developer"], home: "/command" },
	// SHIELD: security overview — Security & Compliance opens on what needs attention.
	security: { id: "security", modules: ["security", "compliance"], home: "/security", roleView: "auditor" },
	finance: { id: "finance", modules: ["finance"], home: "/finance", roleView: "finance" },
});

/** The workspace a role view is held to; null when the role sees them all. */
export function workspaceOfRoleView(view: RoleView | null | undefined): WorkspaceId | null {
	if (!view) return null;
	return WORKSPACE_IDS.find((id) => WORKSPACES[id].roleView === view) ?? null;
}

export type WorkspaceAvailability = { id: WorkspaceId; open: boolean };

/**
 * The workspaces one person sees in the switcher, in order: the ones their
 * role and groups give them (`granted`; all three when absent), and for a role
 * view its own workspace only. A given workspace the plan holds no module of
 * shows locked (its home shows the upgrade prompt); one not given is left out.
 */
export function availableWorkspaces(input: {
	holds: (module: ModuleId) => boolean;
	roleView?: RoleView | null;
	granted?: readonly WorkspaceId[];
}): WorkspaceAvailability[] {
	const held = workspaceOfRoleView(input.roleView);
	const ids = (held ? [held] : [...WORKSPACE_IDS]).filter((id) => !input.granted || input.granted.includes(id));
	return ids.map((id) => ({ id, open: WORKSPACES[id].modules.some((module) => input.holds(module)) }));
}

/** Whether the switcher shows: only when there is somewhere else to go. */
export const showsSwitcher = (available: readonly WorkspaceAvailability[]): boolean => available.length > 1;

/** The workspace someone starts in: the one they used last if still open, else the first open one; null with none at all. */
export function startingWorkspace(available: readonly WorkspaceAvailability[], last?: string | null): WorkspaceId | null {
	const open = available.filter((entry) => entry.open);
	const remembered = open.find((entry) => entry.id === last);
	return (remembered ?? open[0] ?? available[0])?.id ?? null;
}
