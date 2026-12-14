// SHIELD: performance — every ClickHouse read says which page, API route or
// job asked for it, so system.query_log can rank read cost by caller.
//
// The caller is the first route or page module on the call stack. Next.js
// compiles each route to its own `app/<path>/route.js` (and pages to
// `page.js`), and V8's async stack traces keep the awaiting handler's frame,
// so this works in production builds and in tests alike without touching the
// many call sites. A read with no route on its stack (a background refresh, a
// worker loop) is tagged "background".
//
// The tag is a trailing SQL comment, which ClickHouse keeps in query_log.query:
//   /* s360 caller=api/telemetry/releases */
// Read it back with extract(query, 's360 caller=([^ ]+)').

const ROUTE_FRAME = /(?:server|src)[\\/]app[\\/](.+?)[\\/](route|page)\.(?:js|jsx|ts|tsx|mjs)\b/;

/** Route groups like `(playground)` and dynamic segments are kept as written; only the separators are normalized. */
export function callerFromStack(stack: string | undefined): string {
	if (!stack) return "background";
	for (const line of stack.split("\n")) {
		const match = ROUTE_FRAME.exec(line);
		if (!match) continue;
		const path = match[1].replace(/\\/g, "/");
		// Only characters safe inside a SQL block comment.
		const safe = path.replace(/[^A-Za-z0-9_\-/[\]().]/g, "_").slice(0, 160);
		return match[2] === "page" ? `page/${safe}` : safe;
	}
	return "background";
}

export function currentCaller(): string {
	// The default 10 frames often stop inside lib code, short of the route.
	const limit = Error.stackTraceLimit;
	Error.stackTraceLimit = 60;
	try {
		return callerFromStack(new Error().stack);
	} finally {
		Error.stackTraceLimit = limit;
	}
}

/** The query with its caller appended as a comment (never inside a string: it goes after the last character). */
export function tagQuery(query: string, caller: string = currentCaller()): string {
	if (query.includes("/* s360 caller=")) return query;
	const body = query.replace(/;\s*$/, "");
	return `${body}\n/* s360 caller=${caller.replace(/\*\//g, "")} */`;
}
