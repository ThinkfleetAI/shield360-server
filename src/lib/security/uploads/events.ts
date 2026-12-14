import { intelligenceDataCollector } from "@/lib/platform/common";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { ch, num, type Window } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import type { UploadEventRow } from "./shared";

// SHIELD: uploads — blocked and flagged uploads over a window (Security →
// Application security → Uploads): runtime protection events of
// `malicious_upload` and `upload_backdoor`, one row per app, route, rule,
// decision and kind of file, newest first. Every query carries the tenant's
// predicate and bound parameters. No file name or content exists to read.

export const UPLOAD_EVENTS_LIMIT = 200;

export function uploadEventQuery(tenantId: string, window: Window, app?: string) {
	const where = [
		tenantPredicate(tenantId),
		`occurred_at >= ${ch(window.start)}`,
		`occurred_at <= ${ch(window.end)}`,
		"attack IN ('malicious_upload', 'upload_backdoor')",
		...(app ? ["app = {app:String}"] : []),
	].join(" AND ");
	return {
		query: `SELECT app, route, any(method) AS method, attack, rule, decision, upload_type, any(upload_kind) AS upload_kind, upload_ext,
			max(upload_size) AS upload_size, argMax(upload_sha256, occurred_at) AS upload_sha256, groupUniqArrayIf(10)(upload_sha256, upload_sha256 != '') AS upload_sha256s, any(upload_signature) AS upload_signature,
			any(upload_engine) AS upload_engine, any(upload_dest) AS upload_dest, max(upload_action) AS upload_action, sum(count) AS events,
			toString(max(occurred_at)) AS last_seen, argMax(event_id, occurred_at) AS latest_event_id
			FROM ${COLLECTOR_TABLES.raspEvents} FINAL WHERE ${where}
			GROUP BY app, route, attack, rule, decision, upload_type, upload_ext
			ORDER BY max(occurred_at) DESC LIMIT ${UPLOAD_EVENTS_LIMIT + 1}`,
		params: (app ? { app } : {}) as Record<string, string>,
	};
}

const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

export async function getUploadEvents(tenantId: string, window: Window, app?: string): Promise<{ rows: UploadEventRow[]; truncated: boolean; unavailable: boolean }> {
	const q = uploadEventQuery(tenantId, window, app);
	if (!q.query.includes(tenantPredicate(tenantId))) throw new Error("A collector query was about to run without its tenant filter.");
	let data: Record<string, unknown>[];
	try {
		const out = await intelligenceDataCollector({ query: q.query, query_params: q.params }, "query", tenantId);
		if (out.err) throw new Error(typeof out.err === "string" ? out.err : "ClickHouse query failed");
		data = (out.data || []) as Record<string, unknown>[];
	} catch (err) {
		if (!isMissingTable(err)) {
			const { consoleLog } = await import("@/utils/log");
			consoleLog(`Upload events read failed: ${err instanceof Error ? err.name : "error"}`);
		}
		return { rows: [], truncated: false, unavailable: true };
	}
	const rows = data.slice(0, UPLOAD_EVENTS_LIMIT).map((r) => ({
		app: str(r.app),
		route: str(r.route),
		method: str(r.method),
		attack: str(r.attack),
		rule: str(r.rule),
		decision: str(r.decision),
		type: str(r.upload_type),
		kind: str(r.upload_kind),
		ext: str(r.upload_ext),
		size: num(r.upload_size),
		sha256: str(r.upload_sha256),
		sha256s: Array.isArray(r.upload_sha256s) ? (r.upload_sha256s as unknown[]).map(str).filter((h) => /^[0-9a-f]{64}$/i.test(h)) : [],
		signature: str(r.upload_signature),
		engine: str(r.upload_engine),
		dest: str(r.upload_dest),
		action: str(r.upload_action),
		count: num(r.events),
		lastSeen: str(r.last_seen),
		eventId: str(r.latest_event_id),
	}));
	return { rows, truncated: data.length > UPLOAD_EVENTS_LIMIT, unavailable: false };
}
