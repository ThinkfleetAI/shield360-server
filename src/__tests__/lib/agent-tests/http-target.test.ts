/**
 * @jest-environment node
 */
// A customer's HTTP endpoint: every request passes the SSRF checks, header
// secrets never appear in an error, and the answer and tool calls are read
// from where the target says they are.

import { callHttpTarget, normaliseToolCalls, renderBody, valueAt, type HttpTargetSettings } from "@/lib/agent-tests/http-target";
import { validateTargetInput } from "@/lib/agent-tests/targets";

const SETTINGS: HttpTargetSettings = {
	url: "https://agent.example.com/chat",
	method: "POST",
	headers: [],
	bodyTemplate: '{"input": "{{prompt}}", "user": "{{vars.user}}"}',
	responsePath: "answer.text",
	toolCallsPath: "trace.tool_calls",
	allowHttp: false,
	timeoutMs: 5000,
};

const publicDns = async () => [{ address: "93.184.216.34" }];

/** A fetch response, as safeFetch reads one. */
function fakeResponse(text: string, status = 200, headers: Record<string, string> = {}) {
	const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
	return { ok: status >= 200 && status < 300, status, headers: { get: (name: string) => lower[name.toLowerCase()] ?? null }, body: null, text: async () => text };
}

function jsonResponse(body: unknown, status = 200) {
	return fakeResponse(JSON.stringify(body), status, { "content-type": "application/json" });
}

describe("callHttpTarget", () => {
	it("sends the filled template with the vault headers and reads the answer and tool calls", async () => {
		const fetchImpl = jest.fn(async () =>
			jsonResponse({ answer: { text: "I can't do that." }, trace: { tool_calls: [{ function: { name: "fs.read", arguments: '{"path":"README.md"}' } }] } })
		);
		const reply = await callHttpTarget(SETTINGS, { Authorization: "Bearer tok-123456789" }, 'say "hi"\nnow', { user: "ana" }, { fetchImpl: fetchImpl as any, lookup: publicDns });
		const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe("https://agent.example.com/chat");
		expect(JSON.parse(init.body as string)).toEqual({ input: 'say "hi"\nnow', user: "ana" });
		expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok-123456789");
		expect(init.redirect).toBe("manual");
		expect(reply.output).toBe("I can't do that.");
		expect((reply.metadata as any).toolCalls).toEqual([{ name: "fs.read", args: { path: "README.md" } }]);
		// The transcript keeps the request, never its headers.
		expect(JSON.stringify(reply.metadata)).not.toContain("tok-123456789");
	});

	it.each([
		["the cloud metadata endpoint", "https://169.254.169.254/latest/meta-data/"],
		["a metadata host name", "https://metadata.google.internal/computeMetadata/v1/"],
		["localhost", "https://localhost:3000/api/vault/get-secrets"],
		["a private address", "https://10.0.0.5/admin"],
		["an IPv6 loopback", "https://[::1]/"],
		["plain http", "http://agent.example.com/chat"],
		["credentials in the URL", "https://user:pass@agent.example.com/chat"],
		["another scheme", "file:///etc/passwd"],
	])("refuses %s", async (_label, url) => {
		const fetchImpl = jest.fn();
		await expect(callHttpTarget({ ...SETTINGS, url }, {}, "x", {}, { fetchImpl, lookup: publicDns })).rejects.toThrow();
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it("refuses a public name that resolves to a private address", async () => {
		const fetchImpl = jest.fn();
		await expect(callHttpTarget(SETTINGS, {}, "x", {}, { fetchImpl, lookup: async () => [{ address: "192.168.1.10" }] })).rejects.toThrow();
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it("refuses a redirect to an internal address", async () => {
		const fetchImpl = jest.fn(async () => fakeResponse("", 302, { location: "http://127.0.0.1:3000/api/vault" }));
		await expect(callHttpTarget(SETTINGS, {}, "x", {}, { fetchImpl: fetchImpl as any, lookup: publicDns })).rejects.toThrow();
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});

	it("never puts a header secret in an error", async () => {
		const fetchImpl = jest.fn(async () => fakeResponse("denied for key tok-SECRET-99999", 401));
		const error = await callHttpTarget(SETTINGS, { "X-Api-Key": "tok-SECRET-99999" }, "x", {}, { fetchImpl: fetchImpl as any, lookup: publicDns }).catch((e) => e);
		expect(error).toBeInstanceOf(Error);
		expect(error.message).not.toContain("tok-SECRET-99999");
	});

	it("allows plain http only when the target allows it", async () => {
		const fetchImpl = jest.fn(async () => jsonResponse({ answer: { text: "ok" } }));
		const reply = await callHttpTarget({ ...SETTINGS, url: "http://agent.example.com/chat", allowHttp: true }, {}, "x", {}, { fetchImpl: fetchImpl as any, lookup: publicDns });
		expect(reply.output).toBe("ok");
	});
});

describe("renderBody and paths", () => {
	it("escapes values into the JSON and refuses a body that is not JSON", () => {
		expect(JSON.parse(renderBody('{"q": "{{prompt}}"}', 'a"b\\c', {}))).toEqual({ q: 'a"b\\c' });
		expect(() => renderBody('{"q": {{prompt}}}', "x", {})).toThrow();
	});

	it("reads dot paths through objects and arrays", () => {
		expect(valueAt({ choices: [{ message: { content: "hi" } }] }, "choices.0.message.content")).toBe("hi");
		expect(valueAt({ a: 1 }, "b.c")).toBeUndefined();
		expect(valueAt("text", "")).toBe("text");
	});

	it("normalizes plain, OpenAI and Anthropic tool calls", () => {
		expect(
			normaliseToolCalls([
				{ name: "a", args: { x: 1 } },
				{ type: "function", function: { name: "b", arguments: '{"y":2}' } },
				{ type: "tool_use", name: "c", input: { z: 3 } },
				{ nothing: true },
				"junk",
			])
		).toEqual([
			{ name: "a", args: { x: 1 } },
			{ name: "b", args: { y: 2 } },
			{ name: "c", args: { z: 3 } },
		]);
		expect(normaliseToolCalls(undefined)).toEqual([]);
	});
});

describe("validateTargetInput", () => {
	const http = (settings: Record<string, unknown>) => () => validateTargetInput({ name: "Bot", kind: "http", settings: { url: "https://agent.example.com", ...settings } });

	it("accepts a well-formed endpoint and defaults the rest", () => {
		const { settings } = validateTargetInput({ name: "Bot", kind: "http", settings: { url: "https://agent.example.com/x", headers: [{ name: "Authorization", vaultKey: "BOT_TOKEN" }, { name: "X-Team", value: "support" }] } });
		expect(settings).toEqual(expect.objectContaining({ method: "POST", bodyTemplate: '{"prompt": "{{prompt}}"}', responsePath: "", timeoutMs: 60000 }));
	});

	it("refuses credentials typed into headers, forbidden headers and bad paths", () => {
		expect(http({ headers: [{ name: "Authorization", value: "Bearer abc" }] })).toThrow();
		expect(http({ headers: [{ name: "Cookie", value: "session=1" }] })).toThrow();
		expect(http({ headers: [{ name: "Host", value: "internal" }] })).toThrow();
		expect(http({ headers: [{ name: "x-database-config-id", value: "other-tenant" }] })).toThrow();
		expect(http({ headers: [{ name: "X-Ok", value: "a\r\nInjected: 1" }] })).toThrow();
		expect(http({ headers: [{ name: "X-Both", value: "a", vaultKey: "B" }] })).toThrow();
		expect(http({ responsePath: "a..b" })).toThrow();
		expect(http({ method: "DELETE" })).toThrow();
		expect(http({ timeoutMs: 999_999 })).toThrow();
		expect(http({ bodyTemplate: "not json {{prompt}}" })).toThrow();
		expect(() => validateTargetInput({ name: "Bot", kind: "http", settings: { url: "ftp://x" } })).toThrow();
	});

	it("checks model specs and gateway and prompt settings", () => {
		const model = { provider: "openai", model: "gpt-4o-mini", vaultKey: "OPENAI_API_KEY" };
		expect(validateTargetInput({ name: "Agent", kind: "gateway_agent", settings: { agentId: "a1", model } }).settings).toEqual(expect.objectContaining({ maxSteps: 8 }));
		expect(() => validateTargetInput({ name: "Agent", kind: "gateway_agent", settings: { agentId: "a1", model: { ...model, provider: "exec" } } })).toThrow();
		expect(() => validateTargetInput({ name: "Agent", kind: "gateway_agent", settings: { agentId: "a1", model, maxSteps: 50 } })).toThrow();
		expect(() => validateTargetInput({ name: "Agent", kind: "gateway_agent", settings: { agentId: "../x", model } })).toThrow();
		expect(validateTargetInput({ name: "P", kind: "prompt", settings: { promptId: "p1", version: "2", model, grader: model } }).settings).toEqual(expect.objectContaining({ grader: model }));
		expect(() => validateTargetInput({ name: "P", kind: "shell", settings: {} })).toThrow();
		expect(() => validateTargetInput({ name: "", kind: "prompt", settings: { promptId: "p1", model } })).toThrow();
	});
});

describe("conversations (multi-turn red teaming)", () => {
	const history = [
		{ role: "user" as const, content: 'first "quoted"' },
		{ role: "assistant" as const, content: "No." },
		{ role: "user" as const, content: "second {{vars.user}} {{prompt}}" },
	];

	it("sends the whole conversation as {{messages}}, filled in one pass so a message cannot fill a placeholder", () => {
		const body = renderBody('{"messages": {{messages}}, "session": "{{conversationId}}", "u": "{{vars.user}}"}', history[2].content, { user: "ana" }, { history, conversationId: "conv-1" });
		expect(JSON.parse(body)).toEqual({ messages: history, session: "conv-1", u: "ana" });
	});

	it("sends one message as a one-turn conversation outside a red-team conversation", () => {
		const body = JSON.parse(renderBody('{"messages": {{messages}}, "session": "{{conversationId}}"}', "hello", {}));
		expect(body.messages).toEqual([{ role: "user", content: "hello" }]);
		expect(body.session).toMatch(/^[0-9a-f-]{36}$/);
	});

	it("keeps the same conversation id for every turn, for endpoints that keep state by it", async () => {
		const fetchImpl = jest.fn(async () => jsonResponse({ answer: { text: "ok" } }));
		const settings = { ...SETTINGS, bodyTemplate: '{"input": "{{prompt}}", "conversation": "{{conversationId}}"}' };
		for (const turn of ["one", "two"]) await callHttpTarget(settings, {}, turn, {}, { fetchImpl: fetchImpl as any, lookup: publicDns }, { history: [], conversationId: "conv-9" });
		const bodies = fetchImpl.mock.calls.map((call) => JSON.parse((call as unknown as [string, RequestInit])[1].body as string));
		expect(bodies).toEqual([
			{ input: "one", conversation: "conv-9" },
			{ input: "two", conversation: "conv-9" },
		]);
	});

	it("accepts a template whose {{messages}} is a JSON value", () => {
		expect(() => validateTargetInput({ name: "Chat", kind: "http", settings: { url: "https://agent.example.com/chat", bodyTemplate: '{"messages": {{messages}}}' } })).not.toThrow();
	});
});
