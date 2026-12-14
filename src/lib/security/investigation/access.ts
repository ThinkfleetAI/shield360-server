import { liveAccessOf } from "@/lib/security/live/access";
import type { InvestigationCan } from "./shared";

// SHIELD: investigation — what the caller's role reaches on the Investigation
// screen: the live views' parts (agents, containment, the firewall, cases,
// full addresses) and the host agent's records (its own read permission, as
// on Security → Hosts). Not knowing is not permission: a failed lookup
// reaches nothing. Presentation only for the actions: each action's own
// route checks again.

export const INVESTIGATION_HOSTS_ACCESS = "collector.read";
/** A case is investigated only by someone who may read cases, as on the case's own page. */
export const INVESTIGATION_CASES_ACCESS = "cases.read";

export async function investigationAccessOf(request: Request): Promise<{ can: InvestigationCan; caseRead: boolean }> {
	const live = await liveAccessOf(request);
	let hosts = false;
	let caseRead = false;
	try {
		const { allows, currentPrincipal } = await import("@/lib/rbac/permissions");
		const principal = await currentPrincipal(request);
		const grants = principal?.permissions;
		hosts = !!grants && allows(grants, INVESTIGATION_HOSTS_ACCESS);
		caseRead = !!grants && allows(grants, INVESTIGATION_CASES_ACCESS);
	} catch {
		hosts = false;
		caseRead = false;
	}
	return { can: { act: live.act, contain: live.contain, cases: live.cases, agents: live.agents, clientIps: live.clientIps, hosts }, caseRead };
}
