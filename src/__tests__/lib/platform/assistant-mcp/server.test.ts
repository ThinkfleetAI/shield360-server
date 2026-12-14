/**
 * @jest-environment node
 *
 * SHIELD: Shield360 MCP server — the JSON-RPC protocol: initialize, ping,
 * tools/list, tools/call; protocol errors for what is not a call; and, per
 * call, the rate limit, the permission check and the audit, in that order,
 * with failures that never pass on a driver's words.
 */
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { handleAssistantMessage, MAX_BATCH, PROTOCOL_VERSIONS, toolList, type ServerContext } from "@/lib/platform/assistant-mcp/server";
import { ASSISTANT_TOOLS } from "@/lib/platform/assistant-mcp/tools";
import { MAX_RESULT_CHARS, ToolError } from "@/lib/platform/assistant-mcp/args";
import * as messages from "@/constants/messages/en";

const SCOPE = { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", userId: "user_a", canManage: false };

function context(over: Partial<ServerContext["hooks"]> = {}): ServerContext & { audits: any[] } {
	const audits: any[] = [];
	return {
		request: new Request("https://app.example/api/assistant/mcp", { method: "POST" }),
		scope: SCOPE,
		now: new Date("2026-11-10T12:00:00Z"),
		audits,
		hooks: {
			authorize: jest.fn(async () => null),
			limit: jest.fn(async () => null),
			audit: jest.fn(async (entry) => {
				audits.push(entry);
			}),
			...over,
		},
	};
}

const call = (name: string, args?: unknown, id: number | string = 1) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, ...(args === undefined ? {} : { arguments: args }) } });

describe("protocol", () => {
	it("initializes with the version asked for when supported, else the newest", async () => {
		const ctx = context();
		const a: any = await handleAssistantMessage(ctx, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } });
		expect(a.result.protocolVersion).toBe("2025-03-26");
		expect(a.result.capabilities).toEqual({ tools: { listChanged: false } });
		expect(a.result.serverInfo.name).toBe("shield360");
		const b: any = await handleAssistantMessage(ctx, { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } });
		expect(b.result.protocolVersion).toBe(PROTOCOL_VERSIONS[0]);
	});

	it("lists every tool as read-only with an object schema", async () => {
		const a: any = await handleAssistantMessage(context(), { jsonrpc: "2.0", id: 1, method: "tools/list" });
		expect(a.result.tools).toHaveLength(ASSISTANT_TOOLS.length);
		expect(ASSISTANT_TOOLS.length).toBeGreaterThanOrEqual(8);
		expect(ASSISTANT_TOOLS.length).toBeLessThanOrEqual(12);
		for (const tool of toolList()) {
			expect(tool.annotations.readOnlyHint).toBe(true);
			expect(tool.annotations.destructiveHint).toBe(false);
			expect(tool.inputSchema).toMatchObject({ type: "object" });
			expect(tool.name).toMatch(/^[a-z_]{3,40}$/);
		}
		expect(new Set(toolList().map((t) => t.name)).size).toBe(ASSISTANT_TOOLS.length);
	});

	it("answers ping and empty resource and prompt lists", async () => {
		expect(await handleAssistantMessage(context(), { jsonrpc: "2.0", id: "p", method: "ping" })).toEqual({ jsonrpc: "2.0", id: "p", result: {} });
		expect(((await handleAssistantMessage(context(), { jsonrpc: "2.0", id: 1, method: "resources/list" })) as any).result.resources).toEqual([]);
	});

	it("acknowledges notifications and client responses without an answer", async () => {
		expect(await handleAssistantMessage(context(), { jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
		expect(await handleAssistantMessage(context(), { jsonrpc: "2.0", id: 4, result: {} })).toBeNull();
	});

	it("refuses an unknown method with -32601", async () => {
		const a: any = await handleAssistantMessage(context(), { jsonrpc: "2.0", id: 1, method: "tools/delete_everything" });
		expect(a.error.code).toBe(-32601);
	});

	it.each([
		["a string", "hello"],
		["a number", 42],
		["no jsonrpc", { id: 1, method: "tools/list" }],
		["a non-string method", { jsonrpc: "2.0", id: 1, method: 5 }],
		["an object id", { jsonrpc: "2.0", id: { x: 1 }, method: "ping" }],
		["an empty batch", []],
	])("refuses %s with -32600", async (_label, body) => {
		const a: any = await handleAssistantMessage(context(), body);
		expect(a.error.code).toBe(-32600);
	});

	it("answers a batch in order and refuses one that is too large, whole", async () => {
		const ctx = context();
		const answers: any = await handleAssistantMessage(ctx, [
			{ jsonrpc: "2.0", id: 1, method: "ping" },
			{ jsonrpc: "2.0", method: "notifications/initialized" },
			{ jsonrpc: "2.0", id: 2, method: "tools/list" },
		]);
		expect(answers.map((a: any) => a.id)).toEqual([1, 2]);
		const big: any = await handleAssistantMessage(ctx, Array.from({ length: MAX_BATCH + 1 }, (_, i) => call("list_services", {}, i)));
		expect(big.error.code).toBe(-32600);
		expect(ctx.hooks.limit).not.toHaveBeenCalled();
	});
});

describe("tools/call", () => {
	const fake = (run: (...a: any[]) => Promise<unknown>) => {
		const tool = ASSISTANT_TOOLS.find((t) => t.name === "list_services")!;
		return jest.spyOn(tool, "run").mockImplementation(run as any);
	};
	afterEach(() => jest.restoreAllMocks());

	it("refuses an unknown tool and non-object arguments with -32602, before any limit or check", async () => {
		const ctx = context();
		expect(((await handleAssistantMessage(ctx, call("drop_table"))) as any).error.code).toBe(-32602);
		expect(((await handleAssistantMessage(ctx, call("list_services", ["x"]))) as any).error.code).toBe(-32602);
		expect(((await handleAssistantMessage(ctx, call("list_services", "x"))) as any).error.code).toBe(-32602);
		expect(((await handleAssistantMessage(ctx, call("__proto__"))) as any).error.code).toBe(-32602);
		expect(ctx.hooks.limit).not.toHaveBeenCalled();
		expect(ctx.hooks.authorize).not.toHaveBeenCalled();
	});

	it("answers a rate-limited call as a tool error, without checking or running it", async () => {
		const run = fake(async () => ({}));
		const ctx = context({ limit: jest.fn(async () => messages.ASSISTANT_MCP_RATE_LIMITED(30)) });
		const a: any = await handleAssistantMessage(ctx, call("list_services", {}));
		expect(a.result.isError).toBe(true);
		expect(a.result.content[0].text).toContain("30 seconds");
		expect(ctx.hooks.authorize).not.toHaveBeenCalled();
		expect(run).not.toHaveBeenCalled();
		expect(ctx.audits[0]).toMatchObject({ tool: "list_services", outcome: "denied", reason: "rate_limited" });
	});

	it("answers a refused call with the screen's own refusal and never runs it", async () => {
		const run = fake(async () => ({}));
		const ctx = context({ authorize: jest.fn(async () => "Your role does not allow this: view logs. Ask an administrator.") });
		const a: any = await handleAssistantMessage(ctx, call("list_services", {}));
		expect(a.result).toEqual({ content: [{ type: "text", text: expect.stringContaining("Your role does not allow this") }], isError: true });
		expect(run).not.toHaveBeenCalled();
		expect(ctx.audits[0]).toMatchObject({ outcome: "denied", reason: "permission" });
	});

	it("runs an allowed call in the caller's scope and audits argument names, never values", async () => {
		const run = fake(async (ctx: any, args: any) => ({ tenant: ctx.scope.databaseConfigId, got: args.search }));
		const ctx = context();
		const a: any = await handleAssistantMessage(ctx, call("list_services", { search: "password=hunter2", range: "1h" }));
		expect(a.result.isError).toBe(false);
		expect(JSON.parse(a.result.content[0].text)).toEqual({ tenant: "cfg_a", got: "password=hunter2" });
		expect(run).toHaveBeenCalledTimes(1);
		expect(ctx.audits).toHaveLength(1);
		expect(ctx.audits[0]).toMatchObject({ tool: "list_services", outcome: "success", argKeys: ["search", "range"], truncated: false });
		expect(JSON.stringify(ctx.audits)).not.toContain("hunter2");
	});

	it("passes a tool's own input error on, so the assistant can correct itself", async () => {
		fake(async () => {
			throw new ToolError("The argument \"range\" is not valid: one of 15m, 1h");
		});
		const a: any = await handleAssistantMessage(context(), call("list_services", { range: "1y" }));
		expect(a.result.isError).toBe(true);
		expect(a.result.content[0].text).toContain("range");
	});

	it("never passes a read failure's own text on", async () => {
		fake(async () => {
			throw new Error("Code: 60. DB::Exception: Table tenant_secret_db.otel_traces at clickhouse-internal:9000 doesn't exist");
		});
		const ctx = context();
		const a: any = await handleAssistantMessage(ctx, call("list_services", {}));
		expect(a.result.isError).toBe(true);
		expect(a.result.content[0].text).toBe(messages.ASSISTANT_MCP_READ_FAILED);
		expect(JSON.stringify(a)).not.toMatch(/clickhouse-internal|tenant_secret_db/);
		expect(ctx.audits[0]).toMatchObject({ outcome: "failed", reason: "read" });
	});

	it("cuts an answer that is too large and says so", async () => {
		fake(async () => ({ rows: Array.from({ length: 5000 }, (_, i) => ({ i, pad: "x".repeat(50) })) }));
		const ctx = context();
		const a: any = await handleAssistantMessage(ctx, call("list_services", {}));
		const text = a.result.content[0].text as string;
		expect(text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS + 200);
		expect(text).toContain(messages.ASSISTANT_MCP_TRUNCATED);
		expect(ctx.audits[0]).toMatchObject({ outcome: "success", truncated: true });
	});

	it("checks, limits and audits each call of a batch on its own", async () => {
		fake(async () => ({ ok: true }));
		let allowed = 2;
		const ctx = context({ limit: jest.fn(async () => (allowed-- > 0 ? null : "limited")) });
		const answers: any = await handleAssistantMessage(ctx, [call("list_services", {}, 1), call("list_services", {}, 2), call("list_services", {}, 3)]);
		expect(answers.map((a: any) => a.result.isError)).toEqual([false, false, true]);
		expect(ctx.hooks.authorize).toHaveBeenCalledTimes(2);
		expect(ctx.audits.map((a) => a.outcome)).toEqual(["success", "success", "denied"]);
	});
});
