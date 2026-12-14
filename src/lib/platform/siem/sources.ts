import prisma from "@/lib/prisma";
import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { readCollector } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { isValidTenantId, tenantPredicate } from "@/lib/platform/collector/tenant";
import { AGENT_TOOL_CALLS_TABLE } from "@/lib/platform/agent-gateway/table-details";
import { PROVENANCE_TABLE } from "@/lib/platform/provenance/record";
import {
	auditEventToOcsf,
	gatewayDenialToOcsf,
	provenanceToOcsf,
	interactionToOcsf,
	type InteractionSiemRow,
	openShellSpanToOcsf,
	type OpenShellSiemRow,
	type ProvenanceSiemRow,
	guardEventToOcsf,
	networkObservationToOcsf,
	type AuditRow,
	type EventContext,
	type GatewayRow,
	type GuardRow,
	type NetworkRow,
} from "@/lib/platform/siem/ocsf";
import type { SecurityEvent, SiemCategory } from "@/lib/platform/siem/types";
// SHIELD: NVIDIA OpenShell sandbox decisions.
import { OPENSHELL_ATTRS, OPENSHELL_INGESTED_AT } from "@/lib/platform/openshell/attributes";

// Reading new events for one stream, after its cursor.
//
// A stream is one source in one place: the organisation's audit log, or one
// database config's guard events, network observations or gateway denials.
// Each read is bounded (`limit`) and walks a time-ordered key, never a whole
// table:
//
//   audit     PostgreSQL, (created_at, id), on the (organisation_id,
//             created_at) index.
//   guard     ClickHouse, (ingested_at, event_id), with occurred_at bounded
//             to a week before the cursor so the read is a range of the
//             table's (tenant, occurred_at) sort key.
//   network   ClickHouse, (ingested_at, row key), first_seen bounded the same
//             way (it is the partition key).
//   gateway   ClickHouse, (created_at, id) on the denials only; created_at
//             is the partition key.
//
// ClickHouse streams key on when a row arrived, not when it happened, so an
// event reported late (a laptop back online) is still exported. Rows newer
// than a few seconds are left for the next run: rows written in the same
// second can still be arriving, and a cursor past them would skip them.
// An event that arrives more than LATE_ARRIVAL_DAYS after it happened is not
// exported.

export const LATE_ARRIVAL_DAYS = 7;
/** Rows younger than this are left for the next run. */
export const SETTLE_SECONDS = 10;

export type Cursor = { t: string; id: string };

// SHIELD: "openshell" — NVIDIA OpenShell sandbox decisions, from the config's own otel_traces.
export type StreamKind = "audit" | "guard" | "network" | "gateway" | "provenance" | "interaction" | "openshell";

export type StreamSpec = {
	key: string;
	kind: StreamKind;
	/** The database config for ClickHouse streams. */
	databaseConfigId?: string;
	/** The project and environment that config belongs to. */
	projectId?: string;
	environment?: string;
};

export type ReadResult = {
	events: SecurityEvent[];
	/** Where the cursor moves once these events are delivered. */
	next: Cursor | null;
	/** Whether more rows were waiting beyond this batch. */
	more: boolean;
};

export type AuditScope = {
	organisationId: string;
	/** For a project destination: only audit records tied to these configs. */
	databaseConfigIds?: string[];
	categories: SiemCategory[];
};

const secondsOf = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const msOf = (iso: string) => Math.floor(Date.parse(iso));

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ZERO_UUID = "00000000-0000-0000-0000-000000000000";
const DIGITS = /^\d{1,20}$/;

/** A cursor whose time parses. Anything else starts at `fallback`. */
export function validCursor(cursor: unknown, fallback: Date): Cursor {
	const c = cursor as Partial<Cursor> | undefined;
	if (c && typeof c.t === "string" && Number.isFinite(Date.parse(c.t)) && typeof c.id === "string") {
		return { t: new Date(c.t).toISOString(), id: c.id.slice(0, 128) };
	}
	return { t: fallback.toISOString(), id: "" };
}

// ------------------------------------------------------------------- audit

export async function readAudit(scope: AuditScope, cursor: Cursor, limit: number, now = new Date()): Promise<ReadResult> {
	const wantsAudit = scope.categories.includes("audit");
	const wantsAuth = scope.categories.includes("authentication");
	if (!wantsAudit && !wantsAuth) return { events: [], next: null, more: false };
	const after = new Date(cursor.t);
	const settled = new Date(now.getTime() - 5000);
	const rows = (await prisma.auditEvent.findMany({
		where: {
			organisationId: scope.organisationId,
			...(scope.databaseConfigIds ? { databaseConfigId: { in: scope.databaseConfigIds } } : {}),
			...(wantsAudit && wantsAuth ? {} : wantsAuth ? { category: "auth" } : { category: { not: "auth" } }),
			createdAt: { lte: settled },
			OR: [{ createdAt: { gt: after } }, { createdAt: after, id: { gt: cursor.id } }],
		},
		orderBy: [{ createdAt: "asc" }, { id: "asc" }],
		take: limit,
	})) as AuditRow[];
	const ctx: EventContext = { organisationId: scope.organisationId };
	const events = rows.map((row) => auditEventToOcsf(row, { ...ctx, databaseConfigId: row.databaseConfigId || undefined }));
	const last = rows[rows.length - 1];
	return {
		events,
		next: last ? { t: new Date(last.createdAt).toISOString(), id: last.id } : null,
		more: rows.length === limit,
	};
}

// -------------------------------------------------------------- ClickHouse

function requireTenant(tenantId: string | undefined): string {
	if (!tenantId || !isValidTenantId(tenantId)) throw new Error("A SIEM stream was read without a valid tenant.");
	return tenantId;
}

export function guardQuery(tenantId: string, cursor: Cursor, limit: number): string {
	const sec = secondsOf(cursor.t);
	const lookback = sec - LATE_ARRIVAL_DAYS * 86400;
	return `SELECT event_id, toUnixTimestamp64Milli(occurred_at) AS occurred_ms, toUnixTimestamp(ingested_at) AS ingested_s,
		action, source, client, target, kinds, tool, hook_event, guard_name, session_id, model, findings,
		user_name, host_name, os_type, environment, policy_version, override_reason
	FROM ${COLLECTOR_TABLES.guardEvents} FINAL
	WHERE ${tenantPredicate(tenantId)}
		AND occurred_at >= toDateTime(${lookback})
		AND (ingested_at, event_id) > (toDateTime(${sec}), '${esc(cursor.id)}')
		AND ingested_at <= now() - INTERVAL ${SETTLE_SECONDS} SECOND
	ORDER BY ingested_at, event_id
	LIMIT ${Math.floor(limit)}`;
}

const NETWORK_KEY = "cityHash64(host_name, provider, process, process_path, os_user, first_seen)";

export function networkQuery(tenantId: string, cursor: Cursor, limit: number): string {
	const sec = secondsOf(cursor.t);
	const lookback = sec - LATE_ARRIVAL_DAYS * 86400;
	const id = DIGITS.test(cursor.id) ? cursor.id : "0";
	return `SELECT toString(${NETWORK_KEY}) AS row_key, toUnixTimestamp(ingested_at) AS ingested_s,
		toUnixTimestamp64Milli(first_seen) AS first_seen_ms, toUnixTimestamp64Milli(last_seen) AS last_seen_ms,
		process, process_path, pid, os_user, provider, samples, key_fingerprints, user_name, host_name, os_type, environment
	FROM ${COLLECTOR_TABLES.networkObservations} FINAL
	WHERE ${tenantPredicate(tenantId)}
		AND first_seen >= toDateTime(${lookback})
		AND (ingested_at, ${NETWORK_KEY}) > (toDateTime(${sec}), toUInt64(${id}))
		AND ingested_at <= now() - INTERVAL ${SETTLE_SECONDS} SECOND
	ORDER BY ingested_at, ${NETWORK_KEY}
	LIMIT ${Math.floor(limit)}`;
}

export function gatewayQuery(tenantId: string, cursor: Cursor, limit: number): string {
	const ms = msOf(cursor.t);
	const id = UUID.test(cursor.id) ? cursor.id : ZERO_UUID;
	return `SELECT toString(id) AS id, toUnixTimestamp64Milli(created_at) AS created_ms, agent_id, agent_name, method, tool,
		resource_kind, resource_id, outcome
	FROM ${AGENT_TOOL_CALLS_TABLE}
	WHERE ${tenantPredicate(tenantId)}
		AND outcome = 'denied'
		AND created_at >= fromUnixTimestamp64Milli(toInt64(${ms}))
		AND (created_at, id) > (fromUnixTimestamp64Milli(toInt64(${ms})), toUUID('${id}'))
		AND created_at <= now64(3) - INTERVAL ${SETTLE_SECONDS} SECOND
	ORDER BY created_at, id
	LIMIT ${Math.floor(limit)}`;
}

// SHIELD: activity provenance — (ingested_at, record_id), occurred_at bounded
// like guard events so the read is a range of the (tenant, occurred_at) key.
export function provenanceQuery(tenantId: string, cursor: Cursor, limit: number): string {
	const sec = secondsOf(cursor.t);
	const lookback = sec - LATE_ARRIVAL_DAYS * 86400;
	const id = /^[0-9a-f]{0,32}$/.test(cursor.id) ? cursor.id : "";
	return `SELECT record_id, toUnixTimestamp64Milli(occurred_at) AS occurred_ms, toUnixTimestamp(ingested_at) AS ingested_s,
		source, agent, model, action_type, action_tool, action_text, target_kind, target_host, target_resource, cloud_resource_key,
		host_name, os_type, initiating_human, acting_principal, privilege_level, result, exit_code, policy_decision,
		approval_decision, approval_by, session_id, trace_id, span_id, cost_usd, record_hash
	FROM ${PROVENANCE_TABLE} FINAL
	WHERE ${tenantPredicate(tenantId)}
		AND occurred_at >= toDateTime(${lookback})
		AND action_type NOT IN ('session', 'approval')
		AND (ingested_at, record_id) > (toDateTime(${sec}), '${id}')
		AND ingested_at <= now() - INTERVAL ${SETTLE_SECONDS} SECOND
	ORDER BY ingested_at, record_id
	LIMIT ${Math.floor(limit)}`;
}

// SHIELD: interaction records — (ingested_at, event_id), occurred_at bounded
// like guard events. Never the prompt or response text: only whether any is
// stored. A record sent again with its reply is read again and exported under
// the same event id, so a SIEM deduplicates it.
export function interactionQuery(tenantId: string, cursor: Cursor, limit: number): string {
	const sec = secondsOf(cursor.t);
	const lookback = sec - LATE_ARRIVAL_DAYS * 86400;
	return `SELECT event_id, toUnixTimestamp64Milli(occurred_at) AS occurred_ms, toUnixTimestamp(ingested_at) AS ingested_s,
		source, client, site, account_type, model, prompt_length, attachment_count, attachment_types, kinds, decision, sent,
		policy_version, prompt != '' OR response != '' AS content_stored, user_name, host_name, os_type, environment
	FROM ${COLLECTOR_TABLES.aiInteractions} FINAL
	WHERE ${tenantPredicate(tenantId)}
		AND occurred_at >= toDateTime(${lookback})
		AND (ingested_at, event_id) > (toDateTime(${sec}), '${esc(cursor.id)}')
		AND ingested_at <= now() - INTERVAL ${SETTLE_SECONDS} SECOND
	ORDER BY ingested_at, event_id
	LIMIT ${Math.floor(limit)}`;
}

// SHIELD: NVIDIA OpenShell — sandbox decisions are spans in the config's own
// database (no tenant column: the database is the tenant). The key is when
// the platform received the span (openshell.ingested_at, stamped by the
// device route; a span from before the stamp falls back to its own time) and
// its span id, with Timestamp bounded to a week before the cursor so the read
// is a range of the table's daily partitions. Only the attributes Shield360
// kept are selected.
const OPENSHELL_RECEIVED = `if(toUInt64OrZero(SpanAttributes['${OPENSHELL_INGESTED_AT}']) = 0, toUInt64(toUnixTimestamp64Milli(Timestamp)), toUInt64OrZero(SpanAttributes['${OPENSHELL_INGESTED_AT}']))`;
const SPAN_ID = /^[0-9a-f]{16}$/;

export function openShellQuery(table: string, cursor: Cursor, limit: number): string {
	const ms = msOf(cursor.t);
	const lookback = ms - LATE_ARRIVAL_DAYS * 86400000;
	const id = SPAN_ID.test(cursor.id) ? cursor.id : "";
	const a = (key: string) => `SpanAttributes['${key}']`;
	const A = OPENSHELL_ATTRS;
	return `SELECT TraceId AS trace_id, SpanId AS span_id, SpanName AS span_name, toUnixTimestamp64Milli(Timestamp) AS time_ms, ${OPENSHELL_RECEIVED} AS received_ms,
		${a(A.class)} AS cls, ${a(A.activity)} AS activity, ${a(A.decision)} AS decision, ${a(A.disposition)} AS disposition, ${a(A.severity)} AS severity,
		${a(A.reason)} AS reason, ${a(A.destHost)} AS dest_host, ${a(A.destPort)} AS dest_port, ${a(A.httpMethod)} AS http_method, ${a(A.httpScheme)} AS http_scheme,
		${a(A.httpPath)} AS http_path, ${a(A.executable)} AS executable, ${a(A.agent)} AS agent, ${a(A.policyRule)} AS policy_rule, ${a(A.policyEngine)} AS policy_engine,
		${a(A.policyHash)} AS policy_hash, ${a(A.policyChanged)} AS policy_changed, ${a(A.configState)} AS config_state, ${a(A.sandboxId)} AS sandbox_id,
		${a(A.sandboxName)} AS sandbox_name, ${a(A.workspace)} AS workspace, ${a(A.version)} AS openshell_version, ${a(A.ocsfVersion)} AS ocsf_version,
		ResourceAttributes['host.name'] AS host_name, ResourceAttributes['user.name'] AS user_name
	FROM ${table}
	WHERE ServiceName = 'openshell' AND startsWith(SpanName, 'openshell.')
		AND Timestamp >= fromUnixTimestamp64Milli(toInt64(${lookback}))
		AND (received_ms, SpanId) > (toUInt64(${ms}), '${id}')
		AND received_ms <= toUnixTimestamp64Milli(now64(3)) - ${SETTLE_SECONDS * 1000}
	ORDER BY received_ms, SpanId
	LIMIT ${Math.floor(limit)}`;
}

async function readOpenShell(tenantId: string, ctx: EventContext, cursor: Cursor, limit: number): Promise<ReadResult> {
	const { traceReadScope, queryScopedTracesSql } = await import("@/lib/platform/traces/clickhouse-read");
	const scope = await traceReadScope(tenantId);
	const { data, err } = await queryScopedTracesSql(openShellQuery(scope.table, cursor, limit), scope, tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "OpenShell sandbox decisions could not be read.");
	const rows = (Array.isArray(data) ? data : []) as OpenShellSiemRow[];
	const last = rows[rows.length - 1];
	return {
		events: rows.map((r) => openShellSpanToOcsf(r, ctx)),
		next: last ? { t: isoFromMs(last.received_ms), id: last.span_id } : null,
		more: rows.length === limit,
	};
}

function contextOf(spec: StreamSpec, organisationId: string): EventContext {
	return { organisationId, projectId: spec.projectId, databaseConfigId: spec.databaseConfigId, environment: spec.environment };
}

const isoFromSeconds = (s: unknown) => new Date(Number(s) * 1000).toISOString();
const isoFromMs = (ms: unknown) => new Date(Number(ms)).toISOString();

export async function readClickHouseStream(
	spec: StreamSpec,
	organisationId: string,
	cursor: Cursor,
	limit: number
): Promise<ReadResult> {
	const tenantId = requireTenant(spec.databaseConfigId);
	const ctx = contextOf(spec, organisationId);
	if (spec.kind === "guard") {
		const rows = await readCollector<GuardRow>(guardQuery(tenantId, cursor, limit), tenantId);
		const last = rows[rows.length - 1];
		return {
			events: rows.map((r) => guardEventToOcsf(r, ctx)),
			next: last ? { t: isoFromSeconds(last.ingested_s), id: last.event_id } : null,
			more: rows.length === limit,
		};
	}
	if (spec.kind === "network") {
		const rows = await readCollector<NetworkRow>(networkQuery(tenantId, cursor, limit), tenantId);
		const last = rows[rows.length - 1];
		return {
			events: rows.map((r) => networkObservationToOcsf(r, ctx)),
			next: last ? { t: isoFromSeconds(last.ingested_s), id: String(last.row_key) } : null,
			more: rows.length === limit,
		};
	}
	if (spec.kind === "gateway") {
		const rows = await readCollector<GatewayRow>(gatewayQuery(tenantId, cursor, limit), tenantId);
		const last = rows[rows.length - 1];
		return {
			events: rows.map((r) => gatewayDenialToOcsf(r, ctx)),
			next: last ? { t: isoFromMs(last.created_ms), id: last.id } : null,
			more: rows.length === limit,
		};
	}
	if (spec.kind === "provenance") {
		const rows = await readCollector<ProvenanceSiemRow>(provenanceQuery(tenantId, cursor, limit), tenantId);
		const last = rows[rows.length - 1];
		return {
			events: rows.map((r) => provenanceToOcsf(r, ctx)),
			next: last ? { t: isoFromSeconds(last.ingested_s), id: last.record_id } : null,
			more: rows.length === limit,
		};
	}
	if (spec.kind === "interaction") {
		const rows = await readCollector<InteractionSiemRow>(interactionQuery(tenantId, cursor, limit), tenantId);
		const last = rows[rows.length - 1];
		return {
			events: rows.map((r) => interactionToOcsf(r, ctx)),
			next: last ? { t: isoFromSeconds(last.ingested_s), id: last.event_id } : null,
			more: rows.length === limit,
		};
	}
	// SHIELD: NVIDIA OpenShell sandbox decisions.
	if (spec.kind === "openshell") return readOpenShell(tenantId, ctx, cursor, limit);
	throw new Error(`Unknown ClickHouse stream kind: ${spec.kind}`);
}

// --------------------------------------------------------------- streams

export type ConfigRef = { id: string; projectId: string | null; environment: string };

/** The streams a destination reads, from its categories and the configs in scope. */
export function streamsFor(categories: SiemCategory[], configs: ConfigRef[]): StreamSpec[] {
	const streams: StreamSpec[] = [];
	if (categories.includes("audit") || categories.includes("authentication")) streams.push({ key: "audit", kind: "audit" });
	const perConfig: [SiemCategory, StreamKind][] = [
		["data_protection", "guard"],
		["shadow_ai", "network"],
		["agent_gateway", "gateway"],
		// SHIELD: activity provenance.
		["agent_activity", "provenance"],
		// SHIELD: interaction records.
		["ai_interaction", "interaction"],
		// SHIELD: NVIDIA OpenShell sandbox decisions.
		["agent_sandbox", "openshell"],
	];
	for (const config of configs) {
		if (!isValidTenantId(config.id)) continue;
		for (const [category, kind] of perConfig) {
			if (!categories.includes(category)) continue;
			streams.push({
				key: `${kind}.${config.id}`,
				kind,
				databaseConfigId: config.id,
				projectId: config.projectId || undefined,
				environment: config.environment,
			});
		}
	}
	return streams;
}

/** The database configs a destination covers: its project's, or the organisation's. */
export async function configsInScope(organisationId: string, projectId: string | null): Promise<ConfigRef[]> {
	return prisma.databaseConfig.findMany({
		where: { project: { organisationId }, ...(projectId ? { projectId } : {}) },
		select: { id: true, projectId: true, environment: true },
		orderBy: { createdAt: "asc" },
	});
}
