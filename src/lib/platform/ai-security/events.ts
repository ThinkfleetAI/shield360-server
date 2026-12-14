import getMessage from "@/constants/messages";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { alertPlaceOfTenant, dedupePart } from "@/lib/alerts/place";
import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { ch, readCollector } from "@/lib/platform/collector/queries";
import { COLLECTOR_EVENTS, COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { isValidTenantId, tenantPredicate } from "@/lib/platform/collector/tenant";
import { storedTenantId, storedUserId, type CustomerIdentityPolicy } from "@/lib/platform/end-customers/identity";
import type { ReportedEvent } from "@/lib/platform/collector/ingest";
import { computeAgentKey } from "@/lib/platform/agents/agent-key";
import { checkedTraceAttrs } from "@/lib/platform/collector/trace-ids";
import { consoleLog } from "@/utils/log";

// SHIELD: AI app security — what the SDKs' checks report, on its way in and
// back out.
//
// Ingest: only AI security events are accepted from an SDK, each with the app
// it names and the end customer's ids stored the way the organisation stores
// them (user ids only ever as a keyed hash; a user id with no key to hash it
// is dropped). Alerts: each stored batch raises at most a few grouped alerts
// per check and app.
//
// Reads: counts per check and kind, and the most recent events, for one app.

export const AI_SECURITY_CHECK_NAMES = ["indirect_injection", "jailbreak", "output", "tool_permission", "limits", "mcp", "rag", "config"] as const;
export type AiSecurityCheckName = (typeof AI_SECURITY_CHECK_NAMES)[number];

const PREFIX = "shield360.ai_security.";
const TENANT_ATTR = "shield360.customer.tenant_id";
const USER_ATTR = "shield360.customer.user_id";

/**
 * The events of an SDK report that may be stored: only AI security events,
 * with known checks, and the end customer's ids rewritten under the policy.
 */
export function prepareAiSecurityEvents(events: unknown[], identity: CustomerIdentityPolicy): ReportedEvent[] {
	const out: ReportedEvent[] = [];
	for (const raw of events) {
		if (!raw || typeof raw !== "object") continue;
		const event = raw as ReportedEvent;
		if (event.name !== COLLECTOR_EVENTS.aiSecurity || !event.attrs || typeof event.attrs !== "object") continue;
		const attrs = { ...(event.attrs as Record<string, unknown>) };
		if (!(AI_SECURITY_CHECK_NAMES as readonly unknown[]).includes(attrs[`${PREFIX}check`])) continue;
		if (typeof attrs[`${PREFIX}app`] !== "string" || !attrs[`${PREFIX}app`]) continue;
		const tenant = storedTenantId(attrs[TENANT_ATTR], identity);
		const user = tenant ? storedUserId(attrs[USER_ATTR], identity) : null;
		delete attrs[TENANT_ATTR];
		delete attrs[`${PREFIX}expires_at`]; // the platform stamps the expiry, never the SDK
		delete attrs[USER_ATTR];
		if (tenant) attrs[TENANT_ATTR] = tenant;
		if (user) attrs[USER_ATTR] = user;
		// SHIELD: security event trace ids — only well-formed ids are kept.
		const trace = checkedTraceAttrs(attrs, PREFIX);
		delete attrs[`${PREFIX}trace_id`];
		delete attrs[`${PREFIX}span_id`];
		Object.assign(attrs, trace);
		out.push({ name: event.name, time: event.time, attrs });
	}
	return out;
}

// ---------------------------------------------------------------- alerts

const ALERT_KIND: Record<AiSecurityCheckName, string> = {
	indirect_injection: "ai_security.indirect_injection",
	jailbreak: "ai_security.jailbreak",
	output: "ai_security.output",
	tool_permission: "ai_security.tool_denied",
	limits: "ai_security.rate_limited",
	mcp: "ai_security.mcp_tool",
	rag: "ai_security.rag",
	config: "ai_security.config",
};

const CRITICAL_KINDS = new Set(["secret", "cross_tenant", "system_prompt_leak", "canary_leak", "mcp_tool_changed", "mcp_tool_poisoned", "rag_cross_tenant"]);
const MAX_ALERTS = 10;

/** How serious an AI security event of this check and kind is, as its alert reads. */
export function aiSecuritySeverity(check: string, kind: string): "info" | "warning" | "critical" {
	return CRITICAL_KINDS.has(kind) ? "critical" : check === "tool_permission" || check === "config" ? "info" : "warning";
}

/** Actions where the check stopped or changed what it found, rather than only reporting it. */
export const AI_SECURITY_ENFORCED_ACTIONS = ["blocked", "denied", "stripped", "redacted", "dropped"] as const;

type Row = Record<string, string | number>;
const text = (v: unknown) => (typeof v === "string" ? v : "");

/** Raises one alert per app, check and kind in a stored batch. Never throws. */
export async function notifyAiSecurityEvents(tenantId: string, rows: Row[]): Promise<void> {
	try {
		const relevant = rows.filter((r) => text(r.action) !== "allowed");
		if (!relevant.length) return;
		const place = await alertPlaceOfTenant(tenantId);
		if (!place) return;
		const groups = new Map<string, Row[]>();
		for (const row of relevant) {
			const key = ["ai_security", dedupePart(place.projectId || place.databaseConfigId), dedupePart(text(row.app)), dedupePart(text(row.check_name)), dedupePart(text(row.kind))].join(":");
			const g = groups.get(key);
			if (g) g.push(row);
			else if (groups.size < MAX_ALERTS) groups.set(key, [row]);
		}
		const m = getMessage();
		for (const [dedupeKey, group] of Array.from(groups.entries())) {
			const first = group[0];
			const check = text(first.check_name) as AiSecurityCheckName;
			const kind = text(first.kind);
			const app = text(first.app).slice(0, 200);
			const count = group.reduce((n, r) => n + (Number(r.count) || 1), 0);
			const blocked = group.some((r) => (AI_SECURITY_ENFORCED_ACTIONS as readonly string[]).includes(text(r.action)));
			await emitAlertEvent({
				...place,
				kind: ALERT_KIND[check] || "ai_security.output",
				severity: aiSecuritySeverity(check, kind),
				title: m.AI_SECURITY_ALERT_TITLE(m.AI_SECURITY_KIND_LABELS[kind] || kind, app, count),
				body: blocked ? m.AI_SECURITY_ALERT_BODY_ENFORCED : m.AI_SECURITY_ALERT_BODY_MONITORED,
				link: `/agents/${computeAgentKey("default", text(first.environment), app)}?tab=security`,
				dedupeKey,
				occurredAt: new Date(),
				attributes: { app, check, kind, count, ...(text(first.tool) ? { tool: text(first.tool).slice(0, 100) } : {}), ...(text(first.event_id) ? { eventId: text(first.event_id).slice(0, 64) } : {}) },
			});
		}
	} catch (err) {
		consoleLog(`AI security alert not emitted: ${err instanceof Error ? err.name : "error"}`);
	}
}

// ---------------------------------------------------------------- reads


export type AiSecuritySummary = {
	days: number;
	byCheck: { check: string; kind: string; action: string; events: number }[];
	recent: {
		eventId: string;
		occurredAt: string;
		check: string;
		kind: string;
		mode: string;
		action: string;
		source: string;
		tool: string;
		server: string;
		rules: string;
		detail: string;
		count: number;
		customer: string;
	}[];
};

/** SHIELD: Command — rows each organisation-wide AI security query reads per data source. */
export const AI_SECURITY_COMMAND_LIMITS = { apps: 500, recent: 50 } as const;

/**
 * SHIELD: Command — one data source's AI security findings across its apps,
 * for the organisation-wide security view: counts per app, check and action,
 * and the latest events' labels. Never the detail, tool, rules, findings or
 * customer columns.
 */
export function aiSecurityCommandQueries(tenantId: string, window: { start: Date; end: Date }) {
	const where = `${tenantPredicate(tenantId)} AND occurred_at >= ${ch(window.start)} AND occurred_at <= ${ch(window.end)}`;
	const table = COLLECTOR_TABLES.aiSecurityEvents;
	return {
		byAppCheck: `SELECT app, check_name, action, sum(count) AS events FROM ${table} FINAL WHERE ${where}
			GROUP BY app, check_name, action ORDER BY events DESC, app, check_name, action LIMIT ${AI_SECURITY_COMMAND_LIMITS.apps}`,
		recent: `SELECT event_id, toString(occurred_at) AS occurred, app, check_name, kind, action, count FROM ${table} FINAL WHERE ${where}
			ORDER BY occurred_at DESC, event_id LIMIT ${AI_SECURITY_COMMAND_LIMITS.recent}`,
	};
}

/** Counts per check, kind and action over the last `days`, and the 50 most recent events, for one app. */
export async function aiSecuritySummary(tenantId: string, app: string, days = 7): Promise<AiSecuritySummary> {
	if (!isValidTenantId(tenantId)) throw new Error("Unknown tenant.");
	const d = Math.max(1, Math.min(90, Math.floor(days)));
	const where = `${tenantPredicate(tenantId)} AND app = '${esc(app)}' AND occurred_at >= now() - INTERVAL ${d} DAY`;
	const table = COLLECTOR_TABLES.aiSecurityEvents;
	const [counts, recent] = await Promise.all([
		readCollector<Record<string, unknown>>(`SELECT check_name, kind, action, sum(count) AS events FROM ${table} FINAL WHERE ${where} GROUP BY check_name, kind, action ORDER BY events DESC LIMIT 200`, tenantId),
		readCollector<Record<string, unknown>>(
			`SELECT event_id, toString(occurred_at) AS occurred_at, check_name, kind, mode, action, source, tool, server, rules, detail, count, customer_tenant FROM ${table} FINAL WHERE ${where} ORDER BY occurred_at DESC LIMIT 50`,
			tenantId
		),
	]);
	const rowsOf = (r: Record<string, unknown>[]) => r;
	return {
		days: d,
		byCheck: rowsOf(counts).map((r) => ({ check: text(r.check_name), kind: text(r.kind), action: text(r.action), events: Number(r.events) || 0 })),
		recent: rowsOf(recent).map((r) => ({
			eventId: text(r.event_id),
			occurredAt: text(r.occurred_at),
			check: text(r.check_name),
			kind: text(r.kind),
			mode: text(r.mode),
			action: text(r.action),
			source: text(r.source),
			tool: text(r.tool),
			server: text(r.server),
			rules: text(r.rules),
			detail: text(r.detail),
			count: Number(r.count) || 1,
			customer: text(r.customer_tenant),
		})),
	};
}
