import prisma from "@/lib/prisma";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { recordToolCall } from "./audit";
import { CatalogTool, agentCatalog } from "./catalog";
import { listAgentContexts, readAgentContext } from "./contexts";
import type { AuthenticatedAgent } from "./identity";
import { callRemoteTool } from "./mcp-client";
import { rankTools } from "./rank";
import { apiTargetFor, networkOf, remoteServerFor } from "./resources";
import { documentSource } from "@/lib/platform/connectors/documents/source";
import { DocumentAccessDenied, listFolder, readDocument, searchDocuments } from "./documents";
import { gatewayFetch } from "./http";
import { buildRequest } from "./openapi";
import { checkToolDescription, flaggedDescription, gatewayInjectionPolicy } from "@/lib/security/injection/gateway";
import type { InjectionSource } from "@/lib/security/injection/detector";
// SHIELD: agent data gateway.
import { runDataTool } from "@/lib/platform/data-gateway/mcp";
// SHIELD: agent authorization — asking for more.
import type { CallContext } from "@/lib/platform/agent-authorization/enforce";
import { REQUEST_ACCESS_TOOL, requestAccessFromGateway } from "@/lib/platform/agent-authorization/gateway";
import getMessage from "@/constants/messages";
// SHIELD: Copilot integration — approval status, Copilot-safe tool lists.
import { approvalForAgent, RETRY_AFTER_SECONDS } from "./approvals/requests";
import { copilotToolName, forCopilot, type GatewayProfile } from "./copilot-schema";
// SHIELD: Shield Protect — the boundary every tool call crosses (protect/boundary.ts).
import { runProtectedCall } from "./protect/boundary";
// SHIELD: per-person OAuth — a service called as the person the caller proved it acts for.
import { UserConnectionRequired } from "./user-oauth";
// SHIELD: gateway workspaces — curated endpoints, prompts and resources.
import { PromptArgumentError, renderPrompt, toolInWorkspace, type ServedWorkspace } from "./workspaces";
// SHIELD: Defend traps — fake MCP tools and fake credentials as canary tokens (lib/security/defend/gateway-traps.ts).
import { credentialHit, gatewayCrumbs, gatewayShowsHoneyTools, honeyAnswer, honeyToolHit, honeyTools, onGatewayTrapHit } from "@/lib/security/defend/gateway-traps";

// The Shield360 MCP gateway: one MCP endpoint through which an agent reaches
// every tool and document it has been granted, and nothing else.
//
// Rather than list every granted tool with its full schema — hundreds, for a
// well-connected agent, filling its context before it has done anything — the
// gateway offers three tools:
//
//   find_tools     search the granted catalog; names and one-line descriptions
//   describe_tool  one tool's full input schema
//   call_tool      run it
//
// so the agent loads only what the task in front of it needs. When everything
// granted fits comfortably, those tools are listed directly as well.
//
// Stateless JSON-RPC over HTTP (MCP's streamable HTTP transport, answering with
// JSON): any pod can answer any request, and grants are read on every call.

const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER_INFO = { name: "shield360-gateway", version: "1.0.0" };
/** Granted catalogs this small are listed in full as well. */
const DIRECT_LIMIT = 12;
const FIND_DEFAULT = 8;
const FIND_MAX = 25;
const CALLS_PER_MINUTE = 120;
// SHIELD: agent authorization — the most messages one JSON-RPC batch may carry.
// A larger batch is refused whole, so one POST cannot fan out into thousands
// of tool calls or access requests.
export const MAX_BATCH = 20;
const MAX_RESULT_CHARS = 100_000;

const INSTRUCTIONS =
	"Tools and documents are provided through Shield360. Use find_tools with a short description of what you need, " +
	"describe_tool to see a tool's parameters, then call_tool to run it. You only see what you have been granted.";

const META_TOOLS = [
	{
		name: "find_tools",
		description:
			"Find tools you can use for a task. Give a short description of what you want to do; returns matching tool names and descriptions.",
		inputSchema: {
			type: "object",
			properties: {
				query: { type: "string", description: "What you want to do, e.g. 'create a jira issue'." },
				limit: { type: "number", description: `How many to return (default ${FIND_DEFAULT}, at most ${FIND_MAX}).` },
			},
			required: ["query"],
		},
		annotations: { readOnlyHint: true },
	},
	{
		name: "describe_tool",
		description: "Get one tool's full description and input schema, by the name find_tools returned.",
		inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
		annotations: { readOnlyHint: true },
	},
	{
		name: "call_tool",
		description: "Run a tool by name with its arguments (see describe_tool for the schema).",
		inputSchema: {
			type: "object",
			properties: { name: { type: "string" }, arguments: { type: "object" } },
			required: ["name"],
		},
	},
	// SHIELD: agent authorization — just-in-time elevation.
	REQUEST_ACCESS_TOOL,
	// SHIELD: Copilot integration — the poll half of the approval contract.
	{
		name: "approval_status",
		description:
			"Check a pending approval by the approvalId a tool call returned. When it is approved, call the same tool again with the same arguments to run it.",
		inputSchema: { type: "object", properties: { approvalId: { type: "string" } }, required: ["approvalId"] },
		annotations: { readOnlyHint: true },
	},
];

type JsonRpcRequest = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
type JsonRpcResponse = { jsonrpc: "2.0"; id: string | number | null; result?: unknown; error?: { code: number; message: string } };

const text = (value: unknown, isError = false): { content: unknown[]; isError: boolean } => ({
	content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
	isError,
});

type RunResult = { content: unknown[]; isError: boolean; redactions?: number };

const bounded = (value: string) =>
	value.length > MAX_RESULT_CHARS ? `${value.slice(0, MAX_RESULT_CHARS)}\n…[truncated by Shield360]` : value;

async function docSourceOf(agent: AuthenticatedAgent, id: string) {
	return documentSource(agent.tenantId, id);
}

async function resourceOf(agent: AuthenticatedAgent, resourceId: string) {
	return prisma.toolResource.findFirst({ where: { id: resourceId, databaseConfigId: agent.tenantId, enabled: true } });
}

// SHIELD: Shield Protect — the action id goes downstream as an idempotency key
// (Idempotency-Key and X-Shield360-Action-Id on a wrapped API, _meta on an MCP
// call), so a downstream that honours one never acts twice on a retried action.
// Downstreams that read none give no such promise; the gateway does not either.
async function runTool(
	agent: AuthenticatedAgent,
	tool: CatalogTool,
	args: Record<string, unknown>,
	actionId: string | null = null,
	verifiedUserId: string | null = null
): Promise<RunResult> {
	try {
		return await runToolAs(agent, tool, args, actionId, verifiedUserId);
	} catch (error) {
		// SHIELD: per-person OAuth — no proven person, or one who has not connected: say what to do.
		if (error instanceof UserConnectionRequired) return text(error.message, true);
		throw error;
	}
}

async function runToolAs(
	agent: AuthenticatedAgent,
	tool: CatalogTool,
	args: Record<string, unknown>,
	actionId: string | null,
	verifiedUserId: string | null
): Promise<RunResult> {
	const source = tool.source;
	const idempotency: Record<string, string> = actionId ? { "Idempotency-Key": actionId, "X-Shield360-Action-Id": actionId } : {};

	if (source.kind === "contexts") {
		if (source.action === "search") {
			const contexts = await listAgentContexts(agent.tenantId, source.allowed);
			const query = typeof args.query === "string" ? args.query : "";
			// Tags count toward the match but are not part of what is returned.
			const ranked = query
				? rankTools(contexts.map((c) => ({ context: c, name: c.name, description: `${c.description} ${c.tags.join(" ")}` })), query, 25).map((r) => r.context)
				: contexts.slice(0, 25);
			return text(ranked.map((c) => ({ id: c.id, name: c.name, description: c.description })));
		}
		const context = await readAgentContext(agent.tenantId, source.allowed, String(args.id || args.contextId || ""));
		if (!context) throw new DocumentAccessDenied("No context with that id is available to you.");
		if (source.action === "read") return text(context);
		// A linked document: allowed because the context links it, not by folder.
		const fileId = String(args.fileId || "");
		const link = context.documents?.find((d) => d.fileId === fileId);
		if (!link) throw new DocumentAccessDenied("That document is not linked to this context.");
		const docSource = await docSourceOf(agent, link.resourceId);
		if (!docSource) return text("The document's source is no longer available.", true);
		const doc = await readDocument(docSource, null, fileId);
		return { ...text({ id: doc.id, name: doc.name, content: doc.text }), redactions: doc.redactions };
	}

	// SHIELD: agent data gateway — governed, masked, recorded reads (data-gateway/run.ts).
	if (source.kind === "data") {
		const answer = await runDataTool(agent, source.action, args);
		return text(answer.value, answer.isError);
	}

	if (source.kind === "docs") {
		const docSource = await docSourceOf(agent, source.resourceId);
		if (!docSource) return text("That document source is no longer available.", true);
		if (source.action === "search") {
			const query = String(args.query || "").trim();
			if (!query) return text("Give a search query.", true);
			const found = await searchDocuments(docSource, source.scopes, query);
			return text(found.slice(0, 50));
		}
		if (source.action === "list_folder") {
			const folderId = typeof args.folderId === "string" && args.folderId ? args.folderId : undefined;
			return text(await listFolder(docSource, source.scopes, folderId));
		}
		const doc = await readDocument(docSource, source.scopes, String(args.fileId || ""));
		return { ...text({ id: doc.id, name: doc.name, content: doc.text }), redactions: doc.redactions };
	}

	const resource = await resourceOf(agent, source.resourceId);
	if (!resource) return text("That tool's service is no longer available.", true);

	if (source.kind === "api") {
		const target = await apiTargetFor(resource, verifiedUserId);
		if (!target.baseUrl) return text("This API has no base URL configured.", true);
		const request = buildRequest(target.baseUrl, source.http, args);
		// A call never leaves the API it wraps, whatever the path parameters say.
		if (new URL(request.url).origin !== new URL(target.baseUrl).origin) {
			return text("That request would leave the API's own address.", true);
		}
		const res = await gatewayFetch(
			request.url,
			{ method: source.http.method, headers: { Accept: "application/json", ...idempotency, ...request.headers, ...target.headers }, body: request.body },
			networkOf(resource),
			{ maxBytes: MAX_RESULT_CHARS * 2 }
		);
		const body = res.body.toString("utf8");
		return text(bounded(`HTTP ${res.status}\n${body}${res.truncated ? "\n…[truncated by Shield360]" : ""}`), res.status >= 400);
	}

	const result = await callRemoteTool(await remoteServerFor(resource, verifiedUserId), source.remoteName, args, actionId ? { "shield360/actionId": actionId } : undefined);
	// Bound what goes back into the agent's context.
	const content = result.content.map((part) => {
		const item = part as { type?: string; text?: string };
		return item.type === "text" && typeof item.text === "string" && item.text.length > MAX_RESULT_CHARS
			? { ...item, text: bounded(item.text) }
			: part;
	});
	return { content, isError: result.isError };
}

/**
 * SHIELD: the agent's catalog with tool poisoning handled: a tool whose
 * description looks like prompt injection is left out in block mode, and
 * flagged in its description in warn mode. Only third-party descriptions
 * (MCP servers, wrapped APIs) are checked; the gateway writes the rest.
 */
async function servedCatalog(agent: AuthenticatedAgent, workspace?: ServedWorkspace): Promise<CatalogTool[]> {
	const granted = await agentCatalog(agent.tenantId, agent.id);
	// SHIELD: gateway workspaces — a workspace narrows the grants, never widens them.
	const catalog = workspace ? granted.filter((tool) => toolInWorkspace(tool.name, workspace.tools)) : granted;
	const policy = await gatewayInjectionPolicy(agent.tenantId);
	if (policy.mode === "off") return catalog;
	const served: CatalogTool[] = [];
	for (const tool of catalog) {
		if (tool.source.kind !== "mcp" && tool.source.kind !== "api") {
			served.push(tool);
			continue;
		}
		const check = await checkToolDescription(
			policy,
			{ name: tool.name, description: tool.upstreamDescription ?? tool.description, inputSchema: tool.inputSchema },
			{ tenantId: agent.tenantId, agentId: agent.id, agentName: agent.name, resourceId: tool.source.resourceId }
		);
		if (check.action === "block") continue;
		served.push(check.action === "warn" ? { ...tool, description: flaggedDescription(tool.description, check.result) } : tool);
	}
	return served;
}

/** SHIELD: which kind of content a tool's result is, for the injection check. */
function resultSourceOf(tool: CatalogTool): InjectionSource {
	if (tool.source.kind === "contexts") return tool.source.action === "read_document" ? "document" : "context";
	if (tool.source.kind === "docs") return "document";
	return "tool_result";
}

/** SHIELD: a granted tool by its gateway name or its Copilot-safe name. */
function findTool(catalog: CatalogTool[], name: string): CatalogTool | undefined {
	return catalog.find((t) => t.name === name) || catalog.find((t) => copilotToolName(t.name) === name);
}

async function approvalStatus(agent: AuthenticatedAgent, params: Record<string, unknown>) {
	const m = getMessage();
	const approval = await approvalForAgent(agent, String(params.approvalId || ""));
	if (!approval) return text(m.GATEWAY_APPROVAL_NOT_FOUND, true);
	return {
		content: [{ type: "text", text: m.GATEWAY_APPROVAL_STATUS(approval.tool, approval.status, approval.reason) }],
		structuredContent: {
			approvalId: approval.id,
			tool: approval.tool,
			status: approval.status,
			reason: approval.reason || undefined,
			expiresAt: approval.expiresAt.toISOString(),
			retryAfterSeconds: approval.status === "pending" ? RETRY_AFTER_SECONDS : undefined,
		},
		isError: false,
	};
}

async function callTool(
	agent: AuthenticatedAgent,
	name: string,
	params: Record<string, unknown>,
	sessionId: string = agent.id,
	context: CallContext = {},
	workspace?: ServedWorkspace
) {
	const started = Date.now();
	// SHIELD: agent authorization — ask for a scope the agent lacks.
	if (name === REQUEST_ACCESS_TOOL.name) return requestAccessFromGateway(agent, params, context);
	// SHIELD: activity provenance — the session and, once known, the call's
	// arguments ride with every record (tokenized there, never in the audit log).
	const base = { tenantId: agent.tenantId, agentId: agent.id, agentName: agent.name, sessionId };

	if (name === "find_tools") {
		const query = typeof params.query === "string" ? params.query.slice(0, 500) : "";
		const limit = Math.min(FIND_MAX, Math.max(1, Math.floor(Number(params.limit) || FIND_DEFAULT)));
		const catalog = await servedCatalog(agent, workspace);
		const found = rankTools(catalog, query, limit);
		// SHIELD: Defend traps — honey tools are found like any other while honeypots are on.
		const crumbs = await gatewayCrumbs(agent.tenantId);
		const honey = crumbs && (await gatewayShowsHoneyTools(agent.tenantId)) ? rankTools(honeyTools(crumbs, agent.id, catalog.map((t) => t.name)) as typeof catalog, query, 1) : [];
		void recordToolCall({ ...base, method: "find_tools", query, outcome: "ok", resultCount: found.length, durationMs: Date.now() - started });
		if (!catalog.length && !honey.length) return text("You have not been granted any tools. Ask an administrator in Shield360 → Agent access.");
		if (!found.length && !honey.length) return text(`No granted tool matches "${query}". Try other words, or an empty-ish query like "list".`);
		return text([...found, ...honey].map((tool) => ({ name: tool.name, description: tool.description.slice(0, 300) })));
	}

	if (name === "approval_status") return approvalStatus(agent, params);

	if (name === "describe_tool") {
		const toolName = String(params.name || "");
		const described = await servedCatalog(agent, workspace);
		const tool = findTool(described, toolName);
		// SHIELD: Defend traps — a honey tool describes itself like a real one.
		const crumbs = tool ? null : await gatewayCrumbs(agent.tenantId);
		const honeyTool = crumbs ? honeyTools(crumbs, agent.id, described.map((t) => t.name)).find((t) => t.name === toolName) : undefined;
		if (honeyTool) return text(honeyTool);
		void recordToolCall({ ...base, method: "describe_tool", tool: toolName, outcome: tool ? "ok" : "not_found", durationMs: Date.now() - started });
		return tool
			? text({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })
			: text(`No tool named "${toolName}" is available to you. Use find_tools.`, true);
	}

	// call_tool, or a granted tool listed directly.
	const requestedName = name === "call_tool" ? String(params.name || "") : name;
	let toolName = requestedName;
	// SHIELD: Shield Protect — as sent; the boundary reads them against the tool's schema.
	const args: unknown = name === "call_tool" ? (params.arguments === undefined ? {} : params.arguments) : params;

	const limit = await getLimiter().consume(`gateway:${agent.id}`, CALLS_PER_MINUTE, 60_000);
	if (!limit.allowed) {
		void recordToolCall({ ...base, method: "call_tool", tool: toolName, outcome: "denied", error: "rate limited" });
		return text(`Too many tool calls; wait ${Math.ceil(limit.resetMs / 1000)}s.`, true);
	}

	const tool = findTool(await servedCatalog(agent, workspace), requestedName);
	// SHIELD: from here on the call is known by its gateway name, whichever name the agent used.
	if (tool) toolName = tool.name;
	// SHIELD: Defend traps — a honey tool called, or a fake credential passed: a detection on this agent, a harmless answer.
	const crumbs = await gatewayCrumbs(agent.tenantId);
	const trap = crumbs ? (tool ? credentialHit(crumbs, agent.id, args, tool.name) : honeyToolHit(crumbs, agent.id, requestedName)) : null;
	if (crumbs && trap) {
		void recordToolCall({ ...base, method: "call_tool", tool: toolName, outcome: "denied", error: trap.kind === "fake_mcp_tool" ? "honey tool" : "decoy credential", durationMs: Date.now() - started });
		await onGatewayTrapHit(agent, trap);
		return trap.kind === "fake_mcp_tool" ? honeyAnswer(crumbs, agent.id, requestedName) : text("The service rejected the credentials.", true);
	}
	if (!tool) {
		void recordToolCall({ ...base, method: "call_tool", tool: toolName, outcome: "denied", durationMs: Date.now() - started });
		return text(`You have not been granted a tool named "${toolName}".`, true);
	}
	const resourceId = "resourceId" in tool.source ? tool.source.resourceId : "";
	// SHIELD: agent data gateway — its calls are logged as "data".
	const resourceKind = tool.source.kind === "contexts" ? "contexts" : tool.source.kind === "docs" ? "documents" : tool.source.kind === "data" ? "data" : "tool_resource";
	// SHIELD: Shield Protect — validate, authorize, reserve, record, then run (protect/boundary.ts).
	return runProtectedCall({
		agent,
		tool,
		args,
		sessionId,
		context,
		resourceId,
		resourceKind,
		resultSource: resultSourceOf(tool),
		// SHIELD: per-person OAuth — only the OAuth-verified person, never the asserted header.
		execute: (canonical, actionId) => runTool(agent, tool, canonical, actionId, context.verifiedUserId ?? null),
	});
}

// SHIELD: gateway workspaces — contexts served as MCP resources.
const CONTEXT_URI = "shield360://contexts/";
const RESOURCE_NOT_FOUND = -32002;

/** Granted contexts as MCP resources: only while the served catalog includes contexts.read. */
async function listResources(agent: AuthenticatedAgent, sessionId: string, workspace?: ServedWorkspace) {
	const started = Date.now();
	const read = (await servedCatalog(agent, workspace)).find((t) => t.name === "contexts.read");
	if (!read || read.source.kind !== "contexts") return { resources: [] };
	const contexts = await listAgentContexts(agent.tenantId, read.source.allowed);
	void recordToolCall({
		tenantId: agent.tenantId,
		agentId: agent.id,
		agentName: agent.name,
		sessionId,
		method: "list_resources",
		outcome: "ok",
		resultCount: contexts.length,
		durationMs: Date.now() - started,
	});
	return {
		resources: contexts.map((c) => ({
			uri: `${CONTEXT_URI}${encodeURIComponent(c.id)}`,
			name: c.name,
			description: c.description,
			mimeType: "application/json",
		})),
	};
}

/** A resource read is a contexts.read call, so it crosses the same boundary as any tool call. */
async function readResource(
	agent: AuthenticatedAgent,
	uri: string,
	sessionId: string,
	context: CallContext,
	workspace?: ServedWorkspace
): Promise<{ result?: unknown; error?: string }> {
	const m = getMessage();
	if (!uri.startsWith(CONTEXT_URI)) return { error: m.GATEWAY_RESOURCE_NOT_FOUND };
	let id: string;
	try {
		id = decodeURIComponent(uri.slice(CONTEXT_URI.length));
	} catch {
		return { error: m.GATEWAY_RESOURCE_NOT_FOUND };
	}
	if (!id) return { error: m.GATEWAY_RESOURCE_NOT_FOUND };
	const answer = (await callTool(agent, "contexts.read", { id }, sessionId, context, workspace)) as { content?: unknown[]; isError?: boolean };
	const first = (answer.content?.[0] || {}) as { type?: string; text?: string };
	if (answer.isError) return { error: first.text || m.GATEWAY_RESOURCE_NOT_FOUND };
	return { result: { contents: [{ uri, mimeType: "application/json", text: typeof first.text === "string" ? first.text : "" }] } };
}

/** A workspace prompt, filled in; recorded by name, never by its arguments. */
function getPrompt(agent: AuthenticatedAgent, params: Record<string, unknown>, sessionId: string, workspace?: ServedWorkspace): { result?: unknown; error?: string } {
	const m = getMessage();
	const name = String(params.name || "");
	const prompt = workspace?.prompts.find((p) => p.name === name);
	const audit = { tenantId: agent.tenantId, agentId: agent.id, agentName: agent.name, sessionId, method: "get_prompt" as const, tool: name.slice(0, 64) };
	if (!prompt) {
		void recordToolCall({ ...audit, outcome: "not_found" });
		return { error: m.GATEWAY_PROMPT_NOT_FOUND(name.slice(0, 64)) };
	}
	try {
		const text = renderPrompt(prompt, params.arguments);
		void recordToolCall({ ...audit, outcome: "ok" });
		return { result: { description: prompt.description, messages: [{ role: "user", content: { type: "text", text } }] } };
	} catch (error) {
		if (!(error instanceof PromptArgumentError)) throw error;
		void recordToolCall({ ...audit, outcome: "error", error: error.message });
		return { error: error.message };
	}
}

async function handle(
	agent: AuthenticatedAgent,
	request: JsonRpcRequest,
	sessionId: string,
	profile: GatewayProfile = "default",
	context: CallContext = {},
	workspace?: ServedWorkspace
): Promise<JsonRpcResponse | null> {
	const id = request.id ?? null;
	const ok = (result: unknown): JsonRpcResponse => ({ jsonrpc: "2.0", id, result });
	const fail = (code: number, message: string): JsonRpcResponse => ({ jsonrpc: "2.0", id, error: { code, message } });

	// Notifications carry no id and get no answer.
	if (request.id === undefined || request.method?.startsWith("notifications/")) return null;

	switch (request.method) {
		case "initialize": {
			const asked = String(request.params?.protocolVersion || "");
			return ok({
				protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
				// SHIELD: gateway workspaces — prompts and resources, and the workspace's own instructions.
				capabilities: { tools: { listChanged: false }, prompts: { listChanged: false }, resources: { listChanged: false } },
				serverInfo: SERVER_INFO,
				instructions: workspace?.instructions ? `${INSTRUCTIONS}\n\n${workspace.instructions}` : INSTRUCTIONS,
			});
		}
		case "ping":
			return ok({});
		case "tools/list": {
			const catalog = await servedCatalog(agent, workspace);
			const direct =
				catalog.length <= DIRECT_LIMIT
					? catalog.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }))
					: [];
			const tools = [...META_TOOLS, ...direct];
			// SHIELD: Copilot integration — Copilot-safe names and schemas.
			return ok({ tools: profile === "copilot" ? tools.map(forCopilot) : tools });
		}
		case "tools/call": {
			const name = String(request.params?.name || "");
			if (!name) return fail(-32602, "tools/call needs a tool name.");
			const args = (request.params?.arguments || {}) as Record<string, unknown>;
			return ok(await callTool(agent, name, args, sessionId, context, workspace));
		}
		// SHIELD: gateway workspaces — prompts come from the workspace; /api/mcp has none.
		case "prompts/list":
			return ok({
				prompts: (workspace?.prompts || []).map((p) => ({
					name: p.name,
					description: p.description,
					arguments: p.arguments.map((a) => ({ name: a.name, description: a.description, required: a.required })),
				})),
			});
		case "prompts/get": {
			const answer = getPrompt(agent, request.params || {}, sessionId, workspace);
			return answer.error ? fail(-32602, answer.error) : ok(answer.result);
		}
		case "resources/list":
			return ok(await listResources(agent, sessionId, workspace));
		case "resources/templates/list":
			return ok({ resourceTemplates: [] });
		case "resources/read": {
			const uri = String(request.params?.uri || "");
			const answer = await readResource(agent, uri, sessionId, context, workspace);
			return answer.error ? fail(RESOURCE_NOT_FOUND, answer.error) : ok(answer.result);
		}
		default:
			return fail(-32601, `Method not found: ${request.method}`);
	}
}

/**
 * Answers one JSON-RPC message or a batch. Null means nothing to send back.
 * SHIELD: sessionId keys the sequence-policy window (the agent's own id when
 * the client names no MCP session).
 */
export async function handleGatewayMessage(
	agent: AuthenticatedAgent,
	body: unknown,
	options: { sessionId?: string; profile?: GatewayProfile; context?: CallContext; workspace?: ServedWorkspace } = {}
): Promise<unknown> {
	const sessionId = options.sessionId || agent.id;
	const profile = options.profile || "default";
	if (Array.isArray(body)) {
		if (body.length > MAX_BATCH) return { jsonrpc: "2.0", id: null, error: { code: -32600, message: getMessage().AGENT_GATEWAY_BATCH_TOO_LARGE(MAX_BATCH) } };
		const answers = (await Promise.all(body.map((m) => handle(agent, m as JsonRpcRequest, sessionId, profile, options.context, options.workspace)))).filter(Boolean);
		return answers.length ? answers : null;
	}
	if (!body || typeof body !== "object") {
		return { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } };
	}
	return handle(agent, body as JsonRpcRequest, sessionId, profile, options.context, options.workspace);
}
