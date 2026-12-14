import prisma from "@/lib/prisma";
import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { dataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import type { PullRow } from "@/lib/platform/connectors/pull/crud";
import { parseObject } from "@/lib/platform/connectors/pull/secrets";
import type { NetworkPolicy } from "@/lib/platform/agent-gateway/http";
import {
	breakdownsOf,
	copilotScope,
	CopilotAuditEvent,
	CopilotBreakdown,
	CopilotClient,
	CopilotOrgDay,
	CopilotSeatActivity,
	CopilotUserDay,
	orgDayOf,
	readAuditEvents,
	readDailyReport,
	userDayOf,
} from "./github";
import {
	COPILOT_AUDIT_EVENTS_TABLE,
	COPILOT_ORG_DAILY_TABLE,
	COPILOT_SEAT_ACTIVITY_TABLE,
	COPILOT_TABLES,
	COPILOT_USAGE_BREAKDOWN_TABLE,
	COPILOT_USER_DAILY_TABLE,
} from "./table-details";

// The GitHub Copilot connector's usage pull, run after its seat and cost sync
// (lib/platform/spend/sync.ts). A failure here is reported in the sync
// message and never undoes the seats and costs already written: the metrics
// API needs the usage-metrics policy on, the audit log needs GitHub
// Enterprise Cloud, and either can be missing while seats work.

/** Days read on the first sync; GitHub keeps day reports for a year. */
export const FIRST_SYNC_DAYS = 28;
/** Days re-read on later syncs: reports for recent days can arrive late. */
export const RESYNC_DAYS = 3;
/** Audit-log days read on the first sync (GitHub keeps 180). */
export const FIRST_AUDIT_DAYS = 90;

export type CopilotUsageSettings = {
	org: string;
	enterprise: string;
	usageMetrics: boolean;
	auditLog: boolean;
};

export function copilotUsageSettings(settings: Record<string, unknown>): CopilotUsageSettings {
	return {
		org: String(settings.org || ""),
		enterprise: String(settings.enterprise || "").trim(),
		// On unless switched off: the token that reads seats usually reads metrics.
		usageMetrics: settings.usageMetrics !== false && settings.usageMetrics !== "false",
		// Off unless switched on: it needs Enterprise Cloud and another scope.
		auditLog: settings.auditLog === true || settings.auditLog === "true",
	};
}

const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const chTime = (iso: string | null) => {
	if (!iso) return null;
	const d = new Date(iso);
	return Number.isNaN(d.getTime()) ? null : d.toISOString().replace("T", " ").replace("Z", "");
};

/** The days to read, oldest first, ending yesterday (UTC): today has no report yet. */
export function daysToRead(count: number, now = new Date()): string[] {
	const out: string[] = [];
	for (let i = count; i >= 1; i--) {
		out.push(dayOf(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i))));
	}
	return out;
}

async function command(query: string, tenantId: string) {
	const { err } = await dataCollector({ query }, "command", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse command failed");
}

async function insert(table: string, values: Record<string, unknown>[], tenantId: string) {
	for (let i = 0; i < values.length; i += 5000) {
		const { err } = await dataCollector({ table, values: values.slice(i, i + 5000) }, "insert", tenantId);
		if (err) throw new Error(typeof err === "string" ? err : "ClickHouse insert failed");
	}
}

type Pulled = {
	seats: CopilotSeatActivity[];
	users: CopilotUserDay[];
	breakdowns: CopilotBreakdown[];
	orgDays: CopilotOrgDay[];
	audit: CopilotAuditEvent[];
	days: string[];
	auditSince: string | null;
};

async function writeTenant(tenantId: string, row: PullRow, scopeKind: string, owner: string, p: Pulled, syncedAt: Date) {
	const at = chTime(syncedAt.toISOString())!;
	const where = `${tenantPredicate(tenantId)} AND connector_id = '${esc(row.id)}'`;
	const keys = { database_config_id: tenantId, connector_id: row.id, scope: scopeKind, owner, synced_at: at };
	await insert(
		COPILOT_SEAT_ACTIVITY_TABLE,
		p.seats.map((s) => ({
			...keys,
			user_login: s.user_login,
			plan: s.plan,
			assigning_team: s.assigning_team,
			created_at: chTime(s.created_at),
			last_activity_at: chTime(s.last_activity_at),
			last_activity_editor: s.last_activity_editor,
			last_authenticated_at: chTime(s.last_authenticated_at),
			pending_cancellation_date: s.pending_cancellation_date,
		})),
		tenantId
	);
	await command(`DELETE FROM ${COPILOT_SEAT_ACTIVITY_TABLE} WHERE ${where} AND synced_at < '${at}'`, tenantId);
	if (p.days.length) {
		const first = p.days[0];
		await insert(COPILOT_USER_DAILY_TABLE, p.users.map((u) => ({ ...keys, ...u })), tenantId);
		await insert(COPILOT_USAGE_BREAKDOWN_TABLE, p.breakdowns.map((b) => ({ ...keys, ...b })), tenantId);
		await insert(COPILOT_ORG_DAILY_TABLE, p.orgDays.map((o) => ({ ...keys, ...o })), tenantId);
		// The re-read days are replaced; older days keep what earlier syncs found.
		for (const table of [COPILOT_USER_DAILY_TABLE, COPILOT_USAGE_BREAKDOWN_TABLE, COPILOT_ORG_DAILY_TABLE]) {
			await command(`DELETE FROM ${table} WHERE ${where} AND day >= '${first}' AND synced_at < '${at}'`, tenantId);
		}
	}
	if (p.audit.length) {
		await insert(COPILOT_AUDIT_EVENTS_TABLE, p.audit.map((e) => ({ ...keys, ...e, at: chTime(e.at) })), tenantId);
	}
}

export type CopilotUsageOutcome = { parts: string[]; warnings: string[] };

/**
 * Reads Copilot usage, seat activity and (when switched on) audit events and
 * writes them to every tenant the connector writes to.
 */
export async function syncCopilotUsage(
	row: PullRow,
	tenants: string[],
	input: { settings: Record<string, unknown>; token: string; apiBase?: string; network: NetworkPolicy; seats: CopilotSeatActivity[] },
	syncedAt = new Date()
): Promise<CopilotUsageOutcome> {
	const s = copilotUsageSettings(input.settings);
	const warnings: string[] = [];
	const parts: string[] = [];
	const scope = copilotScope(s.org, s.enterprise);
	const client: CopilotClient = {
		base: (input.apiBase || "https://api.github.com").replace(/\/+$/, ""),
		token: input.token,
		scope,
		network: input.network,
	};
	const meta = parseObject((await prisma.connectorInstance.findUnique({ where: { id: row.id }, select: { metadata: true } }))?.metadata);
	const pulled: Pulled = { seats: input.seats, users: [], breakdowns: [], orgDays: [], audit: [], days: [], auditSince: null };

	if (s.usageMetrics) {
		const days = daysToRead(meta.copilotUsageFrom ? RESYNC_DAYS : FIRST_SYNC_DAYS, syncedAt);
		const totalsReport = scope.kind === "enterprise" ? "enterprise-1-day" : "organization-1-day";
		try {
			for (const day of days) {
				for (const r of await readDailyReport(client, "users-1-day", day)) {
					const u = userDayOf(r, day);
					if (!u) continue;
					pulled.users.push(u);
					pulled.breakdowns.push(...breakdownsOf(r, u.day, u.user_login));
				}
				for (const r of await readDailyReport(client, totalsReport, day)) {
					const o = orgDayOf(r, day);
					if (o) pulled.orgDays.push(o);
				}
			}
			pulled.days = days;
			const people = new Set(pulled.users.map((u) => u.user_login)).size;
			parts.push(`Copilot usage for ${days.length} days (${people} ${people === 1 ? "person" : "people"})`);
		} catch (error) {
			warnings.push(`Copilot usage metrics not read: ${(error as Error).message.slice(0, 200)}`);
			pulled.users = [];
			pulled.breakdowns = [];
			pulled.orgDays = [];
		}
	}

	if (s.auditLog) {
		const since =
			typeof meta.copilotAuditThrough === "string" && /^\d{4}-\d{2}-\d{2}$/.test(meta.copilotAuditThrough)
				? meta.copilotAuditThrough
				: dayOf(new Date(syncedAt.getTime() - FIRST_AUDIT_DAYS * 86_400_000));
		try {
			pulled.audit = await readAuditEvents(client, since);
			pulled.auditSince = since;
			parts.push(`${pulled.audit.length} Copilot audit ${pulled.audit.length === 1 ? "event" : "events"}`);
		} catch (error) {
			warnings.push(`Copilot audit log not read: ${(error as Error).message.slice(0, 200)}`);
		}
	}

	for (const tenant of tenants) await writeTenant(tenant, row, scope.kind, scope.owner, pulled, syncedAt);

	const latest = await prisma.connectorInstance.findUnique({ where: { id: row.id }, select: { metadata: true } });
	const next = { ...parseObject(latest?.metadata) };
	if (pulled.days.length) next.copilotUsageFrom = (meta.copilotUsageFrom as string) || pulled.days[0];
	// Re-read from the day before the last sync, so a late event is not missed (rows dedupe on event id).
	if (pulled.auditSince) next.copilotAuditThrough = dayOf(new Date(syncedAt.getTime() - 86_400_000));
	if (pulled.days.length || pulled.auditSince) {
		await prisma.connectorInstance.update({ where: { id: row.id }, data: { metadata: JSON.stringify(next) } });
	}
	return { parts, warnings };
}

/** Removes a Copilot connector's usage rows from every tenant. */
export async function deleteCopilotUsage(row: PullRow, tenants: string[]) {
	for (const tenant of tenants) {
		for (const table of COPILOT_TABLES) {
			await command(`DELETE FROM ${table} WHERE ${tenantPredicate(tenant)} AND connector_id = '${esc(row.id)}'`, tenant).catch(() => undefined);
		}
	}
}
