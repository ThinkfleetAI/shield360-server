import { connectorDataCollector } from "@/lib/platform/common";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import {
	MalformedOtlpError,
	decodeOtlp,
	decompress,
	encodeOtlpResponse,
	type OtlpSignal,
} from "./decode";
import { rowsFor, type TableRows } from "./rows";
import { enrichTables } from "./enrich";
// SHIELD: data retention — content is taken out before rows are made.
import { applyContentPolicy } from "@/lib/platform/retention/apply";
// SHIELD: in-flight evaluation — registers the retention tap where ingest runs.
import "@/lib/platform/evaluation/in-flight/register";
// SHIELD: activity provenance — registers the record writer where ingest runs.
import "@/lib/platform/provenance/register";
import { contentPolicyFor } from "@/lib/platform/retention/store";
// SHIELD: log pipelines — the environment's own log processors, before retention.
import { applyLogPipeline } from "@/lib/platform/logs/pipeline/ingest";
// SHIELD: spam filters — the environment's rules drop noisy telemetry, before retention.
import { applySpamFilters } from "@/lib/platform/spam-filters/ingest";
// SHIELD: ingest caps — daily caps, sampling, label drops and the usage meter, after spam filters.
import { applyIngestControls } from "@/lib/ingest-controls/ingest";
import { retainRows } from "@/lib/platform/retention/content";
import { STRICTEST_DATA_RETENTION } from "@/lib/platform/retention/model";
import { createRedactor, redactMap } from "./enrich/redact";
import { OTEL_TABLES } from "./schema";

// Writing OTLP into a tenant's own database.
//
// The bundled collector serves one database. Everyone else's telemetry is
// written by the platform: the request is decoded here and inserted into the
// database named by the credential that authenticated it — an API key's, or an
// enrolled machine's. The database is the tenant boundary, so a span cannot
// land anywhere but the database the sender's credential belongs to, whatever
// the payload says about itself.
//
// Rows are shaped exactly as the collector's exporter shapes them (rows.ts)
// into tables created exactly as it creates them (schema.ts), so a tenant's
// database reads the same as the platform's.

export type IngestOutcome =
	| { ok: true; format: "json" | "protobuf"; accepted: number; rejected: number; byTable: Record<string, number> }
	| { ok: false; reason: "malformed"; message: string }
	| { ok: false; reason: "unavailable"; message: string };

/**
 * Decode one export request and write its rows into `databaseConfigId`'s
 * database. Never throws for a bad request: the outcome says what happened
 * so the entrance can answer in OTLP's terms.
 */
export async function ingestOtlp({
	signal,
	bytes,
	contentType,
	contentEncoding,
	databaseConfigId,
	narrow,
}: {
	signal: OtlpSignal;
	bytes: Uint8Array;
	contentType: string | null;
	contentEncoding?: string | null;
	databaseConfigId: string;
	/** SHIELD: changes the decoded request before rows are made from it (may be async). */
	narrow?: (request: Record<string, unknown>) => void | Promise<void>;
}): Promise<IngestOutcome> {
	if (!isValidTenantId(databaseConfigId)) {
		throw new Error("Refusing to ingest telemetry without a tenant.");
	}

	// SHIELD: data retention — what this tenant stores. Never throws; when it
	// cannot be read the strictest applies.
	const contentPolicy = await contentPolicyFor(databaseConfigId);

	let decoded;
	let rows;
	try {
		decoded = decodeOtlp(signal, decompress(bytes, contentEncoding ?? null), contentType);
		await narrow?.(decoded.request);
		if (signal === "logs") await applyLogPipeline(databaseConfigId, decoded.request);
		await applySpamFilters(databaseConfigId, signal, decoded.request); // SHIELD: spam filters
		await applyIngestControls(databaseConfigId, signal, decoded.request); // SHIELD: ingest caps
		applyContentPolicy(signal, decoded.request, contentPolicy);
		rows = rowsFor(signal, decoded.request, decoded.ids);
	} catch (err) {
		if (err instanceof MalformedOtlpError) {
			return { ok: false, reason: "malformed", message: err.message };
		}
		throw err;
	}

	// The same steps the collector's shield360enrich processor runs on the
	// bundled database's telemetry, so a tenant's rows read the same.
	// SHIELD: data retention — a fault here fails closed. Enrichment is where
	// secrets are scrubbed, so rows it could not finish are not written as
	// they came: every piece of content is taken out and the built-in secret
	// patterns are run over what is left, and the batch is written without
	// content. If even that fails, the batch is refused with a retryable error
	// and the exporter keeps it.
	try {
		await enrichTables(signal, rows.tables, databaseConfigId);
	} catch (err) {
		console.error(`[ingest:otlp] ${signal} enrichment failed, content dropped: ${err instanceof Error ? err.message : String(err)}`);
		try {
			failClosed(rows.tables);
		} catch (fallbackErr) {
			return {
				ok: false,
				reason: "unavailable",
				message: `Enrichment failed: ${fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr)}`,
			};
		}
	}

	const byTable: Record<string, number> = {};
	let accepted = 0;

	// SHIELD: durable ingest — each table's write gets INSERT_BUDGET_MS. What
	// ClickHouse has not taken by then (slow or failing) is kept in the spool
	// and the sender is answered at once; the drainer writes it later with
	// the same deduplication token. Only when it cannot be kept either is the
	// batch refused (503), so the exporter keeps it.
	const { INSERT_BUDGET_MS, dedupToken, spoolTables, withinBudget } = await import("./spool");
	const pending = rows.tables.filter(({ rows: values }) => values.length);
	for (let i = 0; i < pending.length; i++) {
		const { table, rows: values } = pending[i];
		const token = dedupToken(databaseConfigId, table, values);
		const outcome = await withinBudget(insertTelemetryRows(databaseConfigId, table, values, token), INSERT_BUDGET_MS);
		if (outcome === "timeout" || outcome.err) {
			const reason = outcome === "timeout" ? `ClickHouse took over ${INSERT_BUDGET_MS} ms` : typeof outcome.err === "string" ? outcome.err.slice(0, 200) : `insert into ${table} failed`;
			const rest = pending.slice(i).map((t) => ({ table: t.table, values: t.rows, token: t === pending[i] ? token : dedupToken(databaseConfigId, t.table, t.rows) }));
			if (!(await spoolTables(databaseConfigId, signal, rest, reason))) {
				return { ok: false, reason: "unavailable", message: `Insert into ${table} failed and the batch could not be kept: ${reason}` };
			}
			for (const t of rest) {
				byTable[t.table] = t.values.length;
				accepted += t.values.length;
			}
			break;
		}
		byTable[table] = values.length;
		accepted += values.length;
	}

	// SHIELD: span rules — the spans just written are checked against the
	// tenant's single-span alert rules, out of band: the sender's answer never
	// waits on it, and a failure there never fails the write.
	if (signal === "traces") {
		const traces = rows.tables.find((t) => t.table === OTEL_TABLES.traces);
		if (traces?.rows.length) {
			void import("@/lib/alerts/span-rules/evaluate")
				.then(({ evaluateSpanRulesForRows }) => evaluateSpanRulesForRows(databaseConfigId, traces.rows as Record<string, unknown>[]))
				.catch(() => undefined);
			// SHIELD: AI Defense — Edge request spans feed attack chains as they arrive (no read; coalesced).
			void import("@/lib/platform/rogue/trigger")
				.then(({ noteSpanRows }) => noteSpanRows(databaseConfigId, traces.rows as Record<string, unknown>[]))
				.catch(() => undefined);
		}
	}

	return { ok: true, format: decoded.format, accepted, rejected: rows.rejected, byTable };
}

/**
 * SHIELD: durable ingest — one table's rows into the tenant's ClickHouse, as
 * the exporter's write and the spool drainer's replay both make it. The token
 * deduplicates: the same rows written twice (a late original and its replay)
 * are stored once.
 */
export async function insertTelemetryRows(databaseConfigId: string, table: string, values: unknown[], token: string): Promise<{ err?: unknown }> {
	if (!isValidTenantId(databaseConfigId)) throw new Error("Refusing to write telemetry without a tenant.");
	// SHIELD: on a database the platform manages (a server it runs, of a known
	// version) a failing materialized view never costs the insert its rows.
	const { insertsIgnoreViewErrors } = await import("@/lib/platform/telemetry/trace-rollups/managed");
	const ignoreViewErrors = await insertsIgnoreViewErrors(databaseConfigId);
	const { err } = await connectorDataCollector(
		{
			table,
			values: values as Record<string, unknown>[],
			format: "JSONEachRow",
			clickhouse_settings: {
				// Many senders become few large writes, but the write is still
				// waited on: rows count as taken only once they are durable.
				async_insert: 1,
				wait_for_async_insert: 1,
				// A late original insert and its replay from the spool land once.
				insert_deduplicate: 1,
				async_insert_deduplicate: 1,
				insert_deduplication_token: token,
				// A column the exporter added after a table was created is
				// not a reason to refuse the whole batch.
				input_format_skip_unknown_fields: 1,
				...(ignoreViewErrors
					? {
							materialized_views_ignore_errors: 1,
							// SHIELD: on servers the platform runs, wait longer to
							// batch: fewer, larger parts, each running every view on
							// otel_traces once, so writes do not crowd out reads.
							async_insert_busy_timeout_min_ms: 500,
							async_insert_busy_timeout_max_ms: 2000,
						}
					: {}),
			},
		},
		"insert",
		databaseConfigId
	);
	return { err };
}

/**
 * SHIELD: data retention — rows enrichment could not finish: content out
 * (the strictest setting), secrets scrubbed with the built-in patterns.
 */
export function failClosed(tables: TableRows[]): void {
	const redact = createRedactor();
	for (const { table, rows } of tables) {
		if (table === OTEL_TABLES.traces) retainRows("traces", rows, STRICTEST_DATA_RETENTION);
		else if (table === OTEL_TABLES.logs) retainRows("logs", rows, STRICTEST_DATA_RETENTION);
		else continue;
		for (const row of rows) {
			for (const column of ["ResourceAttributes", "SpanAttributes", "LogAttributes"]) {
				const map = row[column];
				if (map && typeof map === "object" && !Array.isArray(map)) redactMap(map as Record<string, string>, redact);
			}
			for (const event of Array.isArray(row["Events.Attributes"]) ? (row["Events.Attributes"] as unknown[]) : []) {
				if (event && typeof event === "object") redactMap(event as Record<string, string>, redact);
			}
			if (typeof row.Body === "string") row.Body = redact(row.Body);
			if (typeof row.StatusMessage === "string") row.StatusMessage = redact(row.StatusMessage);
		}
	}
}

/**
 * The HTTP answer to an ingest outcome, in OTLP/HTTP's terms: 200 with a
 * (possibly partial-success) body the exporter can read, 400 for a payload
 * that is not OTLP, and 503 with Retry-After when the write could not be
 * made, so the exporter keeps its batch and tries again.
 */
export function otlpResponse(
	signal: OtlpSignal,
	outcome: IngestOutcome,
	messages: { malformed: string; unavailable: string },
	/** SHIELD: app limits (SaaS) — records the platform refused, added to the partial success. */
	refused?: { rejected: number; errorMessage: string } | null
): Response {
	if (!outcome.ok) {
		if (outcome.reason === "malformed") {
			return Response.json({ err: messages.malformed }, { status: 400 });
		}
		console.error(`[ingest:otlp] ${signal} write failed: ${outcome.message}`);
		return Response.json(
			{ err: messages.unavailable },
			{ status: 503, headers: { "Retry-After": "5" } }
		);
	}

	const malformed = outcome.rejected ? `${outcome.rejected} record(s) were not well-formed.` : "";
	const refusedCount = refused?.rejected ?? 0;
	const partial =
		outcome.rejected || refusedCount
			? {
					rejected: outcome.rejected + refusedCount,
					errorMessage: [refusedCount ? refused?.errorMessage : "", malformed].filter(Boolean).join(" "),
				}
			: null;
	const { body, contentType } = encodeOtlpResponse(signal, outcome.format, partial);
	// SHIELD: TypeScript 5.9's BodyInit takes a Uint8Array over an ArrayBuffer only; copy a protobuf body into one.
	return new Response(typeof body === "string" ? body : new Uint8Array(body), { status: 200, headers: { "Content-Type": contentType } });
}
