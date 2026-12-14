// SHIELD: trace views — what kind of work a span is, from its OpenTelemetry
// attributes, for the span-type filters and the flame graph's colors. Pure and
// browser-safe.
//
//   llm        a GenAI call (gen_ai.*)
//   database   a database or cache statement (db.system / db.system.name)
//   messaging  a queue or stream (messaging.system)
//   http       an HTTP or RPC request, served or sent
//   function   anything else (in-process work, a job's own span)

export const SPAN_CATEGORIES = ["llm", "database", "messaging", "http", "function"] as const;
export type SpanCategory = (typeof SPAN_CATEGORIES)[number];

type SpanLike = { SpanKind?: string; SpanAttributes?: Record<string, string | number> };

const has = (attrs: Record<string, string | number>, key: string) => attrs[key] !== undefined && attrs[key] !== "";

export function spanCategory(span: SpanLike): SpanCategory {
	const a = span.SpanAttributes || {};
	if (has(a, "gen_ai.system") || has(a, "gen_ai.operation.name") || has(a, "gen_ai.request.model") || has(a, "gen_ai.provider.name")) return "llm";
	if (has(a, "db.system") || has(a, "db.system.name")) return "database";
	if (has(a, "messaging.system")) return "messaging";
	if (
		has(a, "http.request.method") ||
		has(a, "http.method") ||
		has(a, "url.full") ||
		has(a, "http.url") ||
		has(a, "http.route") ||
		has(a, "rpc.system")
	)
		return "http";
	return "function";
}

/** Fill color per category, readable in light and dark. */
export const CATEGORY_COLOR: Record<SpanCategory, string> = {
	llm: "#8b5cf6",
	database: "#f59e0b",
	messaging: "#14b8a6",
	http: "#0ea5e9",
	function: "#a8a29e",
};

export const isErrorSpan = (span: { StatusCode?: string }) => span.StatusCode === "Error" || span.StatusCode === "STATUS_CODE_ERROR";
