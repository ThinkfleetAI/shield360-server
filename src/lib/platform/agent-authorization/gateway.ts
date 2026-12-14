import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { ElevationError, parseElevationAsk, requestElevation } from "./elevation";
import { delegatorOf, type AgentRef, type CallContext } from "./enforce";

// SHIELD: agent authorization — what the MCP gateway (agent-gateway/server.ts)
// takes from here, kept in one place so the gateway's own code changes as
// little as possible:
//
//   REQUEST_ACCESS_TOOL       a meta tool: ask for a scope the agent lacks
//   requestAccessFromGateway  answers it (elevation.ts does the work)
//   elevatedTools             tools an approved elevation adds to a grant
//                             that names its tools, until it lapses

export const REQUEST_ACCESS_TOOL = {
	name: "request_access",
	description:
		"Ask for access you were refused: a tool (as service.tool) and its action, a model, or a destination host. Say why. A person approves it for a limited time; you are told the request id.",
	inputSchema: {
		type: "object",
		properties: {
			kind: { type: "string", enum: ["tool", "model", "destination"], description: "What you need. Default: tool." },
			name: { type: "string", description: "The tool (service.tool), model name or host." },
			action: { type: "string", enum: ["read", "write", "delete"], description: "For a tool or destination: the action you need." },
			justification: { type: "string", description: "Why you need it, for the person who decides." },
			hours: { type: "number", description: "How long you need it (at most 720)." },
		},
		required: ["name", "justification"],
	},
};

type Answer = { content: unknown[]; isError: boolean };

/** How many access requests one agent may file in an hour, wherever it asks from (gateway tool or API). */
export const REQUEST_ACCESS_PER_HOUR = 10;
const text = (value: unknown, isError = false): Answer => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }], isError });

export async function requestAccessFromGateway(agent: AgentRef, params: Record<string, unknown>, context: CallContext = {}): Promise<Answer> {
	// Before anything is read or filed: an agent cannot flood approvers, whatever it sends.
	const limit = await getLimiter().consume(`agent-authz:request-access:${agent.id}`, REQUEST_ACCESS_PER_HOUR, 3_600_000);
	if (!limit.allowed) return text(getMessage().AGENT_AUTHZ_REQUEST_ACCESS_RATE_LIMITED(Math.max(1, Math.ceil(limit.resetMs / 60_000))), true);
	const [err, ask] = parseElevationAsk({
		dimension: params.kind ?? "tool",
		target: params.name,
		action: params.action,
		justification: params.justification,
		hours: params.hours,
	});
	if (err || !ask) return text(err, true);
	try {
		const delegator = await delegatorOf(agent.tenantId, context, agent.id);
		const { elevation, created } = await requestElevation(agent.tenantId, agent.id, ask, { via: "agent", delegator });
		return text({ requestId: elevation.id, status: elevation.status, created, message: "Your request waits for approval. Try again once it is approved." });
	} catch (error) {
		if (error instanceof ElevationError) return text(error.message, true);
		throw error;
	}
}

/** Per service: tools approved elevations add for this agent, while they last. */
export async function elevatedTools(tenantId: string, agentId: string, now = new Date()): Promise<Map<string, string[]>> {
	const rows = await prisma.agentElevationRequest.findMany({
		where: { databaseConfigId: tenantId, agentId, dimension: "tool", status: "approved", grantExpiresAt: { gt: now } },
		select: { resourceId: true, tool: true },
	});
	const out = new Map<string, string[]>();
	for (const r of rows) if (r.resourceId && r.tool) out.set(r.resourceId, [...(out.get(r.resourceId) ?? []), r.tool]);
	return out;
}
