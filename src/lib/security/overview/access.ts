import { canSeeClientIps } from "@/lib/platform/edge/block-address";
import type { OverviewAccess } from "@/lib/security/overview/read";

// SHIELD: security overview charts — what the caller's role reaches. The
// route needs the runtime-protection view (compliance.dataprotection.view),
// like the Security command center. Agent activity uses the agent read
// permission; time to block and new versus repeat attackers come from the
// automatic responses' records, so they use the response rules' read
// permission. Not knowing is not permission.

export const SOV_PART_ACCESS = { agents: "agent_authorization.read", rules: "collector.read" } as const;

export async function overviewAccessOf(request: Request): Promise<OverviewAccess> {
	try {
		const { allows, currentPrincipal } = await import("@/lib/rbac/permissions");
		const grants = (await currentPrincipal(request))?.permissions;
		const may = (key: string) => !!grants && allows(grants, key);
		return { agents: may(SOV_PART_ACCESS.agents), rules: may(SOV_PART_ACCESS.rules), clientIps: await canSeeClientIps(request) };
	} catch {
		return { agents: false, rules: false, clientIps: false };
	}
}
