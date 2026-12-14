import { getLogContext } from "@/lib/platform/logs/read";
import { logTimestampHint } from "@/lib/platform/observability";
import { isLogContextScopeKey, isLogStream, LOG_CONTEXT_DEFAULT_LINES, LOG_CONTEXT_MAX_LINES } from "@/lib/platform/logs/context";
import { getRequestEnvironment } from "@/constants/shield360-context";
import { withRouteAccess } from "@/lib/access/route-access";
import getMessage from "@/constants/messages";
import { decodeLogCursor, isLogStreamDirection } from "@/lib/platform/logs/stream";

// SHIELD: log explorer — the lines a service wrote around one log:
// GET ?ts=<the log's timestamp>&svc=<service>[&hk=<resource key>&hv=<value>][&st=stdout|stderr][&n=20]
// SHIELD: log stream — [&cur=<a line's streamCursor>&dir=older|newer] reads one
// page from that line instead of both sides, still within the anchor's window.

const MAX_TEXT = 256;

async function GETHandler(request: Request) {
	const url = new URL(request.url);
	const at = logTimestampHint(url.searchParams.get("ts"));
	const service = (url.searchParams.get("svc") || "").trim();
	const scopeKey = url.searchParams.get("hk");
	const scopeValue = (url.searchParams.get("hv") || "").trim();
	const stream = url.searchParams.get("st");
	const lines = Number(url.searchParams.get("n") || LOG_CONTEXT_DEFAULT_LINES);
	if (!at || !service || service.length > MAX_TEXT || !Number.isInteger(lines) || lines < 1 || lines > LOG_CONTEXT_MAX_LINES) {
		return Response.json({ err: getMessage().LOG_CONTEXT_INVALID }, { status: 400 });
	}
	if (scopeKey !== null && (!isLogContextScopeKey(scopeKey) || !scopeValue || scopeValue.length > MAX_TEXT)) {
		return Response.json({ err: getMessage().LOG_CONTEXT_INVALID }, { status: 400 });
	}
	// SHIELD: a stream narrows a place; it is never asked for alone.
	if (stream !== null && (!isLogStream(stream) || scopeKey === null)) {
		return Response.json({ err: getMessage().LOG_CONTEXT_INVALID }, { status: 400 });
	}
	const cursor = decodeLogCursor(url.searchParams.get("cur"));
	const direction = url.searchParams.get("dir");
	if (cursor === "invalid" || (cursor && !isLogStreamDirection(direction)) || (!cursor && direction !== null)) {
		return Response.json({ err: getMessage().LOG_STREAM_CURSOR_INVALID }, { status: 400 });
	}
	const environment = url.searchParams.get("environment") || getRequestEnvironment(request) || undefined;
	const sourceId = url.searchParams.get("sourceId") || undefined;
	try {
		return Response.json(
			await getLogContext(
				{ at, service, scope: scopeKey && isLogContextScopeKey(scopeKey) ? { key: scopeKey, value: scopeValue } : null, stream: isLogStream(stream) ? stream : null, lines, ...(cursor && isLogStreamDirection(direction) ? { cursor, direction } : {}) },
				{ environment, sourceId }
			)
		);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return Response.json({ err: message, code: "TELEMETRY_SOURCE_UNAVAILABLE" }, { status: 503 });
	}
}

export const GET = withRouteAccess("logs.read", GETHandler, { requireDbConfig: true });
