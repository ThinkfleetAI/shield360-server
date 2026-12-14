import { CODING_AGENT_ATTR, CODING_AGENT_SPAN_NAMES, OTEL_TRACES_TABLE } from "@/lib/platform/coding-agents/table-details";
import { queryScopedTracesSql, scopeLegacyOtelTracesSql, traceReadScope } from "@/lib/platform/traces/clickhouse-read";

// What Shield360's own hooks saw of GitHub Copilot's agent (Copilot CLI, agent
// mode in VS Code, the cloud agent), per surface. These are observed events,
// not GitHub's figures: they cover only machines and repositories with the
// hooks installed, and never inline completions.

export const COPILOT_CLIENT = "copilot";
export const COPILOT_SURFACES = ["vscode", "cli", "cloud_agent"] as const;

export type CopilotHookSurface = {
	surface: string;
	sessions: number;
	users: number;
	prompts: number;
	toolCalls: number;
	linesAdded: number;
	guardBlocks: number;
};

const SURFACE_EXPR = `coalesce(nullIf(ResourceAttributes['${CODING_AGENT_ATTR.clientSurface}'], ''), nullIf(SpanAttributes['${CODING_AGENT_ATTR.clientSurface}'], ''), 'cli')`;
const USER_EXPR = `coalesce(nullIf(SpanAttributes['gen_ai.user.name'], ''), nullIf(ResourceAttributes['gen_ai.user.name'], ''), '')`;

export function copilotHookQuery(windowDays: number): string {
	const days = Math.max(1, Math.min(365, Math.floor(windowDays)));
	const spans = [...CODING_AGENT_SPAN_NAMES, "coding_agent.guard.blocked"].map((n) => `'${n}'`).join(", ");
	return `
		SELECT ${SURFACE_EXPR} AS surface,
			toInt64(uniqExact(SpanAttributes['${CODING_AGENT_ATTR.sessionId}'])) AS sessions,
			toInt64(uniqExactIf(${USER_EXPR}, ${USER_EXPR} != '')) AS users,
			toInt64(countIf(SpanName = 'coding_agent.llm.turn')) AS prompts,
			toInt64(countIf(SpanName = 'coding_agent.tool.call')) AS tool_calls,
			toInt64(sumIf(toInt64OrZero(SpanAttributes['${CODING_AGENT_ATTR.editLinesAdded}']), SpanName = 'coding_agent.edit.decision')) AS lines_added,
			toInt64(countIf(SpanName = 'coding_agent.guard.blocked')) AS guard_blocks
		FROM ${OTEL_TRACES_TABLE}
		WHERE Timestamp >= now() - INTERVAL ${days} DAY
			AND SpanName IN (${spans})
			AND coalesce(nullIf(SpanAttributes['${CODING_AGENT_ATTR.client}'], ''), ResourceAttributes['service.name']) = '${COPILOT_CLIENT}'
		GROUP BY surface
		ORDER BY sessions DESC
	`;
}

export async function copilotHookActivity(dbConfigId: string | undefined, windowDays: number): Promise<CopilotHookSurface[]> {
	const scope = await traceReadScope(dbConfigId);
	const { data, err } = await queryScopedTracesSql(scopeLegacyOtelTracesSql(copilotHookQuery(windowDays), scope), scope, dbConfigId);
	if (err || !Array.isArray(data)) return [];
	return (data as Record<string, unknown>[]).map((r) => ({
		surface: String(r.surface || ""),
		sessions: Number(r.sessions) || 0,
		users: Number(r.users) || 0,
		prompts: Number(r.prompts) || 0,
		toolCalls: Number(r.tool_calls) || 0,
		linesAdded: Number(r.lines_added) || 0,
		guardBlocks: Number(r.guard_blocks) || 0,
	}));
}
