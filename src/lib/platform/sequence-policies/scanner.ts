import prisma from "@/lib/prisma";
import { connectorDataCollector } from "@/lib/platform/common";
import { getCollectorPolicy, getGuardFingerprintKey } from "@/lib/platform/collector/policy";
import { ch, readCollector } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate, isValidTenantId } from "@/lib/platform/collector/tenant";
import { AGENT_TOOL_CALLS_TABLE } from "@/lib/platform/agent-gateway/table-details";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
import { CODING_AGENT_SPAN_LLM_TURN, CODING_AGENT_SPAN_TOOL_CALL } from "@/lib/platform/coding-agents/table-details";
import { classify, type RawEvent } from "@/lib/security/sequence/classify";
import { scanSession, violationId, type Observes, type RuntimePolicy } from "@/lib/security/sequence/evaluate";
import { consoleLog } from "@/utils/log";
import { runtimePolicies } from "./store";
import { SCAN_COLLECTOR_ID, matchedEvents, recordViolations, type ViolationInput } from "./violations";

// SHIELD: the after-the-fact scan. Every few minutes it rebuilds recent
// sessions — coding-agent sessions from their traces, gateway sessions from
// the gateway's call log — and evaluates every enabled policy over them, to
// find what live enforcement could not see: agents whose hooks do not show
// results, calls on a pod whose window was elsewhere, a machine that was
// offline or whose state was cleared, policies added since.
//
// It is idempotent. A violation's id is derived from the policy, the session
// and the call that completed it, as live enforcement derives it; ids already
// recorded are skipped, and so is a violation live enforcement recorded for
// the same policy, session (or gateway agent) and tool within two minutes,
// whose call it could not name the same way. Content read from traces (full
// capture only) is fingerprinted in memory and never stored.

export const DEFAULT_LOOKBACK_MINUTES = 15;
/** How far back a session's history is read, for sequences that began earlier. */
const HISTORY_HOURS = 24;
const MAX_SESSIONS = 500;
const MAX_ROWS = 50_000;
const GATEWAY_SESSION_GAP_MS = 30 * 60 * 1000;
const NEAR_MS = 2 * 60 * 1000;
// A user turn's `coding_agent.llm.turn.kind`: "prompt" since the CLI adopted the
// shared turn-kind values, "user_prompt" on spans written before.
const USER_TURN_KINDS = new Set(["prompt", "user_prompt"]);

export type ScanSession = {
	/** The session id as live enforcement names it. */
	id: string;
	kind: "coding" | "gateway";
	client: string;
	userName?: string;
	agentId?: string;
	agentName?: string;
	events: RawEvent[];
};

type SpanRow = {
	ts: string | number;
	span_name: string;
	span_id: string;
	session: string;
	tool: string;
	call_id: string;
	command: string;
	args: string;
	result: string;
	server: string;
	turn_kind: string;
	input_messages: string;
	client: string;
	user_name: string;
	errored: string;
	/** The session's repository (vcs.repository.url.full): where a bare git push or gh goes. */
	repo_url?: string;
};

type InjectionRow = { ts: string | number; session_id: string; tool: string; source: string; agent_id: string; origin: string };

type CallRow = { id: string; ts: string | number; agent_id: string; agent_name: string; tool: string; resource_kind: string; outcome: string };

const ms = (v: string | number) => (typeof v === "number" ? v : Date.parse(String(v).includes("T") ? String(v) : `${String(v).replace(" ", "T")}Z`));

function parseArgs(raw: string): Record<string, unknown> | undefined {
	if (!raw) return undefined;
	try {
		const v = JSON.parse(raw);
		return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
	} catch {
		return undefined;
	}
}

/** The last user message's text in an OTel gen_ai.input.messages envelope. */
export function userTextOf(raw: string): string | undefined {
	if (!raw) return undefined;
	try {
		const messages = JSON.parse(raw);
		if (!Array.isArray(messages)) return undefined;
		for (let i = messages.length - 1; i >= 0; i--) {
			const m = messages[i];
			if (m?.role !== "user" || !Array.isArray(m.parts)) continue;
			const text = m.parts
				.filter((p: { type?: string; content?: unknown }) => p?.type === "text" && typeof p.content === "string")
				.map((p: { content: string }) => p.content)
				.join("\n");
			if (text) return text;
		}
	} catch {
		// Not a messages envelope: the text is unknown.
	}
	return undefined;
}

/** Marks the call (or turn) each injection detection was found in. */
function markInjections(events: RawEvent[], detections: { ts: number; tool: string; source: string }[]) {
	for (const d of detections) {
		let best: RawEvent | undefined;
		let bestGap = 15_000;
		for (const e of events) {
			const sameKind = d.source === "prompt" ? e.kind === "user" : e.kind === "tool" && (!d.tool || (e.tool || "").toLowerCase() === d.tool.toLowerCase());
			const gap = Math.abs(e.ts - d.ts);
			if (sameKind && gap <= bestGap) {
				best = e;
				bestGap = gap;
			}
		}
		if (best) best.injection = true;
	}
}

/** Coding-agent sessions from their tool and turn spans, oldest event first. */
export function codingSessions(spans: SpanRow[], injections: InjectionRow[]): ScanSession[] {
	const sessions = new Map<string, ScanSession>();
	for (const s of spans) {
		if (!s.session) continue;
		let session = sessions.get(s.session);
		if (!session) {
			session = { id: s.session, kind: "coding", client: s.client || "", userName: s.user_name || undefined, events: [] };
			sessions.set(s.session, session);
		}
		const ts = ms(s.ts);
		if (s.span_name === CODING_AGENT_SPAN_LLM_TURN) {
			if (!USER_TURN_KINDS.has(s.turn_kind)) continue;
			const text = userTextOf(s.input_messages);
			session.events.push({ id: s.span_id, ts, kind: "user", ...(text !== undefined ? { text } : {}) });
			continue;
		}
		const args = parseArgs(s.args) || (s.command ? { command: s.command } : {});
		session.events.push({
			id: s.call_id || s.span_id,
			ts,
			kind: "tool",
			tool: s.tool,
			...(s.server && !s.tool.toLowerCase().startsWith("mcp__") ? { server: s.server } : {}),
			args,
			...(s.result ? { result: s.result } : {}),
			...(s.repo_url ? { git: { remotes: { origin: s.repo_url }, default: "origin" } } : {}),
			outcome: s.errored === "true" ? "error" : "ok",
		});
	}
	const bySession = new Map<string, { ts: number; tool: string; source: string }[]>();
	for (const d of injections) {
		if (!d.session_id) continue;
		bySession.set(d.session_id, [...(bySession.get(d.session_id) || []), { ts: ms(d.ts), tool: d.tool, source: d.source }]);
	}
	const out = Array.from(sessions.values());
	for (const s of out) {
		s.events.sort((a, b) => a.ts - b.ts);
		markInjections(s.events, bySession.get(s.id) || []);
	}
	return out;
}

/** Gateway sessions from the call log: each agent's calls, split where it paused for half an hour. */
export function gatewaySessions(calls: CallRow[], injections: InjectionRow[]): ScanSession[] {
	const byAgent = new Map<string, CallRow[]>();
	for (const c of calls) byAgent.set(c.agent_id, [...(byAgent.get(c.agent_id) || []), c]);
	const out: ScanSession[] = [];
	byAgent.forEach((rows, agentId) => {
		rows.sort((a, b) => ms(a.ts) - ms(b.ts));
		let current: ScanSession | null = null;
		let last = 0;
		for (const r of rows) {
			const ts = ms(r.ts);
			if (!current || ts - last > GATEWAY_SESSION_GAP_MS) {
				current = { id: agentId, kind: "gateway", client: "mcp-gateway", agentId, agentName: r.agent_name, events: [] };
				out.push(current);
			}
			last = ts;
			const dot = r.tool.indexOf(".");
			current.events.push({
				id: r.id,
				ts,
				kind: "tool",
				tool: r.tool,
				...(r.resource_kind === "tool_resource" && dot > 0 ? { server: r.tool.slice(0, dot) } : {}),
				// A call the gateway refused never ran.
				outcome: r.outcome === "denied" ? "blocked" : r.outcome === "error" ? "error" : "ok",
			});
		}
	});
	for (const s of out) {
		const mine = injections.filter((d) => d.origin === "gateway" && d.agent_id === s.agentId).map((d) => ({ ts: ms(d.ts), tool: d.tool, source: d.source }));
		markInjections(s.events, mine);
	}
	return out;
}

type Existing = { event_id: string; policy_id: string; session_id: string; agent_id: string; trigger_tool: string; ts: string | number };

export type ScanOptions = {
	policies: RuntimePolicy[];
	allowedDomains: string[];
	fingerprintKey: string;
	fullCapture: boolean;
	/** Only calls at or after this time are decided; earlier ones are history. */
	since: number;
	existing: Existing[];
};

/** The violations in these sessions that are not recorded yet. */
export function newViolations(sessions: ScanSession[], opt: ScanOptions): ViolationInput[] {
	const ids = new Set(opt.existing.map((e) => e.event_id));
	const out: ViolationInput[] = [];
	for (const session of sessions) {
		const events = session.events.map((raw) => classify(raw, { fingerprintKey: opt.fingerprintKey, allowedDomains: opt.allowedDomains }));
		const observes: Observes = session.kind === "coding" ? { userTurns: true, results: true } : { userTurns: false, results: true };
		for (const f of scanSession(opt.policies, events, observes)) {
			const trigger = events[f.trigger];
			if (trigger.ts < opt.since) continue;
			const eventId = violationId(f.policy.id, session.id, trigger.id);
			if (ids.has(eventId)) continue;
			const near = opt.existing.some(
				(e) =>
					e.policy_id === f.policy.id &&
					(session.kind === "gateway" ? e.agent_id === session.agentId : e.session_id === session.id) &&
					e.trigger_tool === (trigger.tool || "") &&
					Math.abs(ms(e.ts) - trigger.ts) <= NEAR_MS
			);
			if (near) continue;
			ids.add(eventId);
			out.push({
				eventId,
				origin: "scan",
				client: session.client,
				policy: { id: f.policy.id, name: f.policy.name, severity: f.policy.severity },
				mode: f.policy.mode,
				action: "warn",
				enforceable: false,
				message: f.match.message,
				triggerTool: trigger.tool || "",
				sessionId: session.id,
				agentId: session.agentId,
				agentName: session.agentName,
				userName: session.userName,
				matched: matchedEvents(events, f.match, opt.fullCapture),
				occurredAt: new Date(trigger.ts),
			});
		}
	}
	return out;
}

const q = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

async function readTraces(tenantId: string, since: Date, historyFrom: Date): Promise<SpanRow[]> {
	const session = "SpanAttributes['coding_agent.session.id']";
	const spanNames = `SpanName IN (${q(CODING_AGENT_SPAN_TOOL_CALL)}, ${q(CODING_AGENT_SPAN_LLM_TURN)})`;
	const query = `
		SELECT toUnixTimestamp64Milli(Timestamp) AS ts, SpanName AS span_name, SpanId AS span_id, ${session} AS session,
			SpanAttributes['gen_ai.tool.name'] AS tool, SpanAttributes['gen_ai.tool.call.id'] AS call_id,
			SpanAttributes['coding_agent.tool.command'] AS command, SpanAttributes['gen_ai.tool.call.arguments'] AS args,
			SpanAttributes['gen_ai.tool.call.result'] AS result, SpanAttributes['coding_agent.mcp.server.name'] AS server,
			SpanAttributes['coding_agent.llm.turn.kind'] AS turn_kind, SpanAttributes['gen_ai.input.messages'] AS input_messages,
			SpanAttributes['coding_agent.client'] AS client,
			coalesce(nullIf(ResourceAttributes['gen_ai.user.name'], ''), nullIf(ResourceAttributes['user.email'], ''), ResourceAttributes['coding_agent.os_user']) AS user_name,
			SpanAttributes['coding_agent.tool.errored'] AS errored,
			ResourceAttributes['vcs.repository.url.full'] AS repo_url
		FROM ${OTEL_TABLES.traces}
		WHERE Timestamp >= ${ch(historyFrom)} AND ${spanNames}
			AND ${session} IN (
				SELECT DISTINCT ${session} FROM ${OTEL_TABLES.traces}
				WHERE Timestamp >= ${ch(since)} AND SpanName = ${q(CODING_AGENT_SPAN_TOOL_CALL)} AND ${session} != ''
				LIMIT ${MAX_SESSIONS}
			)
		ORDER BY session, Timestamp
		LIMIT ${MAX_ROWS}`;
	const { data, err } = await connectorDataCollector({ query }, "query", tenantId);
	if (err) {
		// A tenant that has never received a span has no traces table yet.
		if (/UNKNOWN_TABLE|doesn't exist|does not exist/i.test(String(err))) return [];
		throw new Error("traces unavailable");
	}
	return (Array.isArray(data) ? data : []) as SpanRow[];
}

async function readCalls(tenantId: string, since: Date, historyFrom: Date): Promise<CallRow[]> {
	const query = `
		SELECT toString(id) AS id, toUnixTimestamp64Milli(created_at) AS ts, agent_id, agent_name, tool, resource_kind, outcome
		FROM ${AGENT_TOOL_CALLS_TABLE}
		WHERE ${tenantPredicate(tenantId)} AND method = 'call_tool' AND created_at >= ${ch(historyFrom)}
			AND agent_id IN (
				SELECT DISTINCT agent_id FROM ${AGENT_TOOL_CALLS_TABLE}
				WHERE ${tenantPredicate(tenantId)} AND method = 'call_tool' AND created_at >= ${ch(since)}
			)
		ORDER BY agent_id, created_at
		LIMIT ${MAX_ROWS}`;
	return readCollector<CallRow>(query, tenantId).catch(() => []);
}

async function readInjections(tenantId: string, historyFrom: Date): Promise<InjectionRow[]> {
	return readCollector<InjectionRow>(
		`SELECT toUnixTimestamp64Milli(occurred_at) AS ts, session_id, tool, source, agent_id, origin
			FROM ${COLLECTOR_TABLES.injectionEvents} FINAL
			WHERE ${tenantPredicate(tenantId)} AND occurred_at >= ${ch(historyFrom)} LIMIT ${MAX_ROWS}`,
		tenantId
	).catch(() => []);
}

async function readExisting(tenantId: string, from: Date): Promise<Existing[]> {
	return readCollector<Existing>(
		`SELECT event_id, policy_id, session_id, agent_id, trigger_tool, toUnixTimestamp64Milli(occurred_at) AS ts
			FROM ${COLLECTOR_TABLES.policyViolations}
			WHERE ${tenantPredicate(tenantId)} AND occurred_at >= ${ch(from)} LIMIT ${MAX_ROWS}`,
		tenantId
	);
}

export type TenantScan = { tenantId: string; sessions: number; recorded: number; error?: string };

/** Scans one database config. */
export async function scanTenant(tenantId: string, now = new Date(), lookbackMinutes = DEFAULT_LOOKBACK_MINUTES): Promise<TenantScan> {
	if (!isValidTenantId(tenantId)) return { tenantId, sessions: 0, recorded: 0, error: "invalid tenant" };
	const { policies, allowedDomains } = await runtimePolicies(tenantId);
	if (!policies.length) return { tenantId, sessions: 0, recorded: 0 };
	const since = new Date(now.getTime() - lookbackMinutes * 60_000);
	const historyFrom = new Date(now.getTime() - HISTORY_HOURS * 3_600_000);
	const [spans, calls, injections, existing, fingerprintKey, collector] = await Promise.all([
		readTraces(tenantId, since, historyFrom),
		readCalls(tenantId, since, historyFrom),
		readInjections(tenantId, historyFrom),
		// Existing violations up to a little before the lookback, for the near-duplicate check.
		readExisting(tenantId, new Date(since.getTime() - NEAR_MS)),
		getGuardFingerprintKey(tenantId).catch(() => ""),
		getCollectorPolicy(tenantId).catch(() => null),
	]);
	const sessions = [...codingSessions(spans, injections), ...gatewaySessions(calls, injections)];
	const found = newViolations(sessions, {
		policies,
		allowedDomains,
		fingerprintKey: fingerprintKey || "",
		fullCapture: (collector?.contentCapture || "full") === "full",
		since: since.getTime(),
		existing,
	});
	const recorded = await recordViolations(tenantId, found, SCAN_COLLECTOR_ID);
	return { tenantId, sessions: sessions.length, recorded };
}

/** The scheduled job: every database config that belongs to a project. */
export async function runSequenceScan(now = new Date()): Promise<{ tenants: number; recorded: number; failed: number }> {
	const lookback = Number(process.env.SEQUENCE_SCAN_LOOKBACK_MINUTES) || DEFAULT_LOOKBACK_MINUTES;
	const configs = await prisma.databaseConfig.findMany({ where: { projectId: { not: null } }, select: { id: true } });
	let recorded = 0;
	let failed = 0;
	// SHIELD: product modules — sequence policies are Security's.
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("security");
	for (const { id } of configs) {
		if (!(await gate.allowsConfig(id))) continue;
		try {
			recorded +=(await scanTenant(id, now, lookback)).recorded;
		} catch (err) {
			failed += 1;
			consoleLog(`sequence scan failed for a tenant: ${err instanceof Error ? err.name : "error"}`);
		}
	}
	return { tenants: configs.length, recorded, failed };
}
