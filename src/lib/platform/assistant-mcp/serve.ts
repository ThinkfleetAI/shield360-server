import getMessage from "@/constants/messages";
import { MIDDLEWARE_DATABASE_CONFIG_HEADER } from "@/constants/shield360-context";
import { getVerifiedApiKey } from "@/helpers/server/api-key-binding";
import { requireRouteAccess } from "@/lib/access/route-access";
import { AlertError, alertScope } from "@/lib/alerts/scope";
import { writeAuditEvent } from "@/lib/audit/record";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { consoleLog } from "@/utils/log";
import { handleAssistantMessage, type CallHooks } from "./server";
import type { AssistantTool } from "./tools";

// SHIELD: Shield360 MCP server — one POST to /api/assistant/mcp.
//
// A person's AI assistant connects with that person's Shield360 API key as a
// Bearer credential. The middleware verifies the key and binds the request to
// the key's database config (constants/route.ts lists this path for keys);
// here the key is verified again, and a request without one is refused:
// never a session cookie, so there is nothing for a cross-site form to ride.
//
// The key acts as its creator, in the key's project and environment
// (currentPrincipal / alertScope), and every tool call:
//   - counts against the key's rate limit (shared across pods, lib/ratelimit),
//   - is checked exactly as the screen it reads is (requireRouteAccess on that
//     screen's API path: permission, product module, role view),
//   - is audited: the tool, the outcome and the names of the arguments given,
//     never their values (a search term can be anything).

export const ASSISTANT_MCP_PATH = "/api/assistant/mcp";
export const MAX_BODY_BYTES = 256 * 1024;
export const CALLS_PER_MINUTE = 60;

const NO_STORE = { "Cache-Control": "private, no-store" };

const rpcError = (status: number, code: number, message: string, headers: Record<string, string> = {}) =>
	Response.json({ jsonrpc: "2.0", id: null, error: { code, message } }, { status, headers: { ...NO_STORE, ...headers } });

function unauthorized() {
	return rpcError(401, -32001, getMessage().ASSISTANT_MCP_KEY_REQUIRED, { "WWW-Authenticate": 'Bearer realm="shield360"' });
}

/** The headers a permission check needs, on a request for the screen's own path. */
function screenRequest(request: Request, path: string): Request {
	const headers = new Headers();
	for (const name of ["authorization", MIDDLEWARE_DATABASE_CONFIG_HEADER, "user-agent", "x-forwarded-for"]) {
		const value = request.headers.get(name);
		if (value) headers.set(name, value);
	}
	return new Request(new URL(path, request.url).toString(), { method: "GET", headers });
}

async function refusalText(refusal: Response): Promise<string> {
	try {
		const body = (await refusal.json()) as { err?: unknown; error?: unknown };
		const text = typeof body?.err === "string" ? body.err : typeof body?.error === "string" ? body.error : "";
		return text || getMessage().ASSISTANT_MCP_NOT_ALLOWED;
	} catch {
		return getMessage().ASSISTANT_MCP_NOT_ALLOWED;
	}
}

async function readBody(request: Request): Promise<{ body?: unknown; refused?: Response }> {
	const m = getMessage();
	if (Number(request.headers.get("content-length") || 0) > MAX_BODY_BYTES) return { refused: rpcError(413, -32600, m.ASSISTANT_MCP_TOO_LARGE) };
	let raw: string;
	try {
		raw = await request.text();
	} catch {
		return { refused: rpcError(400, -32700, m.ASSISTANT_MCP_PARSE_ERROR) };
	}
	if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) return { refused: rpcError(413, -32600, m.ASSISTANT_MCP_TOO_LARGE) };
	try {
		return { body: JSON.parse(raw) };
	} catch {
		return { refused: rpcError(400, -32700, m.ASSISTANT_MCP_PARSE_ERROR) };
	}
}

export async function serveAssistantMcp(request: Request): Promise<Response> {
	const m = getMessage();
	const auth = request.headers.get("authorization") || "";
	if (!auth.startsWith("Bearer ") || !request.headers.get(MIDDLEWARE_DATABASE_CONFIG_HEADER)) return unauthorized();
	const key = await getVerifiedApiKey(request);
	if (!key?.createdByUserId) return unauthorized();

	const { body, refused } = await readBody(request);
	if (refused) return refused;

	let scope;
	try {
		scope = await alertScope(request);
	} catch (err) {
		if (err instanceof AlertError) return err.status === 401 ? unauthorized() : rpcError(err.status, -32001, err.message);
		consoleLog(`Assistant MCP: placing the caller failed (${err instanceof Error ? err.name : "error"})`);
		return rpcError(500, -32603, m.ASSISTANT_MCP_READ_FAILED);
	}

	const actor = {
		actorType: "api_key" as const,
		actorId: key.id,
		actorEmail: `API key "${String(key.name || "").slice(0, 80)}"`,
		organisationId: scope.organisationId,
		databaseConfigId: scope.databaseConfigId,
	};
	const hooks: CallHooks = {
		async authorize(tool: AssistantTool) {
			const denied = await requireRouteAccess(tool.access, screenRequest(request, tool.path), { organisationWide: tool.organisationWide });
			return denied ? refusalText(denied) : null;
		},
		async limit() {
			const result = await getLimiter().consume(`assistant-mcp:${key.id}`, CALLS_PER_MINUTE, 60_000);
			return result.allowed ? null : m.ASSISTANT_MCP_RATE_LIMITED(Math.max(1, Math.ceil(result.resetMs / 1000)));
		},
		async audit(entry) {
			await writeAuditEvent(
				{
					category: "access",
					action: "assistant_mcp.tool_call",
					outcome: entry.outcome,
					targetType: "mcp_tool",
					targetId: entry.tool,
					method: "POST",
					path: ASSISTANT_MCP_PATH,
					metadata: {
						projectId: scope.projectId,
						arguments: entry.argKeys.join(","),
						durationMs: entry.durationMs,
						truncated: entry.truncated,
						...(entry.reason ? { reason: entry.reason } : {}),
					},
				},
				actor,
				request
			).catch(() => undefined);
		},
	};

	try {
		const answer = await handleAssistantMessage({ request, scope, now: new Date(), hooks }, body);
		if (answer === null) return new Response(null, { status: 202, headers: NO_STORE });
		return Response.json(answer, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Assistant MCP request failed (${err instanceof Error ? err.name : "error"})`);
		return rpcError(500, -32603, m.ASSISTANT_MCP_READ_FAILED);
	}
}

/** No server-initiated stream: the server is stateless and answers each POST. */
export function assistantMcpMethodNotAllowed(): Response {
	return new Response(null, { status: 405, headers: { Allow: "POST" } });
}
