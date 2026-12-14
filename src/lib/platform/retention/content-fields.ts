import { CONTENT_ATTRIBUTES } from "@/lib/platform/collector/collection-filter";
import { createRedactor, type Redactor } from "@/lib/platform/otlp/enrich/redact";

// What of a query result, or a message quoting one, may be written to a
// derived store such as Rex chat history.
//
// Rex can run SQL over otel_traces and otel_logs, so a result can hold the
// prompts and responses telemetry carried. The person who asked may see those
// rows live; the copy kept in chat history must not hold them unless content
// storage is allowed (content-policy.ts). This module is the one list of what
// counts as content, by column or attribute name, and the one place results
// are bounded before they are kept.
//
// Matching by name alone misses a column aliased to something neutral
// (`SELECT Body AS b`). So when content may not be stored and the query reads
// a table that holds content (CONTENT_TABLES), or the query is not known, the
// rule becomes an allowlist: a value is kept only if it is a number, boolean,
// null, or a short string shaped like metadata (an id, a timestamp, a model
// or service name, an enum-like word). Maps, arrays and anything else are
// withheld whatever the column is called. Queries over metadata-only tables
// keep the name-based rule. Every string that is kept is scrubbed for secrets.

/** Written in place of a value that was not kept. */
export const CONTENT_WITHHELD = "[CONTENT WITHHELD]";

/** At most this many rows of one result are kept. */
export const STORED_RESULT_MAX_ROWS = 100;
/** At most this many bytes (as JSON) of one result are kept. */
export const STORED_RESULT_MAX_BYTES = 64 * 1024;
/** A kept string is cut to this many characters. */
export const STORED_CELL_MAX_CHARS = 2_000;

const MAX_DEPTH = 6;

/**
 * Tables whose rows carry content: telemetry, the span cache, and the derived
 * stores this module protects. A query naming any of them is held to the
 * allowlist when content may not be stored. Agent test transcripts are in
 * PostgreSQL and unreachable from Rex's SQL; listed so the list is whole.
 */
export const CONTENT_TABLES = [
	"otel_traces",
	"otel_logs",
	"shield360_span_hot_cache",
	"shield360_external_span_cache",
	"shield360_openground",
	"shield360_openground_providers",
	"shield360_trace_analysis",
	"shield360_chat_message",
	"shield360_chat_conversation",
	"agent_test_result",
] as const;

/** Longest string the allowlist keeps. */
export const METADATA_MAX_CHARS = 64;

const ISO_TIME = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const NUMERIC = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
/** Ids, hex, UUIDs, model, service and tool names, enum-like words: no spaces. */
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:\/@+-]*$/;

/** Whether a string is short and shaped like metadata rather than text. */
export function isMetadataString(value: string): boolean {
	if (value === "") return true;
	if (value.length > METADATA_MAX_CHARS) return false;
	return ISO_TIME.test(value) || NUMERIC.test(value) || TOKEN.test(value);
}

/** Whether SQL reads a table that holds content. Unknown SQL counts as yes. */
export function readsContentTable(sql: string | undefined | null): boolean {
	if (!sql || !sql.trim()) return true;
	const lower = sql.toLowerCase();
	return CONTENT_TABLES.some((table) => new RegExp(`(^|[^a-z0-9_])${table}($|[^a-z0-9_])`).test(lower));
}

/** Name parts that mark a column or attribute as holding content. */
const CONTENT_TOKENS = new Set([
	"prompt",
	"prompts",
	"completion",
	"completions",
	"input",
	"inputs",
	"output",
	"outputs",
	"message",
	"messages",
	"content",
	"contents",
	"body",
	"arguments",
	"args",
	"result",
	"results",
	"response",
	"responses",
	"query",
	"statement",
	"sql",
	"text",
	"transcript",
	"instructions",
	"thought",
	"snippet",
	"payload",
	"excerpt",
]);

/**
 * Name parts that mark a number or label about content rather than the content
 * itself: `prompt_tokens`, `input_cost`, `message_count`, `query_id`.
 */
const MEASURE_TOKENS = new Set([
	"token",
	"tokens",
	"count",
	"cost",
	"costs",
	"length",
	"len",
	"size",
	"bytes",
	"ms",
	"ns",
	"duration",
	"latency",
	"id",
	"ids",
	"type",
	"kind",
	"total",
	"sum",
	"avg",
	"min",
	"max",
	"rate",
	"price",
	"hash",
	"num",
	"number",
	"role",
]);

function nameTokens(name: string): string[] {
	return name
		.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter(Boolean);
}

/** Whether a column or attribute of this name holds content. */
export function isContentName(name: string): boolean {
	if (CONTENT_ATTRIBUTES.has(name)) return true;
	const tokens = nameTokens(name);
	return tokens.some((t) => CONTENT_TOKENS.has(t)) && !tokens.some((t) => MEASURE_TOKENS.has(t));
}

let redactor: Redactor | null = null;

/** Secrets scrubbed with the patterns ingest uses (otlp/enrich/redact.ts). */
export function redactSecretsForStorage(value: string): string {
	if (!redactor) redactor = createRedactor();
	return redactor(value);
}

type Context = { storeContent: boolean; allowlist: boolean; withheld: Set<string> };

/** A row's cell under the allowlist: kept only if it is plainly metadata. */
function allowlistCell(value: unknown): { keep: boolean; value: unknown } {
	if (value === null || value === undefined) return { keep: true, value: value ?? null };
	if (typeof value === "number" || typeof value === "boolean") return { keep: true, value };
	if (typeof value === "string" && isMetadataString(value)) return { keep: true, value: redactSecretsForStorage(value) };
	return { keep: false, value: CONTENT_WITHHELD };
}

function clip(value: string): string {
	return value.length > STORED_CELL_MAX_CHARS ? `${value.slice(0, STORED_CELL_MAX_CHARS)}…` : value;
}

function cleanString(value: string, ctx: Context, depth: number): string {
	const trimmed = value.trim();
	// A map or array kept as a JSON string (span_attributes in some tables).
	if (depth < MAX_DEPTH && (trimmed.startsWith("{") || trimmed.startsWith("["))) {
		try {
			const parsed = JSON.parse(trimmed);
			if (parsed && typeof parsed === "object") return clip(JSON.stringify(cleanValue(parsed, ctx, depth + 1)));
		} catch {
			// Not JSON: an ordinary string.
		}
	}
	return clip(redactSecretsForStorage(value));
}

function cleanValue(value: unknown, ctx: Context, depth: number, path = ""): unknown {
	if (value === null || value === undefined) return value ?? null;
	if (typeof value === "string") return cleanString(value, ctx, depth);
	if (typeof value !== "object") return value;
	if (depth >= MAX_DEPTH) return CONTENT_WITHHELD;
	if (Array.isArray(value)) return value.map((item) => cleanValue(item, ctx, depth + 1, path));
	const out: Record<string, unknown> = {};
	if (ctx.allowlist && depth === 0) {
		// A row's columns, held to the allowlist whatever they are called.
		for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
			const cell = isContentName(key) && typeof raw !== "number" && typeof raw !== "boolean" ? { keep: false, value: CONTENT_WITHHELD } : allowlistCell(raw);
			if (!cell.keep) ctx.withheld.add(key);
			out[key] = cell.value;
		}
		return out;
	}
	for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
		if (!ctx.storeContent && isContentName(key) && typeof raw !== "number" && typeof raw !== "boolean") {
			out[key] = CONTENT_WITHHELD;
			ctx.withheld.add(path ? `${path}.${key}` : key);
			continue;
		}
		out[key] = cleanValue(raw, ctx, depth + 1, path ? `${path}.${key}` : key);
	}
	return out;
}

export type StoredQueryResult = {
	rows: Record<string, unknown>[];
	/** Columns and attribute keys whose values were replaced. */
	withheldFields: string[];
	contentWithheld: boolean;
	/** How content was recognised: by name, or by keeping only metadata. */
	mode: "full" | "names" | "allowlist";
	/** True when rows were dropped to stay within the caps. */
	truncated: boolean;
	totalRows: number;
};

/**
 * A query result as it may be kept: content withheld unless `storeContent`,
 * secrets scrubbed, and at most STORED_RESULT_MAX_ROWS rows and
 * STORED_RESULT_MAX_BYTES bytes.
 */
export type StorageOptions = {
	storeContent: boolean;
	/** The SQL that produced the rows. Unknown SQL is treated as reading content. */
	sql?: string | null;
};

export function prepareRowsForStorage(rows: unknown, { storeContent, sql }: StorageOptions): StoredQueryResult {
	const list = Array.isArray(rows) ? rows : [];
	const allowlist = !storeContent && readsContentTable(sql);
	const ctx: Context = { storeContent, allowlist, withheld: new Set() };
	const kept: Record<string, unknown>[] = [];
	let bytes = 2;
	let truncated = list.length > STORED_RESULT_MAX_ROWS;
	for (const row of list.slice(0, STORED_RESULT_MAX_ROWS)) {
		const cleaned = (row && typeof row === "object" && !Array.isArray(row)
			? cleanValue(row, ctx, 0)
			: cleanValue({ value: row }, ctx, 0)) as Record<string, unknown>;
		const size = Buffer.byteLength(JSON.stringify(cleaned)) + 1;
		if (bytes + size > STORED_RESULT_MAX_BYTES) {
			truncated = true;
			break;
		}
		bytes += size;
		kept.push(cleaned);
	}
	const withheldFields = Array.from(ctx.withheld).sort();
	return {
		rows: kept,
		withheldFields,
		contentWithheld: !storeContent,
		mode: storeContent ? "full" : allowlist ? "allowlist" : "names",
		truncated,
		totalRows: list.length,
	};
}

/** The JSON kept in a chat message's query_result column. */
export function storedQueryResultJson(rows: unknown, options: StorageOptions): string {
	return JSON.stringify(prepareRowsForStorage(rows, options));
}

const QUERY_RESULT_BLOCK = /```query-result\s*\n([\s\S]*?)```/g;
const SQL_BLOCK = /```sql\s*\n([\s\S]*?)```/g;

/** The last SQL block that starts before `index`: the query a result block answers. */
function sqlBefore(content: string, index: number): string | undefined {
	let found: string | undefined;
	SQL_BLOCK.lastIndex = 0;
	for (let m = SQL_BLOCK.exec(content); m && m.index < index; m = SQL_BLOCK.exec(content)) found = m[1];
	return found;
}

/**
 * A chat message as it may be kept. Text outside query-result blocks is
 * scrubbed for secrets; each query-result block is replaced by its rows as
 * prepareRowsForStorage leaves them, still a JSON array so the chat shows it.
 */
export function prepareMessageForStorage(content: string, { storeContent }: { storeContent: boolean }): string {
	if (!content) return content;
	let out = "";
	let last = 0;
	QUERY_RESULT_BLOCK.lastIndex = 0;
	for (let match = QUERY_RESULT_BLOCK.exec(content); match; match = QUERY_RESULT_BLOCK.exec(content)) {
		out += redactSecretsForStorage(content.slice(last, match.index));
		let rows: unknown = [];
		try {
			rows = JSON.parse(match[1]);
		} catch {
			rows = [];
		}
		const stored = prepareRowsForStorage(rows, { storeContent, sql: sqlBefore(content, match.index) });
		out += "```query-result\n" + JSON.stringify(stored.rows) + "\n```";
		last = match.index + match[0].length;
	}
	out += redactSecretsForStorage(content.slice(last));
	return out;
}

/** As storedQueryResultJson, for a result already serialised. Anything unreadable is not kept. */
export function storedQueryResultFromJson(text: string, options: StorageOptions): string {
	if (!text) return "";
	let rows: unknown;
	try {
		rows = JSON.parse(text);
	} catch {
		rows = [];
	}
	return storedQueryResultJson(rows, options);
}
