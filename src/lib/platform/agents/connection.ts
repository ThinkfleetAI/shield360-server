/**
 * SHIELD: whether each registered app or agent is connected now, for the
 * inventory list (green / amber / red).
 *
 *   connected     telemetry or a guard heartbeat in the last 10 minutes
 *   idle          last activity within 24 hours
 *   disconnected  nothing for longer
 *
 * Activity is the later of the summary's `last_seen` (the materializer writes
 * it each minute from spans and controller heartbeats) and the SDK's guard
 * heartbeat (every few minutes even when the app serves nothing), so an idle
 * but running app still reads as connected.
 */
import { intelligenceDataCollector } from "@/lib/platform/common";
import { ch } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import type { AgentConnection, UnifiedAgent } from "@/types/agents";

export const CONNECTED_WINDOW_MS = 10 * 60_000;
export const IDLE_WINDOW_MS = 24 * 3_600_000;
export const HEARTBEAT_APPS_LIMIT = 1000;

/** A stored time ("2026-10-31 01:02:03.456", UTC, or ISO 8601) as a Date, or null. */
export function storedTime(value: unknown): Date | null {
	if (typeof value !== "string" || !value.trim()) return null;
	const text = value.trim();
	const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text : `${text.replace(" ", "T").replace(/(\.\d{3})\d*$/, "$1")}Z`;
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) || date.getTime() <= 0 ? null : date;
}

export function connectionOf(lastActivity: Date | null, now: Date): AgentConnection {
	if (!lastActivity) return "disconnected";
	const age = now.getTime() - lastActivity.getTime();
	if (age <= CONNECTED_WINDOW_MS) return "connected";
	if (age <= IDLE_WINDOW_MS) return "idle";
	return "disconnected";
}

/** The latest guard heartbeat per app in the last day, tenant-scoped. */
export function heartbeatQuery(tenantId: string, now: Date): string {
	return `SELECT app, toString(max(seen_at)) AS last FROM ${COLLECTOR_TABLES.guardHeartbeats}
		WHERE ${tenantPredicate(tenantId)} AND seen_at >= ${ch(new Date(now.getTime() - IDLE_WINDOW_MS))} AND app != ''
		GROUP BY app ORDER BY app LIMIT ${HEARTBEAT_APPS_LIMIT}`;
}

/** Heartbeats by app. Fails soft: no table or a failed read means no heartbeats, never a failed list. */
export async function readHeartbeats(tenantId: string | null | undefined, now: Date): Promise<Map<string, Date>> {
	const out = new Map<string, Date>();
	if (!tenantId) return out;
	try {
		const { data, err } = await intelligenceDataCollector({ query: heartbeatQuery(tenantId, now) }, "query", tenantId);
		if (err) return out;
		for (const row of (data || []) as Record<string, unknown>[]) {
			const at = storedTime(row.last);
			if (typeof row.app === "string" && at) out.set(row.app, at);
		}
	} catch {
		// Fall through with what we have.
	}
	return out;
}

/** Each agent with its last activity and connection. Coding agents have no SDK heartbeat. */
export function withConnection(agents: UnifiedAgent[], heartbeats: Map<string, Date>, now: Date): UnifiedAgent[] {
	return agents.map((agent) => {
		const seen = storedTime(agent.last_seen);
		const beat = agent.source === "coding" ? undefined : heartbeats.get(agent.service_name);
		const last = seen && beat ? (beat > seen ? beat : seen) : seen || beat || null;
		return { ...agent, last_activity: last ? last.toISOString() : null, connection: connectionOf(last, now) };
	});
}
