import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { ingestCollectorEvents, type ReportedEvent } from "@/lib/platform/collector/ingest";
import { bucketExpression, bucketOf, ch, num, readCollector, type Window } from "@/lib/platform/collector/queries";
import { COLLECTOR_EVENTS, COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { isValidTimeZone } from "@/lib/timezone";
import { SEQUENCE_VERSION } from "@/lib/security/sequence/definitions";
import type { SequenceEvent } from "@/lib/security/sequence/classify";
import type { Match } from "@/lib/security/sequence/evaluate";
import { consoleLog } from "@/utils/log";

// SHIELD: sequence-policy violations — recorded, alerted on, and read back.
//
// Coding-agent hooks report theirs from the machine, over the collector token
// (cli/internal/coding/sequence/hook.go); the MCP gateway and the scan write
// theirs here, into the same table with the same attributes. Each keeps the
// policy, the matched events (classification and a masked summary, only the
// tool's name below full content capture), what was done, and by which agent
// and person. Never arguments, results or prompts.

const TABLE = COLLECTOR_TABLES.policyViolations;

export const VIOLATION_ORIGINS = ["coding_agent", "gateway", "scan"] as const;
export type ViolationOrigin = (typeof VIOLATION_ORIGINS)[number];
export const VIOLATION_ACTIONS = ["block", "warn"] as const;
const SEVERITIES = ["info", "warning", "critical"] as const;
const FLAGS = new Set(["secret_read", "destructive", "privilege", "network", "outbound", "external", "writes", "injection", "confirms"]);

/** Where the gateway and the scan appear in the collector_id column. */
export const GATEWAY_COLLECTOR_ID = "gateway";
export const SCAN_COLLECTOR_ID = "scan";

export type MatchedEvent = { id: string; ts: number; type: string; tool?: string; category?: string; summary?: string; flags?: string[] };

export type ViolationInput = {
	eventId: string;
	origin: ViolationOrigin;
	client: string;
	policy: { id: string; name: string; severity: string };
	mode: string;
	action: "block" | "warn";
	enforceable: boolean;
	message: string;
	triggerTool: string;
	hookEvent?: string;
	sessionId: string;
	agentId?: string;
	agentName?: string;
	matched: MatchedEvent[];
	occurredAt: Date;
	/** The person, when the scan knows it from the trace. */
	userName?: string;
};

const flagsOf = (e: SequenceEvent) =>
	["secret_read", "destructive", "privilege", "network", "outbound", "external", "writes", "injection", "confirms"].filter(
		(f) => (e as Record<string, unknown>)[f] === true
	);

/** A match's events as kept: summaries only at full content capture. */
export function matchedEvents(window: SequenceEvent[], match: Match, withSummaries: boolean): MatchedEvent[] {
	return match.indices
		.filter((i) => i >= 0 && i < window.length)
		.map((i) => {
			const e = window[i];
			return {
				id: e.id,
				ts: e.ts,
				type: e.type,
				...(e.tool ? { tool: e.tool } : {}),
				...(e.category ? { category: e.category } : {}),
				summary: withSummaries ? e.summary || "" : e.type === "ToolCall" ? e.tool || "" : "user",
				flags: flagsOf(e),
			};
		});
}

export function violationAttrs(v: ViolationInput): Record<string, string | boolean> {
	return {
		"shield360.sequence.event_id": v.eventId,
		"shield360.sequence.origin": v.origin,
		"shield360.sequence.client": v.client.slice(0, 64),
		"shield360.sequence.policy_id": v.policy.id.slice(0, 64),
		"shield360.sequence.policy_name": v.policy.name.slice(0, 200),
		"shield360.sequence.severity": v.policy.severity,
		"shield360.sequence.mode": v.mode,
		"shield360.sequence.action": v.action,
		"shield360.sequence.enforceable": v.enforceable,
		"shield360.sequence.message": v.message.slice(0, 300),
		"shield360.sequence.trigger": v.triggerTool.slice(0, 200),
		"shield360.sequence.hook_event": v.hookEvent || "",
		"shield360.sequence.agent_id": v.agentId || "",
		"shield360.sequence.agent_name": (v.agentName || "").slice(0, 200),
		"shield360.sequence.matched": JSON.stringify(v.matched.slice(0, 10)),
		"shield360.sequence.matched_ids": v.matched.map((e) => e.id).join(","),
		"shield360.sequence.version": SEQUENCE_VERSION,
		"shield360.session.id": v.sessionId.slice(0, 200),
		...(v.userName ? { "user.name": v.userName.slice(0, 200) } : {}),
	};
}

/**
 * Writes violations and raises their alerts. Never throws: the call has
 * already been decided, and failing to record it must not change that.
 */
export async function recordViolations(tenantId: string, violations: ViolationInput[], collectorId: string): Promise<number> {
	if (!violations.length) return 0;
	try {
		await ingestCollectorEvents({
			events: violations.map((v) => ({ name: COLLECTOR_EVENTS.sequenceViolation, time: v.occurredAt.toISOString(), attrs: violationAttrs(v) })),
			tenantId,
			collectorId,
		});
	} catch (err) {
		// The kind of failure only: never a summary or an error body.
		consoleLog(`sequence violation write failed (${collectorId}): ${err instanceof Error ? err.name : "error"}`);
		return 0;
	}
	for (const v of violations) {
		await emitViolationAlert(tenantId, {
			eventId: v.eventId,
			policyId: v.policy.id,
			policyName: v.policy.name,
			severity: v.policy.severity,
			action: v.action,
			origin: v.origin,
			client: v.client,
			agentName: v.agentName || "",
			message: v.message,
			trigger: v.triggerTool,
			sessionId: v.sessionId,
		}).catch(() => undefined);
	}
	return violations.length;
}

type AlertFacts = {
	eventId: string;
	policyId: string;
	policyName: string;
	severity: string;
	action: string;
	origin: string;
	client: string;
	agentName: string;
	message: string;
	trigger: string;
	sessionId: string;
};

const orgCache = new Map<string, { at: number; org: { organisationId: string; projectId?: string } | null }>();

async function placeOf(tenantId: string) {
	const hit = orgCache.get(tenantId);
	if (hit && Date.now() - hit.at < 60_000) return hit.org;
	const config = await prisma.databaseConfig
		.findUnique({ where: { id: tenantId }, select: { projectId: true, project: { select: { organisationId: true } } } })
		.catch(() => null);
	const org = config?.project?.organisationId ? { organisationId: config.project.organisationId, projectId: config.projectId || undefined } : null;
	orgCache.set(tenantId, { at: Date.now(), org });
	return org;
}

/** One alert per policy and session within the kind's dedupe window. */
export async function emitViolationAlert(tenantId: string, f: AlertFacts): Promise<void> {
	const place = await placeOf(tenantId);
	if (!place) return;
	const m = getMessage();
	const severity = (SEVERITIES as readonly string[]).includes(f.severity) ? (f.severity as (typeof SEVERITIES)[number]) : "warning";
	await emitAlertEvent({
		organisationId: place.organisationId,
		projectId: place.projectId,
		databaseConfigId: tenantId,
		kind: "policy.violation",
		severity,
		title: m.SEQUENCE_ALERT_TITLE(f.policyName, f.action === "block"),
		body: m.SEQUENCE_ALERT_BODY(f.message, f.agentName || f.client, f.trigger),
		link: `/compliance/policies?violation=${encodeURIComponent(f.eventId)}`,
		dedupeKey: `policy:${tenantId}:${f.policyId}:${f.sessionId}`.slice(0, 250),
		attributes: { policy: f.policyId, action: f.action, origin: f.origin, client: f.client },
	});
}

/** Alerts for violations a machine reported through ingest. */
export async function notifyIngestedViolations(tenantId: string, events: ReportedEvent[]): Promise<void> {
	for (const e of events) {
		if (e?.name !== COLLECTOR_EVENTS.sequenceViolation || !e.attrs || typeof e.attrs !== "object") continue;
		const a = e.attrs as Record<string, unknown>;
		const s = (k: string) => (typeof a[k] === "string" ? (a[k] as string) : "");
		if (!s("shield360.sequence.policy_id")) continue;
		await emitViolationAlert(tenantId, {
			eventId: s("shield360.sequence.event_id"),
			policyId: s("shield360.sequence.policy_id"),
			policyName: s("shield360.sequence.policy_name") || s("shield360.sequence.policy_id"),
			severity: s("shield360.sequence.severity"),
			action: s("shield360.sequence.action") === "block" ? "block" : "warn",
			origin: "coding_agent",
			client: s("shield360.sequence.client"),
			agentName: "",
			message: s("shield360.sequence.message"),
			trigger: s("shield360.sequence.trigger"),
			sessionId: s("shield360.session.id"),
		}).catch(() => undefined);
	}
}

const EVENT_ID = /^[0-9a-f]{32}$/;

/** Which of these violations are already recorded. */
export async function existingViolationIds(tenantId: string, ids: string[]): Promise<Set<string>> {
	const valid = Array.from(new Set(ids.filter((id) => EVENT_ID.test(id))));
	if (!valid.length) return new Set();
	const rows = await readCollector<{ event_id: string }>(
		`SELECT DISTINCT event_id FROM ${TABLE} WHERE ${tenantPredicate(tenantId)} AND event_id IN (${valid.map((id) => `'${id}'`).join(", ")})`,
		tenantId
	);
	return new Set(rows.map((r) => r.event_id));
}

// ---------------------------------------------------------------- reading

export type ViolationFilters = {
	action?: (typeof VIOLATION_ACTIONS)[number];
	origin?: ViolationOrigin;
	severity?: string;
	policyId?: string;
	client?: string;
	sessionId?: string;
	agentName?: string;
	userName?: string;
};

const TOKEN = /^[a-z0-9_.-]{1,64}$/;
const SESSION = /^[A-Za-z0-9_.:-]{1,200}$/;

export function parseViolationFilters(body: unknown): ViolationFilters {
	const raw = (body || {}) as Record<string, unknown>;
	const token = (v: unknown) => (typeof v === "string" && TOKEN.test(v) ? v : undefined);
	const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : undefined);
	return {
		action: VIOLATION_ACTIONS.find((a) => a === raw.action),
		origin: VIOLATION_ORIGINS.find((o) => o === raw.origin),
		severity: SEVERITIES.find((s) => s === raw.severity),
		policyId: token(raw.policyId),
		client: token(raw.client),
		sessionId: typeof raw.sessionId === "string" && SESSION.test(raw.sessionId) ? raw.sessionId : undefined,
		agentName: text(raw.agentName),
		userName: text(raw.userName),
	};
}

function whereClause(tenantId: string, window: Window, f: ViolationFilters): string {
	const parts = [tenantPredicate(tenantId), `occurred_at >= ${ch(window.start)}`, `occurred_at <= ${ch(window.end)}`];
	if (f.action) parts.push(`action = '${f.action}'`);
	if (f.origin) parts.push(`origin = '${f.origin}'`);
	if (f.severity) parts.push(`severity = '${f.severity}'`);
	if (f.policyId) parts.push(`policy_id = '${esc(f.policyId)}'`);
	if (f.client) parts.push(`client = '${esc(f.client)}'`);
	if (f.sessionId) parts.push(`session_id = '${esc(f.sessionId)}'`);
	if (f.agentName) parts.push(`agent_name = '${esc(f.agentName)}'`);
	if (f.userName) parts.push(`user_name = '${esc(f.userName)}'`);
	return parts.join(" AND ");
}

export type ViolationRow = {
	eventId: string;
	occurredAt: string;
	origin: string;
	client: string;
	policyId: string;
	policyName: string;
	severity: string;
	mode: string;
	action: string;
	enforceable: boolean;
	message: string;
	triggerTool: string;
	hookEvent: string;
	sessionId: string;
	agentId: string;
	agentName: string;
	userName: string;
	hostName: string;
	matched: MatchedEvent[];
};

export type ViolationsReport = {
	summary: { violations: number; blocked: number; warned: number; unenforced: number; sessions: number; policies: number };
	trend: { bucket: string; blocked: number; warned: number }[];
	byPolicy: { policyId: string; policyName: string; severity: string; violations: number; blocked: number }[];
	violations: ViolationRow[];
	truncated: boolean;
};

const LIST_LIMIT = 200;

const ROW_COLUMNS = `event_id, toString(occurred_at) AS occurred, origin, client, policy_id, policy_name, severity, mode, action, enforceable,
	message, trigger_tool, hook_event, session_id, agent_id, agent_name, user_name, host_name, matched`;

type RawRow = Record<string, string | number>;

/** The matched events as reported, keeping only what a reviewer may see, each bounded. */
export function parseMatched(raw: unknown): MatchedEvent[] {
	if (typeof raw !== "string" || !raw) return [];
	try {
		const list = JSON.parse(raw);
		if (!Array.isArray(list)) return [];
		return list.slice(0, 10).flatMap((e) => {
			if (!e || typeof e !== "object" || typeof e.id !== "string") return [];
			const bounded = (v: unknown, n: number) => (typeof v === "string" ? v.slice(0, n) : undefined);
			return [
				{
					id: e.id.slice(0, 200),
					ts: Number(e.ts) || 0,
					type: e.type === "Message" ? "Message" : "ToolCall",
					...(bounded(e.tool, 200) ? { tool: bounded(e.tool, 200) } : {}),
					...(bounded(e.category, 32) ? { category: bounded(e.category, 32) } : {}),
					...(bounded(e.summary, 200) ? { summary: bounded(e.summary, 200) } : {}),
					flags: Array.isArray(e.flags) ? e.flags.filter((f: unknown) => typeof f === "string" && FLAGS.has(f)) : [],
				},
			];
		});
	} catch {
		return [];
	}
}

const flag = (v: string | number) => v === 1 || v === "1" || v === "true";

function toRow(r: RawRow): ViolationRow {
	const s = (k: string) => String(r[k] ?? "");
	return {
		eventId: s("event_id"),
		occurredAt: s("occurred"),
		origin: s("origin"),
		client: s("client"),
		policyId: s("policy_id"),
		policyName: s("policy_name"),
		severity: s("severity"),
		mode: s("mode"),
		action: s("action"),
		enforceable: flag(r.enforceable),
		message: s("message"),
		triggerTool: s("trigger_tool"),
		hookEvent: s("hook_event"),
		sessionId: s("session_id"),
		agentId: s("agent_id"),
		agentName: s("agent_name"),
		userName: s("user_name"),
		hostName: s("host_name"),
		matched: parseMatched(r.matched),
	};
}

export async function getViolationsReport(tenantId: string, window: Window, filters: ViolationFilters, zone = "UTC"): Promise<ViolationsReport> {
	const where = whereClause(tenantId, window, filters);
	const { interval, label } = bucketOf(window);
	const bucket = bucketExpression("occurred_at", interval, label, isValidTimeZone(zone) ? zone : "UTC");
	const from = `FROM ${TABLE} FINAL WHERE ${where}`;
	const [summary, trend, byPolicy, rows] = await Promise.all([
		readCollector<RawRow>(
			`SELECT count() AS violations, countIf(action = 'block') AS blocked, countIf(action != 'block') AS warned,
				countIf(action != 'block' AND mode = 'block') AS unenforced, uniqExact(session_id) AS sessions, uniqExact(policy_id) AS policies ${from}`,
			tenantId
		),
		readCollector<RawRow>(
			`SELECT ${bucket} AS bucket, countIf(action = 'block') AS blocked, countIf(action != 'block') AS warned ${from} GROUP BY bucket ORDER BY bucket`,
			tenantId
		),
		readCollector<RawRow>(
			`SELECT policy_id, any(policy_name) AS policy_name, any(severity) AS severity, count() AS violations, countIf(action = 'block') AS blocked
				${from} GROUP BY policy_id ORDER BY violations DESC LIMIT 50`,
			tenantId
		),
		readCollector<RawRow>(`SELECT ${ROW_COLUMNS} ${from} ORDER BY occurred_at DESC LIMIT ${LIST_LIMIT + 1}`, tenantId),
	]);
	const s = summary[0] || {};
	return {
		summary: {
			violations: num(s.violations),
			blocked: num(s.blocked),
			warned: num(s.warned),
			unenforced: num(s.unenforced),
			sessions: num(s.sessions),
			policies: num(s.policies),
		},
		trend: trend.map((t) => ({ bucket: String(t.bucket), blocked: num(t.blocked), warned: num(t.warned) })),
		byPolicy: byPolicy.map((p) => ({
			policyId: String(p.policy_id),
			policyName: String(p.policy_name),
			severity: String(p.severity),
			violations: num(p.violations),
			blocked: num(p.blocked),
		})),
		violations: rows.slice(0, LIST_LIMIT).map(toRow),
		truncated: rows.length > LIST_LIMIT,
	};
}

/** One violation of the tenant, or null. */
export async function getViolation(tenantId: string, eventId: string): Promise<ViolationRow | null> {
	if (!EVENT_ID.test(eventId)) return null;
	const rows = await readCollector<RawRow>(
		`SELECT ${ROW_COLUMNS} FROM ${TABLE} FINAL WHERE ${tenantPredicate(tenantId)} AND event_id = '${eventId}' ORDER BY occurred_at DESC LIMIT 1`,
		tenantId
	);
	return rows[0] ? toRow(rows[0]) : null;
}

/** Counts for the Compliance overview and the Home card. */
export async function getViolationTotals(tenantId: string, window: Window): Promise<{ violations: number; blocked: number; warned: number }> {
	const rows = await readCollector<RawRow>(
		`SELECT count() AS violations, countIf(action = 'block') AS blocked, countIf(action != 'block') AS warned
			FROM ${TABLE} FINAL WHERE ${tenantPredicate(tenantId)} AND occurred_at >= ${ch(window.start)} AND occurred_at <= ${ch(window.end)}`,
		tenantId
	);
	const r = rows[0] || {};
	return { violations: num(r.violations), blocked: num(r.blocked), warned: num(r.warned) };
}
