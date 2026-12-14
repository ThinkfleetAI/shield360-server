import { appNameOf } from "@/lib/security/app-identity";
import { connectorDataCollector } from "@/lib/platform/common";
import {
	CollectorColumn,
	CollectorTableSchema,
	IDENTITY_COLUMNS,
	REPORTED_COLUMNS,
	SCHEMA_BY_EVENT,
} from "@/lib/platform/collector/schema";
import { COLLECTOR_EVENTS, COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { TENANT_COLUMN, isValidTenantId } from "@/lib/platform/collector/tenant";
// SHIELD: data retention — guard, injection and sequence records keep only
// what the tenant stores, re-masked here whatever the client sent.
import type { CredentialContext } from "@/lib/platform/retention/credentials";
import { retainEventAttrs } from "@/lib/platform/retention/events";
import type { DataRetentionSettings } from "@/lib/platform/retention/model";
import { contentPolicyFor, raspRetentionFor } from "@/lib/platform/retention/store";
import type { RaspRetentionDays } from "@/lib/platform/retention/rasp-retention";
// SHIELD: free app protection — the free tool keeps RASP rows for the plan's retention.
import { protectionRetentionDays } from "@/lib/billing/app-protection";
import { withPlanRetention } from "@/lib/billing/app-protection-events";
// SHIELD: API keys a machine reports are kept as keyed hint hashes only.
import { normaliseKeyPrints } from "@/lib/platform/spend/key-hints";

// SHIELD: activity provenance — the AI proxy's decisions are actions too.
import { deliverProvenance, hasProvenanceSink } from "@/lib/platform/provenance/sink";
import { recordFromProxyDecision } from "@/lib/platform/provenance/sources";
import type { ProvenanceRecord } from "@/lib/platform/provenance/record";
import "@/lib/platform/provenance/register";

const KEY_FINGERPRINTS_ATTR = "shield360.key_fingerprints";

// Turning what a machine reported into rows.
//
// The platform writes the tenant and the enrolled collector's id itself, from
// the token the request authenticated with. Nothing the payload says about
// either is read, so this is the point where a machine's reach ends at its own
// tenant no matter what it sends.

/** One record as the collector reports it. */
export type ReportedEvent = {
	name?: unknown;
	time?: unknown;
	attrs?: unknown;
};

export type IngestOutcome = {
	accepted: number;
	/** Records whose event name this platform does not know. */
	unknown: number;
	byTable: Record<string, number>;
};

/** A single request's worth of records. The collector sends 500 at a time. */
export const MAX_EVENTS_PER_REQUEST = 2000;

// Long enough for a URL or a fingerprint list, short enough that a misbehaving
// machine cannot use the ingest path as storage.
const MAX_STRING_LENGTH = 8192;

const ZERO_TIME = "1970-01-01 00:00:00.000";

function asString(value: unknown, max = MAX_STRING_LENGTH): string {
	if (value === undefined || value === null) return "";
	if (typeof value === "string") return value.slice(0, max);
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	return "";
}

function asUint(value: unknown): number {
	const n = typeof value === "number" ? value : Number(asString(value));
	if (!Number.isFinite(n) || n < 0) return 0;
	return Math.floor(n);
}

function asBool(value: unknown): number {
	if (typeof value === "boolean") return value ? 1 : 0;
	const text = asString(value).toLowerCase();
	return text === "true" || text === "1" ? 1 : 0;
}

/** ClickHouse DateTime64(3) literal, or the zero time for anything unparsable. */
function asTime(value: unknown): string {
	const text = asString(value);
	if (!text) return ZERO_TIME;
	const date = new Date(text);
	if (Number.isNaN(date.getTime())) return ZERO_TIME;
	return date.toISOString().slice(0, 23).replace("T", " ");
}

function valueFor(
	column: CollectorColumn,
	attrs: Record<string, unknown>,
	recordTime: string
): string | number {
	switch (column.kind) {
		case "recordTime":
			return recordTime;
		case "uint":
			return asUint(attrs[column.attr as string]);
		case "time":
			return asTime(attrs[column.attr as string]);
		case "bool":
			return asBool(attrs[column.attr as string]);
		default: {
			// SHIELD: a column with its own limit keeps that much: less for a
			// free-text reason, more for an interaction's prompt and response.
			return column.maxLength ? asString(attrs[column.attr as string], column.maxLength) : asString(attrs[column.attr as string]);
		}
	}
}

/** SHIELD: security per app — the column naming the app a record is about. */
const APP_COLUMN = "app";
/**
 * SHIELD: the collector ids the platform writes under for apps: SDK guard
 * reports (app/api/guard/events), the guard check API and the controller's
 * OS package inventory (writerMayReport limits it to package records).
 * Enrolled devices have generated ids and never these.
 */
export const APP_WRITERS: ReadonlySet<string> = new Set(["sdk", "api", "controller"]);
/**
 * SHIELD: runtime protection — records only an app's SDK reports (over its API
 * key, collector id "sdk"). An enrolled device or the AI proxy sending one is
 * treated as an unknown record: they cannot add attacks or packages to an app.
 */
export const SDK_ONLY_EVENTS: ReadonlySet<string> = new Set([COLLECTOR_EVENTS.raspEvent, COLLECTOR_EVENTS.raspComponent, COLLECTOR_EVENTS.raspVulnerability]);
const SDK_WRITER = "sdk";
/**
 * SHIELD: OS package inventory — the controller's poll (app/api/controller/poll)
 * writes the OS packages it found on its host and in its containers as
 * package records, under this collector id. It may write nothing else: no
 * attacks, no vulnerability reports, no other table.
 *
 * SHIELD: virtual patching, OS layer — and its runtime containment events,
 * which no other writer may send (CONTROLLER_ONLY_EVENTS): an SDK or an
 * enrolled device cannot claim a controller killed or denied something.
 */
export const CONTROLLER_WRITER = "controller";
export const CONTROLLER_ONLY_EVENTS: ReadonlySet<string> = new Set([COLLECTOR_EVENTS.containmentEvent]);
export const CONTROLLER_EVENTS: ReadonlySet<string> = new Set([COLLECTOR_EVENTS.raspComponent, ...Array.from(CONTROLLER_ONLY_EVENTS)]);

/** Whether a collector may write this event: the controller only its own; controller-only events only the controller; SDK-only events only the SDK and the controller. */
export function writerMayReport(collectorId: string, event: string): boolean {
	if (collectorId === CONTROLLER_WRITER) return CONTROLLER_EVENTS.has(event);
	if (CONTROLLER_ONLY_EVENTS.has(event)) return false;
	return !SDK_ONLY_EVENTS.has(event) || collectorId === SDK_WRITER;
}

function rowFor(
	schema: CollectorTableSchema,
	event: ReportedEvent,
	resource: Record<string, unknown>,
	tenantId: string,
	collectorId: string,
	retention: DataRetentionSettings,
	credentials?: CredentialContext,
	hintKey = ""
): Record<string, string | number> {
	// The machine describes itself once per request; a record's own attributes
	// win where both carry a key.
	// SHIELD: data retention applies to the merged attributes, so a value
	// reported on the resource is treated like one on the record.
	const attrs = retainEventAttrs(
		event.name,
		{
			...resource,
			...(event.attrs && typeof event.attrs === "object"
				? (event.attrs as Record<string, unknown>)
				: {}),
		},
		retention,
		credentials
	);
	// SHIELD: a key list keeps hashed prints only. An older collector's hint
	// and last four are hashed under the tenant's key here, never stored.
	if (attrs[KEY_FINGERPRINTS_ATTR] !== undefined) {
		attrs[KEY_FINGERPRINTS_ATTR] = normaliseKeyPrints(attrs[KEY_FINGERPRINTS_ATTR], hintKey);
	}
	const recordTime = asTime(event.time ?? new Date().toISOString());

	const row: Record<string, string | number> = {};
	for (const column of schema.columns) {
		// SHIELD: a stamped column is the platform's to write (below), never the client's.
		if (column.kind === "stamped") continue;
		row[column.name] = valueFor(column, attrs, recordTime);
	}
	for (const column of REPORTED_COLUMNS) {
		row[column.name] = valueFor(column, attrs, recordTime);
	}

	// SHIELD: security per app — only the platform's own writers (the SDK
	// guard report route and the guard check API) name an app; an enrolled
	// machine cannot attribute its records to one. A name that could not be a
	// service name is dropped.
	if (Object.prototype.hasOwnProperty.call(row, APP_COLUMN)) {
		row[APP_COLUMN] = APP_WRITERS.has(collectorId) ? appNameOf(row[APP_COLUMN]) : "";
	}

	// Last, and from the request's identity rather than its body, so a payload
	// that names a tenant or another collector cannot overwrite these.
	row[TENANT_COLUMN] = tenantId;
	row.collector_id = collectorId;
	return row;
}

/** A ClickHouse DateTime `days` after a stored DateTime64 literal (UTC). */
function plusDays(time: unknown, days: number): string {
	const ms = Date.parse(`${String(time).replace(" ", "T")}Z`);
	const base = Number.isFinite(ms) ? ms : Date.now();
	return new Date(base + days * 86_400_000).toISOString().slice(0, 19).replace("T", " ");
}

/**
 * SHIELD: runtime protection retention — when a RASP row (and its snippet)
 * expires, from the tenant's periods; the tables' TTLs act on these columns.
 */
export function stampRaspExpiry(table: string, row: Record<string, string | number>, days: RaspRetentionDays): void {
	if (table === COLLECTOR_TABLES.raspEvents) {
		row.expires_at = plusDays(row.occurred_at, days.events);
		row.snippet_expires_at = plusDays(row.occurred_at, days.snippets);
	} else if (table === COLLECTOR_TABLES.raspComponents) {
		row.expires_at = plusDays(row.seen_at, days.components);
	} else if (table === COLLECTOR_TABLES.raspVulnerabilities) {
		// SHIELD: passive IAST — vulnerability reports keep the events' period.
		row.expires_at = plusDays(row.occurred_at, days.events);
	}
}

/** Whether a record carries a key list from a collector that predates hashing. */
function hasLegacyKeyHints(event: ReportedEvent, resource: Record<string, unknown>): boolean {
	const attrs = event?.attrs && typeof event.attrs === "object" ? (event.attrs as Record<string, unknown>) : {};
	const raw = attrs[KEY_FINGERPRINTS_ATTR] ?? resource[KEY_FINGERPRINTS_ATTR];
	return typeof raw === "string" && /"(hint|last4)"\s*:/.test(raw);
}

/** The tenant's guard fingerprint key, or "" (old hints are then dropped, not kept). */
async function legacyHintKey(tenantId: string): Promise<string> {
	try {
		const { getGuardFingerprintKey } = await import("@/lib/platform/collector/policy");
		return await getGuardFingerprintKey(tenantId);
	} catch {
		return "";
	}
}

/**
 * Writes reported records to the tenant's ClickHouse.
 *
 * Inserts are asynchronous so that many machines reporting at once become few
 * large writes rather than many small ones, but the write is still waited on:
 * a collector clears its local state once this has been accepted, so accepting
 * before the rows are durable would lose them.
 */
export async function ingestCollectorEvents({
	events,
	resource = {},
	tenantId,
	collectorId,
}: {
	events: ReportedEvent[];
	/** What the machine says about itself: host name, user, OS, version. */
	resource?: Record<string, unknown>;
	tenantId: string;
	collectorId: string;
}): Promise<IngestOutcome> {
	if (!isValidTenantId(tenantId)) {
		throw new Error("Refusing to ingest collector records without a tenant.");
	}

	const grouped = new Map<CollectorTableSchema, Record<string, string | number>[]>();
	let unknown = 0;
	// SHIELD: never throws; the strictest setting applies when it cannot be read.
	const { settings: retention, credentials, recordProvenance: organisationRecords } = await contentPolicyFor(tenantId);
	// SHIELD: the tenant's key, only when a record carries old-style key hints
	// that must be hashed before they are written.
	const hintKey = events.some((e) => hasLegacyKeyHints(e, resource)) ? await legacyHintKey(tenantId) : "";
	const proxyRecords: ProvenanceRecord[] = [];
	// SHIELD: runtime protection retention — the tenant's periods, read only when RASP rows arrive.
	const raspDays = events.some((e) => SDK_ONLY_EVENTS.has(asString(e?.name))) ? withPlanRetention(await raspRetentionFor(tenantId), await protectionRetentionDays(tenantId)) : null;
	// SHIELD: activity provenance — assembled only when recording is on for the
	// deployment and the tenant's organisation (ProvenanceSetting).
	const recordProvenance = hasProvenanceSink() && organisationRecords === true;

	for (const event of events) {
		const schema = SCHEMA_BY_EVENT.get(asString(event?.name));
		if (!schema || !writerMayReport(collectorId, schema.event)) {
			unknown += 1;
			continue;
		}
		const rows = grouped.get(schema) || [];
		const row = rowFor(schema, event, resource, tenantId, collectorId, retention, credentials, hintKey);
		if (raspDays) stampRaspExpiry(schema.table, row, raspDays);
		rows.push(row);
		grouped.set(schema, rows);
		// SHIELD: activity provenance — an AI request through the proxy.
		if (recordProvenance && schema.table === COLLECTOR_TABLES.guardEvents && row.source === "proxy") {
			const attrs = { ...resource, ...(event.attrs && typeof event.attrs === "object" ? (event.attrs as Record<string, unknown>) : {}) };
			const record = recordFromProxyDecision(tenantId, attrs, String(row.occurred_at || ""), collectorId);
			if (record) proxyRecords.push(record);
		}
	}

	const byTable: Record<string, number> = {};
	let accepted = 0;

	for (const [schema, values] of Array.from(grouped.entries())) {
		const { err } = await connectorDataCollector(
			{
				table: schema.table,
				values,
				format: "JSONEachRow",
				clickhouse_settings: {
					async_insert: 1,
					wait_for_async_insert: 1,
				},
			},
			"insert",
			tenantId
		);
		if (err) {
			throw new Error(typeof err === "string" ? err : `Insert into ${schema.table} failed`);
		}
		byTable[schema.table] = values.length;
		accepted += values.length;
		if (schema.table === COLLECTOR_TABLES.guardEvents) {
			// Sensitive data a guard let through raises guard.sensitive_data. Loaded
			// only when there are guard rows; it never throws.
			const { notifyGuardDecisions } = await import("@/lib/security/guard/alerts");
			await notifyGuardDecisions(tenantId, values);
			// SHIELD: requests outside the approved model list raise models.unapproved_use.
			const { notifyUnapprovedModels } = await import("@/lib/security/guard/model-alerts");
			await notifyUnapprovedModels(tenantId, values);
		}
		if (schema.table === COLLECTOR_TABLES.raspEvents) {
			// SHIELD: runtime protection — attacks an app's RASP saw raise rasp.attack. Never throws.
			const { notifyRaspEvents } = await import("@/lib/security/rasp/alerts");
			await notifyRaspEvents(tenantId, values);
		}
		// SHIELD: AI app security — what an app's checks found raises grouped alerts; never throws.
		if (schema.table === COLLECTOR_TABLES.aiSecurityEvents) {
			const { notifyAiSecurityEvents } = await import("@/lib/platform/ai-security/events");
			await notifyAiSecurityEvents(tenantId, values);
		}
	}

	// SHIELD: activity provenance — after the evidence itself is written; queued, never awaited.
	await deliverProvenance(tenantId, proxyRecords);
	return { accepted, unknown, byTable };
}

/** Columns the platform writes itself, for tests and documentation. */
export const STAMPED_COLUMNS = IDENTITY_COLUMNS.map((column) => column.name);
