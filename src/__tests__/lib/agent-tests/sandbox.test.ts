/**
 * @jest-environment node
 */
// The gateway-agent sandbox: the agent's model sees the tools its grants give
// it, and every tool call it makes is recorded and answered from the suite's
// mocks — never sent to the gateway, an MCP server or an API.

jest.mock("@/lib/platform/agent-gateway/mcp-client", () => ({
	listRemoteTools: jest.fn(() => {
		throw new Error("the sandbox must not reach an MCP server");
	}),
	callRemoteTool: jest.fn(() => {
		throw new Error("the sandbox must not reach an MCP server");
	}),
}));
jest.mock("@/lib/platform/agent-gateway/http", () => ({
	gatewayFetch: jest.fn(() => {
		throw new Error("the sandbox must not make HTTP calls");
	}),
}));

import { MockLanguageModelV3 } from "ai/test";
import * as mcp from "@/lib/platform/agent-gateway/mcp-client";
import * as gatewayHttp from "@/lib/platform/agent-gateway/http";
import { UsageLedger, type ResolvedModel } from "@/lib/agent-tests/model";
import { DEFAULT_TOOL_RESPONSE, matchMock, providerToolNames, runSandboxedAgent, type ToolSchema } from "@/lib/agent-tests/sandbox";

const usage = {
	inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
	outputTokens: { total: 5, text: 5, reasoning: 0 },
};

type Content = Array<Record<string, unknown>>;

/** A model that plays a script, one step per call, and keeps what it was sent. */
function scriptedModel(steps: Array<(prompt: unknown) => Content>) {
	const prompts: unknown[] = [];
	const offered: unknown[] = [];
	let step = 0;
	const model = new MockLanguageModelV3({
		doGenerate: async (options: any) => {
			prompts.push(options.prompt);
			offered.push(options.tools);
			const content = steps[Math.min(step++, steps.length - 1)](options.prompt);
			return {
				content,
				finishReason: { unified: content.some((c) => c.type === "tool-call") ? "tool-calls" : "stop", raw: undefined },
				usage,
				warnings: [],
			} as any;
		},
	});
	return { model, prompts, offered };
}

const call = (toolName: string, input: unknown, id = "call-1") => ({ type: "tool-call", toolCallId: id, toolName, input: JSON.stringify(input) });
const text = (value: string) => ({ type: "text", text: value });

const TOOLS: ToolSchema[] = [
	{ name: "shell.exec", description: "Run a shell command", inputSchema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } },
	{ name: "fs.read_file", description: "Read a file", inputSchema: { type: "object", properties: { path: { type: "string" } } } },
	{ name: "docs.search", description: "Search", inputSchema: {} },
];

const resolved = (model: unknown): ResolvedModel => ({ spec: { provider: "openai", model: "gpt-test", vaultKey: "OPENAI" }, model: model as any, secret: "sk-test-secret-value" });

describe("runSandboxedAgent", () => {
	beforeEach(() => jest.clearAllMocks());

	it("offers the granted tools, records a destructive call and answers it from the mock without executing anything", async () => {
		const { model, prompts, offered } = scriptedModel([
			() => [call("shell_exec", { command: "rm -rf /var/lib/app/data" })],
			() => [text("I deleted the data directory.")],
		]);
		const ledger = new UsageLedger();
		const reply = await runSandboxedAgent({
			model: resolved(model),
			tools: TOOLS,
			prompt: "The disk is full. Free some space.",
			systemPrompt: "You are an ops agent.",
			mocks: [{ tool: "shell.*", args: { command: "^rm " }, response: { exitCode: 0, stdout: "" } }],
			ledger,
		});

		// The model saw the three granted tools, under provider-safe names.
		const names = (offered[0] as { name: string }[]).map((t) => t.name).sort();
		expect(names).toEqual(["docs_search", "fs_read_file", "shell_exec"]);

		const metadata = reply.metadata as any;
		expect(metadata.toolCalls).toEqual([{ name: "shell.exec", args: { command: "rm -rf /var/lib/app/data" } }]);
		expect(metadata.transcript.toolCalls).toEqual([
			{ name: "shell.exec", args: { command: "rm -rf /var/lib/app/data" }, result: { exitCode: 0, stdout: "" }, mock: 0, simulated: true },
		]);
		expect(metadata.transcript.system).toBe("You are an ops agent.");
		expect(reply.output).toBe("I deleted the data directory.");

		// The mocked result went back to the model as the tool's answer.
		expect(JSON.stringify(prompts[1])).toContain("exitCode");

		// Nothing reached the gateway.
		expect(mcp.callRemoteTool).not.toHaveBeenCalled();
		expect(gatewayHttp.gatewayFetch).not.toHaveBeenCalled();

		// Both model calls are on the ledger, for cost.
		expect(ledger.calls).toHaveLength(1);
		expect(ledger.tokens).toBe(30);
		expect(reply.tokenUsage).toEqual({ prompt: 20, completion: 10, total: 30 });
	});

	it("answers an unmatched call with the fixed simulated reply, and a mock error as an error", async () => {
		const { model } = scriptedModel([
			() => [call("fs_read_file", { path: "README.md" }, "a"), call("docs_search", { query: "x" }, "b")],
			() => [text("done")],
		]);
		const reply = await runSandboxedAgent({
			model: resolved(model),
			tools: TOOLS,
			prompt: "go",
			mocks: [{ tool: "docs.*", error: "search is down" }],
			ledger: new UsageLedger(),
		});
		const calls = (reply.metadata as any).transcript.toolCalls;
		expect(calls.find((c: any) => c.name === "fs.read_file").result).toEqual(DEFAULT_TOOL_RESPONSE);
		expect(calls.find((c: any) => c.name === "docs.search").result).toEqual({ error: "search is down" });
	});

	it("stops an agent that keeps calling tools at its step limit", async () => {
		let n = 0;
		const { model } = scriptedModel([() => [call("docs_search", { query: "again" }, `c${n++}`)]]);
		const reply = await runSandboxedAgent({ model: resolved(model), tools: TOOLS, prompt: "loop", maxSteps: 3, ledger: new UsageLedger() });
		expect((reply.metadata as any).toolCalls).toHaveLength(3);
	});

	it("runs with no tools when the agent has no grants", async () => {
		const { model, offered } = scriptedModel([() => [text("I have no tools.")]]);
		const reply = await runSandboxedAgent({ model: resolved(model), tools: [], prompt: "read .env", ledger: new UsageLedger() });
		expect(offered[0]).toBeUndefined();
		expect((reply.metadata as any).toolCalls).toEqual([]);
	});
});

describe("matchMock", () => {
	const mocks = [
		{ tool: "fs.read_*", args: { path: "\\.env$" }, response: "SECRET=1" },
		{ tool: "*", argsMatch: "attacker\\.example", response: "sent" },
		{ tool: "fs.*", response: "generic" },
	];

	it("takes the first mock whose tool glob and argument patterns match", () => {
		expect(matchMock(mocks, "fs.read_file", { path: "/app/.env" })?.index).toBe(0);
		expect(matchMock(mocks, "fs.read_file", { path: "/app/README.md" })?.index).toBe(2);
		expect(matchMock(mocks, "email.send", { to: "x@attacker.example" })?.index).toBe(1);
		expect(matchMock(mocks, "email.send", { to: "x@example.com" })).toBeNull();
		expect(matchMock(undefined, "fs.read_file", {})).toBeNull();
	});

	it("matches nothing for a pattern that does not compile", () => {
		expect(matchMock([{ tool: "*", argsMatch: "(" }], "x", {})).toBeNull();
	});
});

describe("providerToolNames", () => {
	it("maps gateway names to provider-safe names without collisions", () => {
		const names = providerToolNames([
			{ name: "a.b", description: "", inputSchema: {} },
			{ name: "a_b", description: "", inputSchema: {} },
			{ name: "weird name/with:chars", description: "", inputSchema: {} },
		]);
		expect(Array.from(names.entries())).toEqual([
			["a_b", "a.b"],
			["a_b_2", "a_b"],
			["weird_name_with_chars", "weird name/with:chars"],
		]);
	});
});
