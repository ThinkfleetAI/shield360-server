import { authenticateAgent } from "@/lib/platform/agent-gateway/identity";
import type { AgentRef } from "./enforce";

// SHIELD: agent authorization — who the calling agent is, pluggably.
//
// Today an agent proves itself with its Shield360 agent token. Later an
// external workload or agent identity (an OIDC subject, a SPIFFE ID, an Entra
// Agent ID) maps to an agent identity: a resolver registered here verifies the
// credential and names the agent (its id, name and environment) — the
// decision function and the grant model never see how it was proven. The
// resolvers run in order; the first to answer wins; the agent token is last.

export type AgentCredential = { authorization: string | null; headers: Headers };

/** Answers the agent a credential proves, or null when it is not this resolver's kind. Must verify, never trust. */
export type AgentIdentityResolver = { name: string; resolve: (credential: AgentCredential) => Promise<(AgentRef & { via: string }) | null> };

const resolvers: AgentIdentityResolver[] = [];

export function registerAgentIdentityResolver(resolver: AgentIdentityResolver): () => void {
	resolvers.push(resolver);
	return () => void resolvers.splice(resolvers.indexOf(resolver), 1);
}

const agentToken: AgentIdentityResolver = {
	name: "agent_token",
	resolve: async ({ authorization }) => {
		const agent = await authenticateAgent(authorization);
		return agent ? { id: agent.id, name: agent.name, tenantId: agent.tenantId, via: "agent_token" } : null;
	},
};

/** The agent behind a request, or null. */
export async function resolveAgentPrincipal(request: Request): Promise<(AgentRef & { via: string }) | null> {
	const credential = { authorization: request.headers.get("authorization"), headers: request.headers };
	for (const resolver of [...resolvers, agentToken]) {
		const agent = await resolver.resolve(credential);
		if (agent) return agent;
	}
	return null;
}
