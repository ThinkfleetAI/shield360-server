import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { connectorDataCollector } from "@/lib/platform/common";
import { ch, num, readCollector, type Window } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { CODING_AGENT_ATTR } from "@/lib/platform/coding-agents/table-details";
import { GOVERNANCE_SUBAGENT_FANOUT } from "@/lib/platform/governance/coding-agent-findings";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";

// What the coding agents did, for the Compliance overview.
//
// Everything the session page shows — permission mode, content capture,
// commits and pull requests made by the agent, edits accepted and rejected,
// subagent fan-out — was invisible to Compliance, which read only what the
// endpoint collector reported. The spans are the record of what an agent did
// under whose account; this folds them into the same overview, per window.
//
// Read on the tenant's own connection: the OpenTelemetry tables have no tenant
// column because the database is the tenant.

export type CodingAgentsCompliance = {
	sessions: number;
	people: number;
	byVendor: { vendor: string; sessions: number }[];
	/** Sessions per permission mode as the agent reported it. */
	byPermissionMode: { mode: string; sessions: number }[];
	/** Sessions that ran with the agent's permission prompts bypassed. */
	permissionsBypassed: number;
	/** Sessions recorded with content capture below "full", so prompts and responses are not on record. */
	captureReduced: number;
	commits: number;
	pullRequests: number;
	editsAccepted: number;
	editsRejected: number;
	/** Sessions that spawned subagents at or beyond the governance fan-out threshold. */
	subagentFanout: number;
	/** Sessions in which a guard stopped or removed sensitive data. */
	guarded: number;
	/** Sessions for which the tool reported no billing mode, so coverage is unknown. */
	billingUnknown: number;
};

export const EMPTY_CODING_AGENTS: CodingAgentsCompliance = {
	sessions: 0,
	people: 0,
	byVendor: [],
	byPermissionMode: [],
	permissionsBypassed: 0,
	captureReduced: 0,
	commits: 0,
	pullRequests: 0,
	editsAccepted: 0,
	editsRejected: 0,
	subagentFanout: 0,
	guarded: 0,
	billingUnknown: 0,
};

/** Modes in which the agent acts without asking. Vendors name them differently. */
export const BYPASS_MODES = ["bypasspermissions", "bypass", "yolo", "acceptedits", "auto", "full-auto", "danger-full-access"];

type SessionRow = {
	session_id: string;
	vendor: string;
	user: string;
	permission_mode: string;
	capture_mode: string;
	billing_mode: string;
	commits: number | string;
	prs: number | string;
	accepts: number | string;
	rejects: number | string;
	subagents: number | string;
};

const A = CODING_AGENT_ATTR;

/**
 * One row per coding session in the window, rolled up the way the session
 * page rolls it up: the session-level attribute when the agent stamped one,
 * else a count of the per-event spans.
 */
function sessionsSql(window: Window): string {
	return `
		SELECT
			ResourceAttributes['${A.sessionId}'] AS session_id,
			any(SpanAttributes['${A.client}']) AS vendor,
			any(coalesce(nullIf(ResourceAttributes['coding_agent.os_user'], ''), nullIf(ResourceAttributes['gen_ai.user.name'], ''), nullIf(SpanAttributes['gen_ai.user.name'], ''), '')) AS user,
			anyLast(nullIf(coalesce(nullIf(SpanAttributes['${A.policyPermissionMode}'], ''), nullIf(ResourceAttributes['${A.policyPermissionMode}'], '')), '')) AS permission_mode,
			any(nullIf(ResourceAttributes['${A.contentCaptureMode}'], '')) AS capture_mode,
			any(nullIf(ResourceAttributes['coding_agent.billing.mode'], '')) AS billing_mode,
			greatest(toInt64OrZero(any(SpanAttributes['${A.sessionCommitCount}'])), countIf(SpanName = 'coding_agent.git.commit')) AS commits,
			greatest(toInt64OrZero(any(SpanAttributes['${A.sessionPrCount}'])), countIf(SpanName = 'coding_agent.git.pull_request')) AS prs,
			greatest(toInt64OrZero(any(SpanAttributes['${A.sessionEditAcceptCount}'])), countIf(SpanName = 'coding_agent.edit.decision' AND SpanAttributes['${A.editDecision}'] IN ('accept', 'auto_accepted'))) AS accepts,
			greatest(toInt64OrZero(any(SpanAttributes['${A.sessionEditRejectCount}'])), countIf(SpanName = 'coding_agent.edit.decision' AND SpanAttributes['${A.editDecision}'] = 'reject')) AS rejects,
			greatest(toInt64OrZero(any(SpanAttributes['${A.sessionSubagentCount}'])), uniqExactIf(ResourceAttributes['${A.agentId}'], ResourceAttributes['${A.agentParentId}'] != '')) AS subagents
		FROM ${OTEL_TABLES.traces}
		WHERE Timestamp >= ${ch(window.start)} AND Timestamp <= ${ch(window.end)}
			AND SpanAttributes['${A.client}'] != ''
			AND ResourceAttributes['${A.sessionId}'] != ''
		GROUP BY session_id
	`;
}

export async function getCodingAgentsCompliance(tenantId: string, window: Window): Promise<CodingAgentsCompliance> {
	const { data, err } = await connectorDataCollector({ query: sessionsSql(window) }, "query", tenantId);
	if (err) {
		// A tenant that has never received a span has no traces table yet.
		if (isMissingTable(err)) return EMPTY_CODING_AGENTS;
		throw new Error(typeof err === "string" ? err : "Could not read coding-agent sessions.");
	}
	const rows = (data as SessionRow[] | undefined) ?? [];
	if (!rows.length) return EMPTY_CODING_AGENTS;

	// Sessions a guard acted in, from the guard events the machine reported.
	const ids = rows.map((r) => `'${esc(r.session_id)}'`);
	const guarded = await readCollector<{ session_id: string }>(
		`SELECT DISTINCT session_id FROM ${COLLECTOR_TABLES.guardEvents}
		WHERE ${tenantPredicate(tenantId)} AND occurred_at >= ${ch(window.start)} AND occurred_at <= ${ch(window.end)}
			AND action IN ('block', 'redact') AND session_id IN (${ids.join(", ")})`,
		tenantId
	).catch(() => []);
	const guardedIds = new Set(guarded.map((g) => g.session_id));

	const vendors = new Map<string, number>();
	const modes = new Map<string, number>();
	const people = new Set<string>();
	const out: CodingAgentsCompliance = { ...EMPTY_CODING_AGENTS, byVendor: [], byPermissionMode: [] };

	for (const row of rows) {
		out.sessions += 1;
		if (row.user) people.add(row.user.toLowerCase());
		vendors.set(row.vendor || "unknown", (vendors.get(row.vendor || "unknown") ?? 0) + 1);
		const mode = row.permission_mode || "not reported";
		modes.set(mode, (modes.get(mode) ?? 0) + 1);
		if (BYPASS_MODES.includes(mode.toLowerCase())) out.permissionsBypassed += 1;
		if (row.capture_mode && row.capture_mode !== "full") out.captureReduced += 1;
		if (!row.billing_mode) out.billingUnknown += 1;
		out.commits += num(row.commits);
		out.pullRequests += num(row.prs);
		out.editsAccepted += num(row.accepts);
		out.editsRejected += num(row.rejects);
		if (num(row.subagents) >= GOVERNANCE_SUBAGENT_FANOUT) out.subagentFanout += 1;
		if (guardedIds.has(row.session_id)) out.guarded += 1;
	}
	out.people = people.size;
	out.byVendor = Array.from(vendors, ([vendor, sessions]) => ({ vendor, sessions })).sort((a, b) => b.sessions - a.sessions);
	out.byPermissionMode = Array.from(modes, ([mode, sessions]) => ({ mode, sessions })).sort((a, b) => b.sessions - a.sessions);
	return out;
}
