import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { CODING_AGENT_ATTR, CODING_AGENT_SPAN_TOOL_CALL, OTEL_TRACES_TABLE } from "@/lib/platform/coding-agents/table-details";
import type { ViolationRow } from "./violations";

// SHIELD: a violation's steps in full, for the security team reviewing it.
//
// A violation keeps only a masked one-line summary of each step (cut to
// summaryChars). The full arguments and result of a coding agent's tool call
// live on its `coding_agent.tool.call` span, and only where the organisation
// captures full content (the CLI drops them below that, and retention ages
// them out). This reads them back by the step's tool call id, held to the
// violation's session and time, from the caller's own trace database. The
// route requires traces.read on top of policies.read: this is a request's
// contents, not the violation record.

/** A step's call as its span kept it; arguments and result as recorded (at most 8 KB each). */
export type ViolationStep = { id: string; spanId: string; traceId: string; arguments: string; result: string };

const TOOL_CALL_ID = "gen_ai.tool.call.id";
const STEP_ID = /^[A-Za-z0-9_.:-]{1,200}$/;
const OCCURRED = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,9})?$/;
const BODY_CHARS = 8192;

/** The query for a violation's tool steps, or null when there is nothing safe to look up. */
export function violationStepsSql(violation: Pick<ViolationRow, "sessionId" | "occurredAt" | "matched">): string | null {
	const ids = violation.matched.filter((e) => e.type !== "Message" && STEP_ID.test(e.id)).map((e) => e.id);
	if (!ids.length || !violation.sessionId || !OCCURRED.test(violation.occurredAt)) return null;
	const list = ids.map((id) => `'${esc(id)}'`).join(", ");
	const occurred = `toDateTime64('${violation.occurredAt}', 9)`;
	// A sequence spans at most the hook's window, so a day before the
	// violation covers its steps; the hour after allows for late exports.
	return `
		SELECT SpanId AS span_id, TraceId AS trace_id,
			SpanAttributes['${TOOL_CALL_ID}'] AS call_id,
			SpanAttributes['gen_ai.tool.call.arguments'] AS arguments,
			SpanAttributes['gen_ai.tool.call.result'] AS result
		FROM ${OTEL_TRACES_TABLE}
		WHERE SpanName = '${CODING_AGENT_SPAN_TOOL_CALL}'
			AND Timestamp >= ${occurred} - INTERVAL 1 DAY
			AND Timestamp <= ${occurred} + INTERVAL 1 HOUR
			AND SpanAttributes['${CODING_AGENT_ATTR.sessionId}'] = '${esc(violation.sessionId)}'
			AND SpanAttributes['${TOOL_CALL_ID}'] IN (${list})
		ORDER BY Timestamp DESC
		LIMIT 50
	`;
}

/** The violation's tool steps found in the traces, keyed by step id; empty when none were captured. */
export async function getViolationSteps(tenantId: string, violation: ViolationRow): Promise<Record<string, ViolationStep>> {
	const query = violationStepsSql(violation);
	if (!query) return {};
	const { data, err } = await intelligenceDataCollector({ query }, "query", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse query failed");
	const out: Record<string, ViolationStep> = {};
	for (const r of (data || []) as Record<string, unknown>[]) {
		const id = String(r.call_id ?? "");
		const args = String(r.arguments ?? "");
		const result = String(r.result ?? "");
		// The latest span with content wins; a bare one is no detail.
		if (!id || out[id] || (!args && !result)) continue;
		out[id] = {
			id,
			spanId: String(r.span_id ?? ""),
			traceId: String(r.trace_id ?? ""),
			arguments: args.slice(0, BODY_CHARS),
			result: result.slice(0, BODY_CHARS),
		};
	}
	return out;
}
