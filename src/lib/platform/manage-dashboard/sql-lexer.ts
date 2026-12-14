// SHIELD: a small ClickHouse SQL lexer for dashboard query checks.
//
// Every check on caller-influenced SQL (keyword and table-function scans,
// "does this read otel_traces", where a filter placeholder sits) has to look
// at executable SQL only. Text inside a string literal, a quoted identifier or
// a comment is not code, and a regex over the raw string can be fooled by it
// in both directions: `'otel_traces'` in a literal used to send a query down
// an unlimited path, and `numbers_mt/**/(` slipped past a function blocklist.
//
// Where this lexer and ClickHouse could disagree, it errs towards seeing more
// code, never less: block comments do not nest (ClickHouse's do, so text after
// an inner `*/` shows up here as code and is checked), and the constructs it
// does not model (`$$` heredoc strings) are reported so callers can refuse
// them instead of guessing. A linear scan, no backtracking regexes.

export type SqlSegmentKind =
	| "code"
	| "single" // '...' string literal, quotes included
	| "double" // "..." quoted identifier, quotes included
	| "backtick" // `...` quoted identifier, quotes included
	| "comment"; // -- ..., # ..., /* ... */

export type SqlSegment = { kind: SqlSegmentKind; text: string };

export type SqlLexResult = {
	segments: SqlSegment[];
	/** Set when the SQL has a construct the checks cannot reason about. */
	error?: "unterminated" | "unsupported";
};

const QUOTE_KIND: Record<string, SqlSegmentKind> = {
	"'": "single",
	'"': "double",
	"`": "backtick",
};

export function lexClickHouseSql(sql: string): SqlLexResult {
	const segments: SqlSegment[] = [];
	let code = "";
	let error: SqlLexResult["error"];
	let i = 0;

	const flushCode = () => {
		if (code) segments.push({ kind: "code", text: code });
		code = "";
	};

	while (i < sql.length) {
		const ch = sql[i];
		const next = sql[i + 1];

		const quoteKind = QUOTE_KIND[ch];
		if (quoteKind) {
			flushCode();
			const start = i;
			i += 1;
			let closed = false;
			while (i < sql.length) {
				const c = sql[i];
				if (c === "\\") {
					i += 2;
					continue;
				}
				if (c === ch) {
					if (sql[i + 1] === ch) {
						i += 2; // doubled-quote escape
						continue;
					}
					i += 1;
					closed = true;
					break;
				}
				i += 1;
			}
			segments.push({ kind: quoteKind, text: sql.slice(start, Math.min(i, sql.length)) });
			if (!closed) error = "unterminated";
			continue;
		}

		if ((ch === "-" && next === "-") || ch === "#") {
			flushCode();
			const end = sql.indexOf("\n", i);
			const stop = end === -1 ? sql.length : end;
			segments.push({ kind: "comment", text: sql.slice(i, stop) });
			i = stop;
			continue;
		}

		if (ch === "/" && next === "*") {
			flushCode();
			const end = sql.indexOf("*/", i + 2);
			if (end === -1) {
				segments.push({ kind: "comment", text: sql.slice(i) });
				error = "unterminated";
				i = sql.length;
				continue;
			}
			segments.push({ kind: "comment", text: sql.slice(i, end + 2) });
			i = end + 2;
			continue;
		}

		// `$$...$$` / `$tag$...$tag$` are ClickHouse heredoc strings. `$` has no
		// other meaning outside a literal, so its presence is refused, not parsed.
		if (ch === "$") error = error || "unsupported";

		code += ch;
		i += 1;
	}
	flushCode();
	return { segments, ...(error ? { error } : {}) };
}

/** The content of a quoted segment with its quotes removed (escapes left as written). */
export function quotedContent(segment: SqlSegment): string {
	return segment.text.length >= 2 ? segment.text.slice(1, -1) : "";
}

/**
 * The SQL as the checks should see it: string literals become `''`, quoted
 * identifiers become their name (non-word characters as `_`, so `"system"`
 * reads as `system`), comments become a space.
 */
export function scannableSql(sql: string): { code: string; error?: SqlLexResult["error"] } {
	const { segments, error } = lexClickHouseSql(sql);
	let code = "";
	for (const segment of segments) {
		if (segment.kind === "code") code += segment.text;
		else if (segment.kind === "single") code += "''";
		else if (segment.kind === "comment") code += " ";
		else code += quotedContent(segment).replace(/[^A-Za-z0-9_]/g, "_");
	}
	return { code, ...(error ? { error } : {}) };
}
