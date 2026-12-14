import { activeGrants } from "@/lib/platform/agent-gateway/grants";
import { listAgentContexts, readAgentContext } from "@/lib/platform/agent-gateway/contexts";
import { rankTools } from "@/lib/platform/agent-gateway/rank";

// SHIELD: Copilot integration — "Which procedure applies to <task>?"
//
// Procedures are Shield360 contexts: procedures, policies and reference
// material written for AI agents. The Copilot agent sees exactly the
// contexts its Shield360 agent identity has been granted (Agent access →
// grants → contexts), as it would through the MCP gateway; with no context
// grant it sees none.

export const MAX_PROCEDURES = 5;
const EXCERPT = 1_200;

export type ProcedureMatch = { id: string; name: string; description: string; excerpt: string; link: string | null };

export async function allowedContexts(tenantId: string, agentId: string): Promise<Set<string> | "*"> {
	const grants = (await activeGrants(tenantId, agentId)).filter((g) => g.resourceKind === "contexts");
	if (grants.some((g) => g.resourceId === "*")) return "*";
	return new Set(grants.map((g) => g.resourceId));
}

/** The best-matching procedures for a task, the top one with an excerpt of its content. */
export async function findProcedures(tenantId: string, agentId: string, task: string, base: string | null): Promise<ProcedureMatch[]> {
	const allowed = await allowedContexts(tenantId, agentId);
	const contexts = await listAgentContexts(tenantId, allowed);
	if (!contexts.length) return [];
	const ranked = rankTools(
		contexts.map((c) => ({ context: c, name: c.name, description: `${c.description} ${c.tags.join(" ")}` })),
		task,
		MAX_PROCEDURES
	).map((r) => r.context);
	const out: ProcedureMatch[] = [];
	for (let i = 0; i < ranked.length; i++) {
		const c = ranked[i];
		let excerpt = "";
		if (i === 0) {
			const full = await readAgentContext(tenantId, allowed, c.id);
			const content = full?.content || "";
			excerpt = content.length > EXCERPT ? `${content.slice(0, EXCERPT - 1)}…` : content;
		}
		out.push({ id: c.id, name: c.name, description: c.description, excerpt, link: base ? `${base}/context/${encodeURIComponent(c.id)}` : null });
	}
	return out;
}
