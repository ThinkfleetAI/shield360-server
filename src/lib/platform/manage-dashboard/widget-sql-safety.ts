// SHIELD: what makes dashboard SQL safe to run on a shared ClickHouse.
//
// Widget SQL is caller-influenced twice over: a person with dashboard read
// access can send their own SQL to /api/manage-dashboard/query/run, and saved
// SQL carries `{{filter.*}}` placeholders filled from the request. Three
// things keep that from reaching other tenants or the caller's own data:
//
// 1. Filter values are bound as ClickHouse query parameters, never pasted
//    into the statement (`bindFilterPlaceholders`).
// 2. The statement is checked on its executable text only — literals,
//    quoted identifiers and comments removed — against an allowlist of
//    statement shapes, with table functions refused (`validateWidgetSql`).
// 3. Every path runs it read-only with time, row and memory limits that the
//    query cannot override (`widgetQuerySettings`; readonly=1 also refuses a
//    SETTINGS clause). OpenPlait applies the same limits on its path.

import type { ClickHouseSettings } from "@clickhouse/client";
import getMessage from "@/constants/messages";
import { lexClickHouseSql, quotedContent, scannableSql } from "./sql-lexer";

export type WidgetQueryParams = Record<string, string | number | boolean | Array<string | number>>;

export type BoundWidgetSql =
	| { query: string; params: WidgetQueryParams; err?: undefined }
	| { err: string; query?: undefined; params?: undefined };

/** Longest SQL accepted from a caller; saved widgets are far below this. */
export const MAX_WIDGET_SQL_LENGTH = 100_000;

const PARAM_PREFIX = "shield360_f";
const PLACEHOLDER = /\{\{\{\s*filter\.([a-zA-Z0-9_.]+)\s*\}\}\}|\{\{\s*filter\.([a-zA-Z0-9_.]+)\s*\}\}/g;
const WHOLE_LITERAL_PLACEHOLDER = /^(?:\{\{\{\s*filter\.([a-zA-Z0-9_.]+)\s*\}\}\}|\{\{\s*filter\.([a-zA-Z0-9_.]+)\s*\}\})$/;

/** Resolve a dotted path under the filter object (e.g. `timeLimit.start`). */
export function getFilterPathValue(filter: unknown, path: string): unknown {
	let current: unknown = filter;
	for (const part of path.split(".")) {
		if (current == null || typeof current !== "object") return undefined;
		current = (current as Record<string, unknown>)[part];
	}
	return current;
}

function asText(value: unknown): string {
	if (value == null) return "";
	if (typeof value === "object") return JSON.stringify(value);
	return String(value);
}

/** Escape text for the inside of a ClickHouse single-quoted literal. */
export function escapeClickHouseStringContent(value: string): string {
	return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

/** A typed parameter for a value used where SQL code goes. */
function typedParam(value: unknown): { type: string; value: WidgetQueryParams[string] } {
	if (typeof value === "boolean") return { type: "Bool", value };
	if (typeof value === "number" && Number.isFinite(value)) {
		return { type: Number.isInteger(value) ? "Int64" : "Float64", value };
	}
	if (Array.isArray(value)) {
		if (value.length && value.every((v) => typeof v === "number" && Number.isFinite(v))) {
			const ints = value.every((v) => Number.isInteger(v));
			return { type: ints ? "Array(Int64)" : "Array(Float64)", value: value as number[] };
		}
		return { type: "Array(String)", value: value.map(asText) };
	}
	return { type: "String", value: asText(value) };
}

/**
 * Replace `{{filter.*}}` placeholders (after section expansion) with
 * ClickHouse query parameters.
 *
 * - `'{{filter.x}}'` — a literal that is only the placeholder, the shape
 *   every seeded widget uses — becomes `{shield360_fN:String}`: the same
 *   string value, bound rather than pasted.
 * - A placeholder elsewhere in code becomes a parameter typed from the value
 *   (String, Int64, Float64, Bool or an Array of those). A missing value
 *   there is dropped, as before.
 * - A placeholder inside a longer literal (`'%{{filter.q}}%'`) is filled
 *   with the value escaped for that literal, so it cannot close it.
 * - A placeholder inside a quoted identifier is refused; in a comment it is
 *   left alone.
 */
export function bindFilterPlaceholders(template: string, filter: unknown): BoundWidgetSql {
	const messages = getMessage();
	const { segments, error } = lexClickHouseSql(template);
	if (error === "unterminated") return { err: messages.WIDGET_QUERY_UNTERMINATED };

	const params: WidgetQueryParams = {};
	let count = 0;
	const bind = (type: string, value: WidgetQueryParams[string]) => {
		const name = `${PARAM_PREFIX}${count++}`;
		params[name] = value;
		return `{${name}:${type}}`;
	};

	let query = "";
	for (const segment of segments) {
		if (segment.kind === "comment") {
			query += segment.text;
			continue;
		}
		if (segment.kind === "double" || segment.kind === "backtick") {
			PLACEHOLDER.lastIndex = 0;
			if (PLACEHOLDER.test(segment.text)) return { err: messages.WIDGET_FILTER_IN_IDENTIFIER };
			query += segment.text;
			continue;
		}
		if (segment.kind === "single") {
			const whole = WHOLE_LITERAL_PLACEHOLDER.exec(quotedContent(segment));
			if (whole) {
				query += bind("String", asText(getFilterPathValue(filter, whole[1] || whole[2])));
				continue;
			}
			query += segment.text.replace(PLACEHOLDER, (_m, a?: string, b?: string) =>
				escapeClickHouseStringContent(asText(getFilterPathValue(filter, (a || b) as string)))
			);
			continue;
		}
		query += segment.text.replace(PLACEHOLDER, (_m, a?: string, b?: string) => {
			const value = getFilterPathValue(filter, (a || b) as string);
			if (value == null) return "";
			const { type, value: bound } = typedParam(value);
			return bind(type, bound);
		});
	}
	return { query, params };
}

/** Strip one optional trailing statement terminator. */
export function normalizeWidgetSql(sql: string): string {
	return sql.trim().replace(/;\s*$/, "").trim();
}

// Table functions read outside the tenant's tables (url, s3, remote, file,
// executable, ...) or generate unbounded rows (numbers, zeros, ...). None is
// needed by a dashboard, so in a table position none is accepted; this list
// is the second line, catching the known ones wherever they appear.
const TABLE_FUNCTION_ALLOWLIST = new Set<string>();
const KNOWN_TABLE_FUNCTIONS = new Set(
	[
		"azureBlobStorage", "azureBlobStorageCluster", "cluster", "clusterAllReplicas",
		"deltaLake", "deltaLakeCluster", "dictionary", "executable", "file", "fileCluster",
		"fuzzJSON", "fuzzQuery", "gcs", "generateRandom", "generateSeries", "generate_series",
		"hdfs", "hdfsCluster", "hudi", "hudiCluster", "iceberg", "icebergAzure", "icebergCluster",
		"icebergHDFS", "icebergLocal", "icebergS3", "input", "jdbc", "loop", "merge",
		"mergeTreeIndex", "mergeTreeParts", "mongodb", "mysql", "null", "numbers", "numbers_mt",
		"odbc", "postgresql", "primes", "redis", "remote", "remoteSecure", "s3", "s3Cluster",
		"s3Queue", "sqlite", "timeSeriesData", "timeSeriesMetrics", "timeSeriesTags", "url",
		"urlCluster", "values", "view", "viewExplain", "viewIfPermitted", "ytsaurus", "zeros",
		"zeros_mt", "arrowFlight", "arrowflight", "paimon", "paimonS3",
	].map((name) => name.toLowerCase())
);
// Functions whose own syntax uses FROM inside their parentheses.
const FROM_SYNTAX_FUNCTIONS = new Set(["extract", "trim", "substring", "substr", "overlay", "position"]);

// Statement keywords that have no place in a read. `SYSTEM` is not listed:
// seeded widgets alias a column `AS system`, and a SYSTEM command could only
// be a statement of its own, which the single-SELECT rule already refuses.
const FORBIDDEN_KEYWORDS =
	/\b(ALTER|ATTACH|BACKUP|CREATE|DELETE|DETACH|DROP|EXCHANGE|GRANT|INSERT|INTO|KILL|OPTIMIZE|OUTFILE|RENAME|RESTORE|REVOKE|TRUNCATE|UNDROP|UPDATE)\b/i;

/** The function whose parentheses enclose `index`, if any. */
function enclosingCallName(code: string, index: number): string | undefined {
	let depth = 0;
	for (let i = index - 1; i >= 0; i -= 1) {
		const ch = code[i];
		if (ch === ")") depth += 1;
		else if (ch === "(") {
			if (depth === 0) {
				const before = code.slice(0, i).match(/([A-Za-z_][A-Za-z0-9_]*)\s*$/);
				return before?.[1]?.toLowerCase();
			}
			depth -= 1;
		}
	}
	return undefined;
}

function tableFunctionInTablePosition(code: string): boolean {
	const pattern = /\b(FROM|JOIN)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/gi;
	let match: RegExpExecArray | null;
	while ((match = pattern.exec(code))) {
		const name = match[2].toLowerCase();
		if (TABLE_FUNCTION_ALLOWLIST.has(name)) continue;
		if (match[1].toUpperCase() === "JOIN" && /\bARRAY\s+$/i.test(code.slice(0, match.index))) continue;
		if (match[1].toUpperCase() === "FROM" && FROM_SYNTAX_FUNCTIONS.has(enclosingCallName(code, match.index) || "")) {
			continue;
		}
		return true;
	}
	return false;
}

function knownTableFunctionCalled(code: string): boolean {
	const pattern = /\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
	let match: RegExpExecArray | null;
	while ((match = pattern.exec(code))) {
		if (KNOWN_TABLE_FUNCTIONS.has(match[1].toLowerCase())) return true;
	}
	return false;
}

/**
 * Accept one read-only SELECT/WITH statement and nothing else. Checked on the
 * executable text only, so a keyword in a literal is fine and a keyword
 * hidden behind a comment or quotes is still seen.
 */
export function validateWidgetSql(sql: string): { valid: boolean; error?: string } {
	const messages = getMessage();
	if (sql.length > MAX_WIDGET_SQL_LENGTH) return { valid: false, error: messages.WIDGET_QUERY_TOO_LONG };

	const { code: raw, error } = scannableSql(normalizeWidgetSql(sql));
	if (error === "unterminated") return { valid: false, error: messages.WIDGET_QUERY_UNTERMINATED };
	if (error === "unsupported") return { valid: false, error: messages.WIDGET_QUERY_UNSUPPORTED_SYNTAX };
	const code = raw.trim();

	if (!/^(SELECT|WITH)\b/i.test(code)) return { valid: false, error: messages.WIDGET_QUERY_ONLY_SELECT };
	if (code.includes(";")) return { valid: false, error: messages.WIDGET_QUERY_MULTIPLE_STATEMENTS };
	if (/\bsystem\s*\./i.test(code)) return { valid: false, error: messages.WIDGET_QUERY_SYSTEM_TABLES };
	if (/\binformation_schema\s*\./i.test(code)) {
		return { valid: false, error: messages.WIDGET_QUERY_INFORMATION_SCHEMA };
	}
	if (/\bSETTINGS\b/i.test(code)) return { valid: false, error: messages.WIDGET_QUERY_SETTINGS_NOT_ALLOWED };
	if (/\bFORMAT\b(?!\s*\()/i.test(code)) return { valid: false, error: messages.WIDGET_QUERY_FORMAT_NOT_ALLOWED };
	if (FORBIDDEN_KEYWORDS.test(code)) return { valid: false, error: messages.WIDGET_QUERY_DISALLOWED_OPERATIONS };
	if (tableFunctionInTablePosition(code) || knownTableFunctionCalled(code)) {
		return { valid: false, error: messages.WIDGET_QUERY_DISALLOWED_FUNCTIONS };
	}
	return { valid: true };
}

function positiveInteger(value: string | undefined, fallback: number): number {
	const parsed = Number(value);
	return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Settings for dashboard SQL that runs on the direct ClickHouse client. The
 * same limits OpenPlait applies on its path (and read from the same
 * variables), plus a memory cap. readonly=1 refuses writes, DDL and any
 * attempt by the query to change a setting, including these.
 */
export function widgetQuerySettings(env: Record<string, string | undefined> = process.env): ClickHouseSettings {
	const timeoutMs = positiveInteger(env.OPENPLAIT_CLICKHOUSE_QUERY_TIMEOUT_MS, 60_000);
	return {
		readonly: "1",
		max_execution_time: Math.max(1, Math.ceil(timeoutMs / 1000)),
		max_rows_to_read: String(positiveInteger(env.OPENPLAIT_CLICKHOUSE_MAX_ROWS_TO_READ, 10_000_000)),
		read_overflow_mode: "throw",
		max_result_rows: String(positiveInteger(env.OPENPLAIT_CLICKHOUSE_MAX_RESULT_ROWS, 100_000)),
		result_overflow_mode: "throw",
		max_memory_usage: String(positiveInteger(env.SHIELD360_WIDGET_QUERY_MAX_MEMORY_BYTES, 2_000_000_000)),
		// When the browser goes away and the request is aborted, stop the query.
		cancel_http_readonly_queries_on_client_close: 1,
	} as ClickHouseSettings;
}
