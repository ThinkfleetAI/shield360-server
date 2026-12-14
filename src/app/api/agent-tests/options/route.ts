import { withRouteAccess } from "@/lib/access/route-access";
import { agentTestsContext } from "@/lib/agent-tests/context";
import { MODEL_PROVIDERS } from "@/lib/agent-tests/model";
import { errorResponse } from "../shared";

export const dynamic = "force-dynamic";

// GET /api/agent-tests/options — what a target form can choose from in this
// environment: gateway agents, Prompt Hub prompts and model providers. Names
// and ids only; never tokens or prompt contents.

async function GETHandler(request: Request) {
	const context = await agentTestsContext(request);
	if (context.denied) return context.denied;
	try {
		const [{ listAgents }, { getPrompts }] = await Promise.all([
			import("@/lib/platform/agent-gateway/identity"),
			import("@/lib/platform/prompt"),
		]);
		const [agents, prompts] = await Promise.all([
			listAgents(context.databaseConfigId).catch(() => []),
			(getPrompts({ databaseConfigId: context.databaseConfigId }) as Promise<{ data?: unknown }>).catch(() => ({ data: [] })),
		]);
		const promptRows = Array.isArray(prompts?.data) ? (prompts.data as { promptId?: string; name?: string; latestVersion?: string }[]) : [];
		return Response.json({
			data: {
				agents: agents.filter((a) => !a.revokedAt).map((a) => ({ id: a.id, name: a.name, grantCount: a.grantCount })),
				prompts: promptRows.filter((p) => p.promptId).map((p) => ({ id: p.promptId, name: p.name || p.promptId, latestVersion: p.latestVersion || "" })),
				providers: MODEL_PROVIDERS.filter((p) => p !== "gemini"),
			},
		});
	} catch (error) {
		return errorResponse(error);
	}
}

export const GET = withRouteAccess("agent_tests.manage", GETHandler);
