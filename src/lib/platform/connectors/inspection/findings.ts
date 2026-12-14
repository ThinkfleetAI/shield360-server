import { connectorDataCollector } from "@/lib/platform/common";
import { errorMessage, isMissingTable } from "@/lib/platform/clickhouse/errors";
import { TENANT_COLUMN, tenantPredicate } from "@/lib/platform/collector/tenant";
import { CREDENTIAL_ENTITIES, DEFAULT_SEVERITY, isCredentialEntity, type InspectionFinding } from "./types";
import { appNameOf, isValidAppName } from "@/lib/security/app-identity";

/** The entity kinds a finding can have, so a filter can be checked against them. */
const KNOWN_ENTITIES = new Set(Object.keys(DEFAULT_SEVERITY));

// Where findings live.
//
// The table holds what was found and where, and a hash of the value — never
// the value. That is not a limitation to work around later: a findings table
// carrying the card numbers it found would be a more convenient copy of the
// data than the place it was found in.
//
// Tenant-scoped like every other collector table, with the tenant leading the
// sort key so one customer's findings are a prefix scan.

export const INSPECTION_FINDINGS_TABLE = "shield360_inspection_findings";

const CREDENTIAL_SQL = CREDENTIAL_ENTITIES.map((entity) => `'${entity}'`).join(", ");

export const INSPECTION_FINDINGS_DDL = `
	CREATE TABLE IF NOT EXISTS ${INSPECTION_FINDINGS_TABLE} (
		${TENANT_COLUMN} LowCardinality(String),
		scan_id String,
		connector_type LowCardinality(String),
		subject_id String,
		source LowCardinality(String),
		field LowCardinality(String),
		entity LowCardinality(String),
		severity LowCardinality(String),
		confidence Float32,
		start UInt32,
		length UInt32,
		match_hash String,
		excerpt String,
		rule_id LowCardinality(String),
		user_name String,
		host_name LowCardinality(String),
		service_name LowCardinality(String) DEFAULT '',
		found_at DateTime64(3),
		ingested_at DateTime DEFAULT now()
	) ENGINE = ReplacingMergeTree(ingested_at)
	PARTITION BY toYYYYMM(found_at)
	ORDER BY (${TENANT_COLUMN}, entity, subject_id, match_hash, start)
	TTL toDateTime(found_at) + INTERVAL 365 DAY DELETE`;

export type StoredFinding = InspectionFinding & {
	scanId: string;
	connectorType: string;
	userName?: string;
	hostName?: string;
	/** SHIELD: security per app — the app (service.name) whose span the text came from. */
	serviceName?: string;
	foundAt: Date;
};

/** Creates the findings table if this deployment has never inspected before. */
export async function ensureFindingsTable(tenantId: string): Promise<void> {
	const { err } = await connectorDataCollector(
		{ query: INSPECTION_FINDINGS_DDL },
		"exec",
		tenantId
	);
	if (err) {
		throw new Error(typeof err === "string" ? err : "Could not create the findings table.");
	}
}

function chTime(date: Date): string {
	return date.toISOString().slice(0, 23).replace("T", " ");
}

export async function writeFindings(
	tenantId: string,
	findings: StoredFinding[]
): Promise<number> {
	if (!findings.length) return 0;
	const values = findings.map((finding) => ({
		[TENANT_COLUMN]: tenantId,
		scan_id: finding.scanId,
		connector_type: finding.connectorType,
		subject_id: finding.subjectId,
		source: finding.source,
		field: finding.field,
		entity: finding.entity,
		severity: finding.severity,
		confidence: finding.confidence,
		start: finding.start,
		length: finding.length,
		match_hash: finding.matchHash,
		// SHIELD: credential findings — whatever an adapter returned, a credential keeps no character of its value.
		excerpt: isCredentialEntity(finding.entity) ? `[${finding.entity}]` : finding.excerpt || "",
		rule_id: finding.ruleId,
		user_name: finding.userName || "",
		host_name: finding.hostName || "",
		service_name: appNameOf(finding.serviceName),
		found_at: chTime(finding.foundAt),
	}));

	const { err } = await connectorDataCollector(
		{
			table: INSPECTION_FINDINGS_TABLE,
			values,
			format: "JSONEachRow",
			clickhouse_settings: { async_insert: 1, wait_for_async_insert: 1 },
		},
		"insert",
		tenantId
	);
	if (err) {
		throw new Error(typeof err === "string" ? err : "Could not write findings.");
	}
	return values.length;
}

/** The identity of one finding row: the table's sort key without the tenant and entity. */
export const findingKey = (f: { subjectId: string; field: string; start: number; matchHash: string }) => `${f.subjectId}|${f.field}|${f.start}|${f.matchHash}`;

const SUBJECT_SHAPE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * SHIELD: scan feedback — which of these texts' findings the table already
 * holds, so a scan can say how many of its findings are new. Read before the
 * scan writes; one query over the texts the scan inspected.
 */
export async function existingFindingKeys(tenantId: string, subjectIds: string[]): Promise<Set<string>> {
	const ids = Array.from(new Set(subjectIds.filter((id) => SUBJECT_SHAPE.test(id))));
	if (!ids.length) return new Set();
	const { data, err } = await connectorDataCollector(
		{
			query: `
			SELECT DISTINCT subject_id, field, start, match_hash
			FROM ${INSPECTION_FINDINGS_TABLE}
			WHERE ${tenantPredicate(tenantId)} AND subject_id IN {ids:Array(String)}`,
			query_params: { ids },
		},
		"query",
		tenantId
	);
	if (err) {
		if (isMissingTable(err)) return new Set();
		throw new Error(errorMessage(err) || "Could not read findings.");
	}
	return new Set(
		((data || []) as Record<string, unknown>[]).map((row) =>
			findingKey({ subjectId: String(row.subject_id ?? ""), field: String(row.field ?? ""), start: Number(row.start) || 0, matchHash: String(row.match_hash ?? "") })
		)
	);
}

const scrubbedTenants = new Set<string>();

/**
 * SHIELD: credential findings — rows written before credential excerpts kept
 * no characters held a value's first and last two. Rewritten to the kind
 * alone, once per process and tenant, and only when such a row exists.
 */
export async function scrubCredentialExcerpts(tenantId: string): Promise<number> {
	if (scrubbedTenants.has(tenantId)) return 0;
	const where = `${tenantPredicate(tenantId)} AND entity IN (${CREDENTIAL_SQL}) AND excerpt != concat('[', entity, ']')`;
	const { data, err } = await connectorDataCollector(
		{ query: `SELECT count() AS rows FROM ${INSPECTION_FINDINGS_TABLE} WHERE ${where}` },
		"query",
		tenantId
	);
	if (err) {
		if (isMissingTable(err)) scrubbedTenants.add(tenantId);
		return 0;
	}
	const rows = Number(((data || []) as Record<string, unknown>[])[0]?.rows) || 0;
	if (rows > 0) {
		const { err: alterErr } = await connectorDataCollector(
			{ query: `ALTER TABLE ${INSPECTION_FINDINGS_TABLE} UPDATE excerpt = concat('[', entity, ']') WHERE ${where}` },
			"exec",
			tenantId
		);
		if (alterErr) return 0;
	}
	scrubbedTenants.add(tenantId);
	return rows;
}

/** For tests. */
export function resetCredentialExcerptScrub() {
	scrubbedTenants.clear();
}

export type FindingSummaryRow = {
	entity: string;
	severity: string;
	findings: number;
	subjects: number;
	distinct_values: number;
	people: number;
};

/** What was found, grouped by kind — the shape a reviewer starts from. */
export async function summariseFindings(
	tenantId: string,
	scanId?: string,
	/** SHIELD: security per app — only findings from this app's spans. */
	app?: string
): Promise<FindingSummaryRow[]> {
	const byApp = app && isValidAppName(app) ? app : "";
	const scoped =
		(scanId ? ` AND scan_id = '${scanId.replace(/[^A-Za-z0-9_-]/g, "")}'` : "") +
		(byApp ? " AND service_name = {app:String}" : "");
	const { data, err } = await connectorDataCollector(
		{
			query: `
			SELECT
				entity,
				any(severity) AS severity,
				count() AS findings,
				uniqExact(subject_id) AS subjects,
				uniqExact(match_hash) AS distinct_values,
				uniqExactIf(user_name, user_name != '') AS people
			FROM ${INSPECTION_FINDINGS_TABLE} FINAL
			WHERE ${tenantPredicate(tenantId)}${scoped}
			GROUP BY entity
			ORDER BY findings DESC`,
			...(byApp ? { query_params: { app: byApp } } : {}),
		},
		"query",
		tenantId
	);
	if (err) {
		const message = errorMessage(err);
		// Nothing inspected yet reads as no findings, not as a failure.
		if (isMissingTable(err)) return [];
		throw new Error(message || "Could not read findings.");
	}
	return (data || []) as FindingSummaryRow[];
}

export type FindingRow = {
	scan_id: string;
	connector_type: string;
	subject_id: string;
	source: string;
	field: string;
	entity: string;
	severity: string;
	confidence: number;
	excerpt: string;
	match_hash: string;
	rule_id: string;
	user_name: string;
	host_name: string;
	/** SHIELD: security per app — the app the text came from, or "". */
	service_name: string;
	found_at: string;
	/** SHIELD: sensitive-value reveal — where in the field the value starts, to name the finding. */
	start: number;
};

const SEVERITY_ORDER = ["critical", "high", "medium", "low"] as const;
export type SeverityFilter = (typeof SEVERITY_ORDER)[number] | "all";

export function parseSeverityFilter(value: unknown): SeverityFilter {
	const wanted = String(value || "all").toLowerCase();
	return (SEVERITY_ORDER as readonly string[]).includes(wanted)
		? (wanted as SeverityFilter)
		: "all";
}

// Filters arrive from a request, so each is checked against the shape that
// value actually has and dropped when it does not fit. Validating rather than
// escaping means no caller-controlled text reaches the query at all — a
// malformed filter matches nothing, which is the honest response to a filter
// that cannot refer to a real row.

const ID_SHAPE = /^[A-Za-z0-9_-]{1,64}$/;
const USER_SHAPE = /^[A-Za-z0-9._@-]{1,120}$/;

function equals(column: string, value: string, shape: RegExp): string | null {
	return shape.test(value) ? `${column} = '${value}'` : null;
}

/**
 * Individual findings, newest first.
 *
 * Returns the redacted excerpt the detector chose to keep, never a matched
 * value, because that is all the table holds.
 */
export async function listFindings(
	tenantId: string,
	options: {
		scanId?: string;
		severity?: SeverityFilter;
		entity?: string;
		userName?: string;
		/** SHIELD: security per app — only findings from this app's spans. */
		app?: string;
		limit?: number;
	} = {}
): Promise<FindingRow[]> {
	const filters = [tenantPredicate(tenantId)];
	const optional = [
		options.scanId ? equals("scan_id", options.scanId, ID_SHAPE) : null,
		options.severity && options.severity !== "all"
			? equals("severity", options.severity, ID_SHAPE)
			: null,
		// An entity is one of a known set, so anything else is not a narrower
		// question — it is not a question this table can answer.
		options.entity && KNOWN_ENTITIES.has(options.entity)
			? equals("entity", options.entity, ID_SHAPE)
			: null,
		options.userName ? equals("user_name", options.userName, USER_SHAPE) : null,
		// SHIELD: security per app — bound as a parameter, never written into the query.
		options.app && isValidAppName(options.app) ? "service_name = {app:String}" : null,
	];
	for (const filter of optional) {
		if (filter) filters.push(filter);
	}

	const limit = Math.min(Math.max(Number(options.limit) || 200, 1), 1000);

	const { data, err } = await connectorDataCollector(
		{
			query: `
			SELECT
				scan_id, connector_type, subject_id, source, field, entity, severity,
				confidence,
				-- SHIELD: credential findings — rows written before credentials kept no characters show the kind alone.
				if(entity IN (${CREDENTIAL_SQL}), concat('[', entity, ']'), excerpt) AS excerpt,
				match_hash, rule_id, user_name, host_name, service_name, start,
				-- ClickHouse reads %M as the month name; minutes are %i.
				formatDateTime(found_at, '%Y-%m-%d %H:%i:%S') AS found_at
			FROM ${INSPECTION_FINDINGS_TABLE} FINAL
			WHERE ${filters.join(" AND ")}
			ORDER BY
				multiIf(severity = 'critical', 0, severity = 'high', 1, severity = 'medium', 2, 3) ASC,
				found_at DESC
			LIMIT ${limit}`,
			...(options.app && isValidAppName(options.app) ? { query_params: { app: options.app } } : {}),
		},
		"query",
		tenantId
	);
	if (err) {
		const message = errorMessage(err);
		if (isMissingTable(err)) return [];
		throw new Error(message || "Could not read findings.");
	}
	return (data || []) as FindingRow[];
}

export type FindingContext = {
	/** How far the same value reached, identified by hash rather than value. */
	spread: {
		occurrences: number;
		texts: number;
		people: string[];
		machines: string[];
		fields: string[];
		firstSeen: string | null;
		lastSeen: string | null;
	};
	/** The span the text came from, when it can still be found. */
	origin: {
		traceId: string;
		spanId: string;
		service: string;
		spanName: string;
		session: string;
		model: string;
		repository: string;
		timestamp: string;
	} | null;
};

const HEX_SHAPE = /^[a-f0-9]{1,64}$/i;

/**
 * Everything worth knowing about one finding beyond the finding itself.
 *
 * Deliberately two questions rather than the content: how far this value
 * reached, and which span it came from. The content stays where it was
 * captured — a reviewer who needs to read it follows the trace link, so
 * looking at the text is a deliberate step through the screen that already
 * shows prompts, not a side effect of opening a compliance report.
 */
export async function getFindingContext(
	tenantId: string,
	{ matchHash, subjectId }: { matchHash: string; subjectId: string }
): Promise<FindingContext> {
	const empty: FindingContext["spread"] = {
		occurrences: 0,
		texts: 0,
		people: [],
		machines: [],
		fields: [],
		firstSeen: null,
		lastSeen: null,
	};

	if (!HEX_SHAPE.test(matchHash)) {
		return { spread: empty, origin: null };
	}

	const { data, err } = await connectorDataCollector(
		{
			query: `
			SELECT
				count() AS occurrences,
				uniqExact(subject_id) AS texts,
				arraySort(groupUniqArrayIf(user_name, user_name != '')) AS people,
				arraySort(groupUniqArrayIf(host_name, host_name != '')) AS machines,
				arraySort(groupUniqArray(field)) AS fields,
				formatDateTime(min(found_at), '%Y-%m-%d %H:%i:%S') AS first_seen,
				formatDateTime(max(found_at), '%Y-%m-%d %H:%i:%S') AS last_seen
			FROM ${INSPECTION_FINDINGS_TABLE} FINAL
			WHERE ${tenantPredicate(tenantId)} AND match_hash = '${matchHash}'`,
		},
		"query",
		tenantId
	);

	const row = (!err && Array.isArray(data) ? data[0] : null) as
		| Record<string, unknown>
		| null;
	const spread: FindingContext["spread"] = row
		? {
				occurrences: Number(row.occurrences) || 0,
				texts: Number(row.texts) || 0,
				people: (row.people as string[]) || [],
				machines: (row.machines as string[]) || [],
				fields: (row.fields as string[]) || [],
				firstSeen: (row.first_seen as string) || null,
				lastSeen: (row.last_seen as string) || null,
			}
		: empty;

	return { spread, origin: await findOrigin(tenantId, subjectId) };
}

/** The span a finding came from, for context and a link into the trace. */
async function findOrigin(
	tenantId: string,
	subjectId: string
): Promise<FindingContext["origin"]> {
	if (!HEX_SHAPE.test(subjectId)) return null;
	const { data, err } = await connectorDataCollector(
		{
			query: `
			SELECT
				TraceId AS trace_id,
				SpanId AS span_id,
				ServiceName AS service,
				SpanName AS span_name,
				ResourceAttributes['coding_agent.session.id'] AS session,
				SpanAttributes['gen_ai.request.model'] AS model,
				ResourceAttributes['vcs.repository.url.full'] AS repository,
				formatDateTime(Timestamp, '%Y-%m-%d %H:%i:%S') AS timestamp
			FROM otel_traces
			WHERE SpanId = '${subjectId}'
			LIMIT 1`,
		},
		"query",
		tenantId
	);
	const row = (!err && Array.isArray(data) ? data[0] : null) as
		| Record<string, unknown>
		| null;
	if (!row) return null;
	return {
		traceId: String(row.trace_id ?? ""),
		spanId: String(row.span_id ?? ""),
		service: String(row.service ?? ""),
		spanName: String(row.span_name ?? ""),
		session: String(row.session ?? ""),
		model: String(row.model ?? ""),
		repository: String(row.repository ?? ""),
		timestamp: String(row.timestamp ?? ""),
	};
}
