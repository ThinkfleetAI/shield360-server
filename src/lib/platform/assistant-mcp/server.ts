import getMessage from "@/constants/messages";
import { ToolError, resultText, type Args } from "./args";
import { ASSISTANT_TOOLS, toolNamed, type AssistantTool, type ToolContext } from "./tools";
import { consoleLog } from "@/utils/log";

// SHIELD: Shield360 MCP server — the JSON-RPC side of MCP's streamable HTTP
// transport, answering with JSON: initialize, ping, tools/list and
// tools/call. Stateless: every POST is answered on its own, so any pod can
// answer any request, and permissions are read on every call.
//
// This is not the agent gateway (/api/mcp, agent-gateway/): that one lets
// agents reach other systems through grants. This one lets a person's AI
// assistant read Shield360's own data, as that person, through their API key.

export const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
export const SERVER_INFO = { name: "shield360", title: "Shield360", version: "1.0.0" };
/** The most messages one JSON-RPC batch may carry; a larger batch is refused whole. */
export const MAX_BATCH = 10;
/** How long one tool may run before the assistant is told to narrow it. */
export const TOOL_TIMEOUT_MS = 25_000;

type Id = string | number | null;
type JsonRpcResponse = { jsonrpc: "2.0"; id: Id; result?: unknown; error?: { code: number; message: string } };

/** What the server needs per tool call, beyond the tool itself. */
export type CallHooks = {
	/** Null when the caller may use this tool, else the refusal to show (the screen route's own words). */
	authorize: (tool: AssistantTool) => Promise<string | null>;
	/** Null when within the key's rate limit, else the message. */
	limit: () => Promise<string | null>;
	/** Records the call; never throws, never sees argument values. */
	audit: (entry: { tool: string; outcome: "success" | "denied" | "failed"; argKeys: string[]; durationMs: number; truncated: boolean; reason?: string }) => Promise<void>;
};

export type ServerContext = ToolContext & { hooks: CallHooks };

const ok = (id: Id, result: unknown): JsonRpcResponse => ({ jsonrpc: "2.0", id, result });
const fail = (id: Id, code: number, message: string): JsonRpcResponse => ({ jsonrpc: "2.0", id, error: { code, message } });
const toolText = (text: string, isError = false) => ({ content: [{ type: "text", text }], isError });

const validId = (id: unknown): id is Id => id === null || typeof id === "string" || typeof id === "number";

export function toolList() {
	return ASSISTANT_TOOLS.map((t) => ({
		name: t.name,
		title: t.title,
		description: t.description,
		inputSchema: t.inputSchema,
		annotations: { title: t.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
	}));
}

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			work,
			new Promise<T>((_, reject) => {
				timer = setTimeout(() => reject(new TimeoutError()), ms);
			}),
		]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}

class TimeoutError extends Error {
	constructor() {
		super("timeout");
		this.name = "TimeoutError";
	}
}

async function callTool(ctx: ServerContext, params: Record<string, unknown>) {
	const m = getMessage();
	const tool = toolNamed(params.name);
	if (!tool) return { error: m.ASSISTANT_MCP_UNKNOWN_TOOL(typeof params.name === "string" ? params.name : "") };
	const rawArgs = params.arguments;
	if (rawArgs !== undefined && rawArgs !== null && (typeof rawArgs !== "object" || Array.isArray(rawArgs))) return { error: m.ASSISTANT_MCP_INVALID_ARGUMENTS };
	const args = (rawArgs || {}) as Args;
	const argKeys = Object.keys(args).slice(0, 20);
	const started = Date.now();
	const audit = (outcome: "success" | "denied" | "failed", truncated = false, reason?: string) =>
		ctx.hooks.audit({ tool: tool.name, outcome, argKeys, durationMs: Date.now() - started, truncated, ...(reason ? { reason } : {}) });

	const limited = await ctx.hooks.limit();
	if (limited) {
		await audit("denied", false, "rate_limited");
		return { result: toolText(limited, true) };
	}
	const refused = await ctx.hooks.authorize(tool);
	if (refused) {
		await audit("denied", false, "permission");
		return { result: toolText(refused, true) };
	}
	try {
		const value = await withTimeout(tool.run(ctx, args), TOOL_TIMEOUT_MS);
		const { text, truncated } = resultText(value);
		await audit("success", truncated);
		return { result: toolText(text) };
	} catch (err) {
		if (err instanceof ToolError) {
			await audit("failed", false, "input");
			return { result: toolText(err.message, true) };
		}
		const timedOut = err instanceof TimeoutError;
		// The error's name only: a driver message can carry a host or a query.
		consoleLog(`Assistant MCP tool ${tool.name} failed (${err instanceof Error ? err.name : "error"})`);
		await audit("failed", false, timedOut ? "timeout" : "read");
		return { result: toolText(timedOut ? m.ASSISTANT_MCP_TIMED_OUT : m.ASSISTANT_MCP_READ_FAILED, true) };
	}
}

async function handleOne(ctx: ServerContext, message: unknown): Promise<JsonRpcResponse | null> {
	const m = getMessage();
	if (!message || typeof message !== "object" || Array.isArray(message)) return fail(null, -32600, m.ASSISTANT_MCP_INVALID_REQUEST);
	const msg = message as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
	const hasId = "id" in msg && msg.id !== undefined;
	if (hasId && !validId(msg.id)) return fail(null, -32600, m.ASSISTANT_MCP_INVALID_REQUEST);
	const id = (hasId ? msg.id : null) as Id;
	if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
		// A response from the client (result or error, no method) needs no answer.
		if (msg.jsonrpc === "2.0" && hasId && !("method" in msg) && ("result" in msg || "error" in msg)) return null;
		return fail(id, -32600, m.ASSISTANT_MCP_INVALID_REQUEST);
	}
	// Notifications (no id) are acknowledged without an answer.
	if (!hasId) return null;
	const params = msg.params && typeof msg.params === "object" && !Array.isArray(msg.params) ? (msg.params as Record<string, unknown>) : {};

	switch (msg.method) {
		case "initialize": {
			const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
			return ok(id, {
				protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
				capabilities: { tools: { listChanged: false } },
				serverInfo: SERVER_INFO,
				instructions: m.ASSISTANT_MCP_INSTRUCTIONS,
			});
		}
		case "ping":
			return ok(id, {});
		case "tools/list":
			return ok(id, { tools: toolList() });
		case "tools/call": {
			const answer = await callTool(ctx, params);
			return "error" in answer ? fail(id, -32602, answer.error as string) : ok(id, answer.result);
		}
		case "resources/list":
			return ok(id, { resources: [] });
		case "prompts/list":
			return ok(id, { prompts: [] });
		default:
			return fail(id, -32601, m.ASSISTANT_MCP_METHOD_NOT_FOUND(msg.method));
	}
}

/** One POST's body: a message or a batch. Null when nothing needs an answer. */
export async function handleAssistantMessage(ctx: ServerContext, body: unknown): Promise<JsonRpcResponse | JsonRpcResponse[] | null> {
	if (Array.isArray(body)) {
		if (!body.length) return fail(null, -32600, getMessage().ASSISTANT_MCP_INVALID_REQUEST);
		if (body.length > MAX_BATCH) return fail(null, -32600, getMessage().ASSISTANT_MCP_BATCH_TOO_LARGE(MAX_BATCH));
		const answers: JsonRpcResponse[] = [];
		// In turn, not at once: each call is limited, checked and audited on its own.
		for (const message of body) {
			const answer = await handleOne(ctx, message);
			if (answer) answers.push(answer);
		}
		return answers.length ? answers : null;
	}
	return handleOne(ctx, body);
}
