import { AGENT_TOOL_CALLS_TABLE } from "./table-details";
import { dataCollector } from "@/lib/platform/common";
import { consoleLog } from "@/utils/log";
// SHIELD: Shield Protect — a downstream error or a search query can carry a secret; neither is stored as it came.
import { maskText } from "@/lib/platform/retention/sensitive";
// SHIELD: activity provenance — each tool call is an agent's action.
import { deliverProvenance, hasProvenanceSink } from "@/lib/platform/provenance/sink";
import { recordFromGatewayCall } from "@/lib/platform/provenance/sources";
import { contentPolicyFor } from "@/lib/platform/retention/store";
import "@/lib/platform/provenance/register";

// The gateway's record of what each agent searched for and called.
//
// Names, outcomes, sizes and timings — never arguments or results, which carry
// the very data this log exists to account for. A failure to write the record
// is logged and does not fail the agent's call: the call has already happened,
// and refusing to return its result would not undo it.

export type ToolCallRecord = {
	tenantId: string;
	agentId: string;
	agentName: string;
	// SHIELD: gateway workspaces — get_prompt and list_resources.
	method: "find_tools" | "describe_tool" | "call_tool" | "get_prompt" | "list_resources";
	tool?: string;
	resourceId?: string;
	resourceKind?: string;
	outcome: "ok" | "denied" | "error" | "not_found";
	error?: string;
	query?: string;
	resultCount?: number;
	argsBytes?: number;
	resultBytes?: number;
	durationMs?: number;
	/** Sensitive values redacted from the result before the agent saw it. */
	redactions?: number;
	/** SHIELD: activity provenance — the agent's MCP session. */
	sessionId?: string;
	/**
	 * SHIELD: activity provenance — the call's arguments. Never written here;
	 * kept only in the provenance record, tokenized, when the tenant stores
	 * actions.
	 */
	args?: Record<string, unknown>;
};

export async function recordToolCall(record: ToolCallRecord): Promise<void> {
	const { err } = await dataCollector(
		{
			table: AGENT_TOOL_CALLS_TABLE,
			values: [
				{
					database_config_id: record.tenantId,
					agent_id: record.agentId,
					agent_name: record.agentName,
					method: record.method,
					tool: record.tool || "",
					resource_id: record.resourceId || "",
					resource_kind: record.resourceKind || "",
					outcome: record.outcome,
					error: maskText((record.error || "").slice(0, 500)),
					query: maskText((record.query || "").slice(0, 500)),
					result_count: record.resultCount || 0,
					args_bytes: record.argsBytes || 0,
					result_bytes: record.resultBytes || 0,
					duration_ms: Math.round(record.durationMs || 0),
					redactions: record.redactions || 0,
				},
			],
		},
		"insert",
		record.tenantId
	);
	if (err) consoleLog(`agent gateway audit write failed: ${String(err).slice(0, 200)}`);
	// SHIELD: activity provenance — tool calls only; searches and descriptions are
	// not actions. Skipped entirely when recording is off; delivery never waits.
	if (record.method === "call_tool" && hasProvenanceSink()) {
		const policy = await contentPolicyFor(record.tenantId);
		// SHIELD: only for an organisation that records it (ProvenanceSetting).
		if (policy.recordProvenance === true) await deliverProvenance(record.tenantId, [recordFromGatewayCall(record, policy.settings, policy.actionKey)]);
	}
}

export type ToolCallRow = {
	id: string;
	agent_id: string;
	agent_name: string;
	method: string;
	tool: string;
	outcome: string;
	error: string;
	query: string;
	result_count: number;
	duration_ms: number;
	redactions: number;
	resource_kind: string;
	resource_id: string;
	created_at: string;
};

/** Recent gateway activity for a tenant, newest first. */
export async function recentToolCalls(
	tenantId: string,
	agentId?: string,
	limit = 200,
	options: { documentsOnly?: boolean } = {}
): Promise<ToolCallRow[]> {
	const agentFilter = agentId && /^[A-Za-z0-9_-]{1,64}$/.test(agentId) ? `AND agent_id = '${agentId}'` : "";
	// Document activity: calls on a document source, and reads of documents linked to contexts.
	const docFilter = options.documentsOnly ? `AND (resource_kind = 'documents' OR tool = 'contexts.read_document')` : "";
	const safeTenant = tenantId.replace(/[^A-Za-z0-9_-]/g, "");
	const { data, err } = await dataCollector(
		{
			query: `SELECT toString(id) AS id, agent_id, agent_name, method, tool, outcome, error, query,
				result_count, duration_ms, redactions, resource_kind, resource_id, toString(created_at) AS created_at
				FROM ${AGENT_TOOL_CALLS_TABLE}
				WHERE database_config_id = '${safeTenant}' ${agentFilter} ${docFilter}
				ORDER BY created_at DESC LIMIT ${Math.min(1000, Math.max(1, Math.floor(limit)))}`,
		},
		"query",
		tenantId
	);
	if (err || !Array.isArray(data)) return [];
	return data as ToolCallRow[];
}
