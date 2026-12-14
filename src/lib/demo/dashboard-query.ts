import getMessage from "@/constants/messages";
import { demoEnabled } from "@/lib/demo/config";
import { logDemoRefusal } from "@/lib/demo/log";
import { DEMO_READ_ONLY_CODE, isDemoRequest } from "@/lib/demo/read-only";

// SHIELD: demo — dashboards in the demo run their saved widgets, and nothing else.
//
// POST /api/manage-dashboard/query/run executes the caller's SQL when the body
// carries `userQuery` (or a structured query, source or signal), and pastes
// `filter` values into the saved SQL unescaped. Both are reachable by anyone
// who opens the demo, so for a demo request:
//   - any caller-supplied query, source or signal is refused (saved widgets
//     send only widgetId and filter — the widget editor is the only sender);
//   - every filter value must be a plain value: letters, digits, spaces and
//     the punctuation dates, names and emails need. No quotes, backslashes,
//     parentheses, braces, semicolons or comment markers, so a value cannot
//     leave the quoted literal the saved SQL puts it in.
// The general weakness of this endpoint is not fixed here.

const CALLER_QUERY_FIELDS = ["userQuery", "structuredQuery", "sourceId", "signal"] as const;
const PLAIN_VALUE = /^[\p{L}\p{N} _.:@+,/-]{0,256}$/u;
const MAX_DEPTH = 4;
const MAX_ENTRIES = 64;

function present(value: unknown): boolean {
	if (value === undefined || value === null) return false;
	if (typeof value === "string") return value.trim() !== "";
	if (typeof value === "object") return Object.keys(value as object).length > 0;
	return true;
}

/** Whether every leaf of a demo filter is a plain value. */
export function plainDemoFilter(value: unknown, depth = 0): boolean {
	if (value === undefined || value === null || typeof value === "boolean") return true;
	if (typeof value === "number") return Number.isFinite(value);
	if (typeof value === "string") return PLAIN_VALUE.test(value);
	if (depth >= MAX_DEPTH || typeof value !== "object") return false;
	const entries = Array.isArray(value) ? value : Object.values(value as Record<string, unknown>);
	return entries.length <= MAX_ENTRIES && entries.every((entry) => plainDemoFilter(entry, depth + 1));
}

const refused = (status: 400 | 403) =>
	Response.json({ err: getMessage().DEMO_QUERY_REFUSED, code: DEMO_READ_ONLY_CODE }, { status });

/** A refusal when a demo request asks for more than a saved widget, else null. */
export async function refuseDemoDashboardQuery(request: Request, body: Record<string, unknown>): Promise<Response | null> {
	if (!demoEnabled() || !(await isDemoRequest(request))) return null;
	if (CALLER_QUERY_FIELDS.some((field) => present(body[field]))) {
		logDemoRefusal("POST /api/manage-dashboard/query/run", "custom queries are off in the demo");
		return refused(403);
	}
	if (!plainDemoFilter(body.filter)) {
		logDemoRefusal("POST /api/manage-dashboard/query/run", "a filter value is not plain");
		return refused(400);
	}
	return null;
}
