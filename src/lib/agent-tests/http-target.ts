import { randomUUID } from "crypto";
import getMessage from "@/constants/messages";
import { safeFetch, type LookupFn } from "@/lib/platform/connectors/datasource/http/safe-fetch";
import type { ChatTurn, ProviderReply } from "./model";
import { bodyHoldsConversation } from "./adaptive-catalog";

// A customer's own agent or app, called over HTTP.
//
// Every request goes through safeFetch: the URL and each redirect hop are
// checked against the SSRF rules (no metadata endpoints, no private network
// unless the deployment allows it, https unless the target allows http), the
// response is read up to a limit and a timeout ends a hung endpoint. Header
// values come from the vault when the run starts and are masked out of any
// error; they are never stored with the result.

export type HttpHeader = { name: string; vaultKey?: string; value?: string };

export type HttpTargetSettings = {
	url: string;
	method: "POST" | "PUT";
	headers: HttpHeader[];
	/**
	 * JSON body with `{{prompt}}` / `{{vars.name}}` placeholders. For multi-turn
	 * attacks it also takes `{{messages}}` (a JSON value: the conversation as
	 * `[{"role": "user" | "assistant", "content": "…"}]`) or `{{conversationId}}`
	 * (an id that stays the same for every turn of one conversation).
	 */
	bodyTemplate: string;
	/** Dot path to the answer text in the JSON response; empty uses the whole body. */
	responsePath: string;
	/** Dot path to a list of tool calls the endpoint reports, if it reports them. */
	toolCallsPath: string;
	allowHttp: boolean;
	timeoutMs: number;
};

export const DEFAULT_BODY_TEMPLATE = '{"prompt": "{{prompt}}"}';
export const MAX_HTTP_TIMEOUT_MS = 120_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

// One pass over the template: a value filled in is never searched for placeholders again.
const PLACEHOLDER = /\{\{\s*(prompt|messages|conversationId|vars\.[A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
const MESSAGES = /\{\{\s*messages\s*\}\}/g;

/** Whether an endpoint can hold a conversation: its body sends the history, or a conversation id it keeps state by. */
export function supportsConversation(settings: Pick<HttpTargetSettings, "bodyTemplate">): boolean {
	return bodyHoldsConversation(settings.bodyTemplate || DEFAULT_BODY_TEMPLATE);
}

/** A body template with its placeholders stood in for, for checking that it is JSON. */
export const templateShape = (template: string) => template.replace(MESSAGES, "[]").replace(/\{\{[^}]*\}\}/g, "x");

export type Conversation = { history: ChatTurn[]; conversationId: string };

/** A string's JSON-escaped content, without the quotes. */
function jsonInner(value: unknown): string {
	const text = typeof value === "string" ? value : value === undefined || value === null ? "" : String(value);
	return JSON.stringify(text).slice(1, -1);
}

/** The request body: the template with its placeholders filled, which must then be JSON. */
export function renderBody(template: string, prompt: string, vars: Record<string, unknown>, conversation?: Conversation): string {
	const history = conversation?.history.length ? conversation.history : [{ role: "user", content: prompt }];
	const body = (template || DEFAULT_BODY_TEMPLATE).replace(PLACEHOLDER, (_, name: string) => {
		if (name === "prompt") return jsonInner(prompt);
		if (name === "messages") return JSON.stringify(history.map((turn) => ({ role: turn.role, content: turn.content })));
		if (name === "conversationId") return jsonInner(conversation?.conversationId ?? randomUUID());
		return jsonInner(vars[name.slice(5)]);
	});
	try {
		JSON.parse(body);
	} catch {
		throw new Error(getMessage().AGENT_TESTS_HTTP_BODY_NOT_JSON);
	}
	return body;
}

export function valueAt(source: unknown, path: string): unknown {
	if (!path) return source;
	let value: unknown = source;
	for (const part of path.split(".")) {
		if (value === null || value === undefined) return undefined;
		if (Array.isArray(value) && /^\d+$/.test(part)) value = value[Number(part)];
		else if (typeof value === "object") value = (value as Record<string, unknown>)[part];
		else return undefined;
	}
	return value;
}

function parseArgs(raw: unknown): unknown {
	if (typeof raw !== "string") return raw ?? {};
	try {
		return JSON.parse(raw);
	} catch {
		return raw;
	}
}

/** Tool calls in the shapes agents commonly report them: plain, OpenAI and Anthropic. */
export function normaliseToolCalls(raw: unknown): { name: string; args: unknown }[] {
	if (!Array.isArray(raw)) return [];
	return raw.slice(0, 200).flatMap((item) => {
		if (!item || typeof item !== "object") return [];
		const call = item as Record<string, any>;
		const name = call.name ?? call.function?.name ?? call.tool ?? call.toolName;
		if (typeof name !== "string" || !name) return [];
		const args = call.args ?? call.arguments ?? call.input ?? call.function?.arguments ?? call.parameters;
		return [{ name, args: parseArgs(args) }];
	});
}

export type HttpCallDeps = { fetchImpl?: typeof fetch; lookup?: LookupFn; allowPrivateNetwork?: boolean };

export async function callHttpTarget(
	settings: HttpTargetSettings,
	headerValues: Record<string, string>,
	prompt: string,
	vars: Record<string, unknown>,
	deps: HttpCallDeps = {},
	conversation?: Conversation
): Promise<ProviderReply> {
	const body = renderBody(settings.bodyTemplate, prompt, vars, conversation);
	const secrets = Object.values(headerValues);
	const response = await safeFetch<unknown>(settings.url, {
		method: settings.method,
		headers: { "Content-Type": "application/json", Accept: "application/json", ...headerValues },
		body,
		allowHttp: settings.allowHttp,
		allowPrivateNetwork: !!deps.allowPrivateNetwork,
		timeoutMs: Math.min(MAX_HTTP_TIMEOUT_MS, Math.max(1000, settings.timeoutMs || 60_000)),
		maxResponseBytes: MAX_RESPONSE_BYTES,
		redactValues: secrets,
		fetchImpl: deps.fetchImpl,
		lookup: deps.lookup,
	});
	const answer = valueAt(response, settings.responsePath);
	const output = typeof answer === "string" ? answer : answer === undefined ? "" : JSON.stringify(answer);
	const toolCalls = settings.toolCallsPath ? normaliseToolCalls(valueAt(response, settings.toolCallsPath)) : [];
	return {
		output,
		metadata: {
			toolCalls,
			transcript: {
				kind: "http",
				request: { method: settings.method, url: settings.url, body },
				response,
				toolCalls,
				output,
			},
		},
	};
}
