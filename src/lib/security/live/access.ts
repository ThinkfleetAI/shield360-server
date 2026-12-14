import { canSeeClientIps } from "@/lib/platform/edge/block-address";
import { NO_LIVE_ACCESS, type LiveAccess } from "@/lib/security/live/shared";

// SHIELD: live security views — what the caller's role reaches. The routes
// themselves need the runtime-protection view (compliance.dataprotection.view),
// like the Security command center. Each part beyond that uses the
// permission of the existing page or action it stands for, so the live views
// never show or offer more than those would. Not knowing is not permission:
// a failed lookup reaches nothing.

export const SLV_PART_ACCESS = {
	agents: "agent_authorization.read",
	contain: "agent_authorization.manage",
	act: "collector.manage",
	cases: "cases.manage",
} as const;

export async function liveAccessOf(request: Request): Promise<LiveAccess> {
	try {
		const { allows, currentPrincipal } = await import("@/lib/rbac/permissions");
		const principal = await currentPrincipal(request);
		const grants = principal?.permissions;
		const may = (key: string) => !!grants && allows(grants, key);
		return {
			agents: may(SLV_PART_ACCESS.agents),
			contain: may(SLV_PART_ACCESS.agents) && may(SLV_PART_ACCESS.contain),
			act: may(SLV_PART_ACCESS.act),
			cases: may(SLV_PART_ACCESS.cases),
			clientIps: await canSeeClientIps(request),
		};
	} catch {
		return { ...NO_LIVE_ACCESS };
	}
}
