import { canSeeClientIps } from "@/lib/platform/edge/block-address";
import { NO_AID_ACCESS, type AidAccess } from "@/lib/platform/ai-defense/read";
import type { AidPanel } from "@/lib/platform/ai-defense/shared";

// SHIELD: AI Defense command center — what the caller's role reaches. Each
// part uses the permission of the existing page or route it summarises, so
// the command center never shows more than those pages would. Not knowing is
// not permission: a failed lookup reaches nothing.
//
// Two ways in: the runtime-protection view (the full command center), or
// agent_authorization.read alone (only "Your AI": the roster, the rogue slot,
// the agent items of "needs attention", kill switches and the agent
// drill-down). The routes accept either key (AID_ENTRY_ACCESS).

export const AID_PART_ACCESS = {
	traffic: "compliance.dataprotection.view",
	agents: "agent_authorization.read",
	killSwitch: "agent_authorization.manage",
	responseRules: "collector.read",
	act: "collector.manage",
	approvals: "agent_access.read",
	decideApprovals: "agent_access.write",
	decideRasp: "policies.manage",
	cases: "cases.read",
} as const;

export async function aidAccessOf(request: Request): Promise<AidAccess> {
	try {
		const { allows, currentPrincipal } = await import("@/lib/rbac/permissions");
		const principal = await currentPrincipal(request);
		const grants = principal?.permissions;
		const may = (key: string) => !!grants && allows(grants, key);
		const access = Object.fromEntries(Object.entries(AID_PART_ACCESS).map(([part, key]) => [part, may(key)])) as Omit<AidAccess, "clientIps">;
		// Agents only (owner, 2026-11-19): without the runtime-protection view, a
		// person who may read agents sees "Your AI" and nothing else — no traffic,
		// no response rules, gateway approvals, RASP or cases, whatever else they hold.
		if (!access.traffic) return agentsOnly(access);
		return { ...access, clientIps: await canSeeClientIps(request) };
	} catch {
		return { ...NO_AID_ACCESS };
	}
}

/** Either key opens the routes; the full view needs the first. */
export const AID_ENTRY_ACCESS = { full: AID_PART_ACCESS.traffic, agents: AID_PART_ACCESS.agents } as const;

/** The agents-only view: the agent parts and the kill switch, nothing else. */
export function agentsOnly(access: Pick<AidAccess, "agents" | "killSwitch">): AidAccess {
	return { ...NO_AID_ACCESS, agents: access.agents, killSwitch: access.agents && access.killSwitch };
}

/** Whether the caller's role reaches a panel; the route refuses a panel asked for by name that it does not. */
export function reachesPanel(access: AidAccess, panel: AidPanel): boolean {
	switch (panel) {
		case "attackers":
			return access.traffic;
		case "roster":
			return access.agents;
		case "queue":
			return access.responseRules || access.approvals || access.traffic || access.agents;
		case "incidents":
			return access.cases;
	}
}
