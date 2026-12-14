import { canSeeClientIps } from "@/lib/platform/edge/block-address";
import type { SccAccess } from "@/lib/platform/security-command/read";

// SHIELD: Security command center — what the caller's role reaches, each
// part with the permission of the page it summarises. Not knowing is not
// permission: a failed lookup reaches nothing.

export const SCC_PART_ACCESS = {
	rules: "collector.read",
	act: "collector.manage",
	cases: "cases.read",
	casesManage: "cases.manage",
	analyst: "analyst.read",
	analystManage: "analyst.manage",
	aiSecurity: "ai_security.read",
} as const;

export async function sccAccessOf(request: Request): Promise<SccAccess> {
	try {
		const { allows, currentPrincipal } = await import("@/lib/rbac/permissions");
		const principal = await currentPrincipal(request);
		const grants = principal?.permissions;
		const may = (key: string) => !!grants && allows(grants, key);
		return {
			rules: may(SCC_PART_ACCESS.rules),
			act: may(SCC_PART_ACCESS.act),
			cases: may(SCC_PART_ACCESS.cases),
			casesManage: may(SCC_PART_ACCESS.casesManage),
			analyst: may(SCC_PART_ACCESS.analyst),
			aiSecurity: may(SCC_PART_ACCESS.aiSecurity),
			clientIps: await canSeeClientIps(request),
		};
	} catch {
		return { rules: false, act: false, cases: false, casesManage: false, analyst: false, aiSecurity: false, clientIps: false };
	}
}

/**
 * The drill-downs also need: whether people in a detection may be named
 * (findings and people both, as the analyst's own routes decide), and whether
 * the caller may triage detections (analyst.manage).
 */
export async function sccDetailAccessOf(request: Request): Promise<SccAccess & { canSeePeople: boolean; triage: boolean }> {
	const access = await sccAccessOf(request);
	try {
		const { allows, currentPrincipal } = await import("@/lib/rbac/permissions");
		const grants = (await currentPrincipal(request))?.permissions;
		const may = (key: string) => !!grants && allows(grants, key);
		return { ...access, canSeePeople: access.analyst && access.rules, triage: access.analyst && may(SCC_PART_ACCESS.analystManage) };
	} catch {
		return { ...access, canSeePeople: false, triage: false };
	}
}
