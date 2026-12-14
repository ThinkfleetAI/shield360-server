import { columnKind } from "./classify";
import { treatmentOf } from "./query";
import { runGovernedQuery } from "./run";
import { authorizationsFor, listDictionary } from "./store";
import { DATA_QUERY_V1_REQUEST_PROPERTIES, DATA_QUERY_V1_REQUIRED_KEYS } from "./contract";
import { LIMITS } from "./types";

// SHIELD: agent data gateway — the two tools an agent sees through the
// Shield360 MCP gateway (/api/mcp) once it holds an enabled data
// authorization: data.describe (what it may read, and how) and data.query
// (the governed query, contract v1: see contract.ts). They are in the agent's
// catalog only while such an authorization exists, so revoking it removes them
// on the next call.

export type DataToolAction = "describe" | "query";

export const DATA_TOOLS: { name: string; action: DataToolAction; description: string; inputSchema: Record<string, unknown> }[] = [
	{
		name: "data.describe",
		action: "describe",
		description:
			"List the governed data you may query: tables, fields, each field's data class and whether it comes back clear, masked or denied, and the purposes you may state. Read this before data.query.",
		inputSchema: { type: "object", properties: {} },
	},
	{
		name: "data.query",
		action: "query",
		description:
			"Read governed data (contract v1). Not SQL: name a table, the fields, simple filters and a limit, and state your purpose. " +
			"Sensitive fields are masked or denied by policy; the answer carries a receipt saying which and why, with a reason code. Every call is recorded.",
		// The v1 request schema (contract.ts), so the catalog and the published contract cannot drift apart.
		inputSchema: { type: "object", properties: DATA_QUERY_V1_REQUEST_PROPERTIES, required: [...DATA_QUERY_V1_REQUIRED_KEYS] },
	},
];

/** What data.describe answers: per authorization, the tables and how each field is treated. */
export async function describeForAgent(tenantId: string, agentId: string) {
	const [dictionary, auths] = await Promise.all([listDictionary(tenantId), authorizationsFor(tenantId, agentId)]);
	return auths
		.filter((a) => a.enabled)
		.map((auth) => ({
			authorization: auth.name,
			purposes: auth.purposes,
			maxRows: Math.min(auth.maxRows, LIMITS.maxRows),
			aggregateOnly: auth.aggregateOnly,
			tables: dictionary
				.filter((t) => auth.tables.includes(t.tableName))
				.map((t) => ({
					table: t.tableName,
					description: t.description,
					owner: t.owner,
					fields: t.columns.map((c) => {
						const treatment = treatmentOf(c, t.tableName, c.name, auth);
						return {
							name: c.name,
							kind: columnKind(c.type),
							dataClass: c.dataClass,
							access: treatment.kind,
							...(treatment.kind === "denied" ? { reason: treatment.reason } : {}),
						};
					}),
				})),
		}));
}

export async function runDataTool(agent: { id: string; name: string; tenantId: string }, action: DataToolAction, args: Record<string, unknown>) {
	if (action === "describe") return { value: await describeForAgent(agent.tenantId, agent.id), isError: false };
	const answer = await runGovernedQuery({ tenantId: agent.tenantId, agentId: agent.id, agentName: agent.name, channel: "mcp" }, args);
	return { value: answer, isError: answer.receipt.outcome !== "ok" };
}
