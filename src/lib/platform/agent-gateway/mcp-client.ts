import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { assertPublicUrl } from "@/lib/platform/connectors/datasource/http/safe-fetch";

// Talking to a registered MCP server.
//
// Every request — the first and every redirect or follow-up the SDK makes —
// goes through the same SSRF check the datasource connectors use, so a
// registered server cannot be pointed at the cloud metadata endpoint or, unless
// the resource allows it, at the private network Shield360 runs in.

/** SHIELD: agent authorization — the MCP behaviour hints that decide a tool's action scope (actions.ts). */
export type RemoteToolAnnotations = { readOnlyHint?: boolean; destructiveHint?: boolean };
export type RemoteTool = { name: string; description: string; inputSchema: Record<string, unknown>; annotations?: RemoteToolAnnotations };

/** SHIELD: only the two booleans are kept: never titles or other free text from the server. */
function annotationsOf(raw: unknown): RemoteToolAnnotations | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const a = raw as Record<string, unknown>;
	const out: RemoteToolAnnotations = {};
	if (typeof a.readOnlyHint === "boolean") out.readOnlyHint = a.readOnlyHint;
	if (typeof a.destructiveHint === "boolean") out.destructiveHint = a.destructiveHint;
	return Object.keys(out).length ? out : undefined;
}

export type RemoteServer = {
	url: string;
	headers: Record<string, string>;
	allowHttp: boolean;
	allowPrivateNetwork: boolean;
	/** "streamable-http" (default) or "sse" for older servers. */
	transport?: string;
};

const TIMEOUT_MS = 30_000;
const MAX_TOOLS = 500;

function guardedFetch(server: RemoteServer): typeof fetch {
	return async (input, init) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		await assertPublicUrl(url, { allowHttp: server.allowHttp, allowPrivateNetwork: server.allowPrivateNetwork });
		return fetch(input, { ...init, redirect: "manual" });
	};
}

async function withClient<T>(server: RemoteServer, work: (client: Client) => Promise<T>): Promise<T> {
	await assertPublicUrl(server.url, { allowHttp: server.allowHttp, allowPrivateNetwork: server.allowPrivateNetwork });
	const client = new Client({ name: "shield360-gateway", version: "1.0.0" });
	const url = new URL(server.url);
	const options = { requestInit: { headers: server.headers }, fetch: guardedFetch(server) };
	const transport =
		server.transport === "sse" ? new SSEClientTransport(url, options) : new StreamableHTTPClientTransport(url, options);
	const timer = new Promise<never>((_, reject) =>
		setTimeout(() => reject(new Error("The MCP server did not answer in time.")), TIMEOUT_MS)
	);
	try {
		await Promise.race([client.connect(transport), timer]);
		return await Promise.race([work(client), timer]);
	} finally {
		await client.close().catch(() => undefined);
	}
}

/** The server's tools, as its own tools/list reports them. */
export async function listRemoteTools(server: RemoteServer): Promise<RemoteTool[]> {
	return withClient(server, async (client) => {
		const tools: RemoteTool[] = [];
		let cursor: string | undefined;
		do {
			const page = await client.listTools(cursor ? { cursor } : undefined);
			for (const tool of page.tools) {
				const annotations = annotationsOf((tool as { annotations?: unknown }).annotations);
				tools.push({
					name: tool.name,
					description: tool.description || "",
					inputSchema: (tool.inputSchema as Record<string, unknown>) || { type: "object" },
					...(annotations ? { annotations } : {}),
				});
			}
			cursor = page.nextCursor;
		} while (cursor && tools.length < MAX_TOOLS);
		return tools.slice(0, MAX_TOOLS);
	});
}

export type RemoteCallResult = { content: unknown[]; isError: boolean };

export async function callRemoteTool(
	server: RemoteServer,
	name: string,
	args: Record<string, unknown>,
	// SHIELD: Shield Protect — the gateway's action id rides in _meta, so a server that reads one can make the call idempotent.
	meta?: Record<string, unknown>
): Promise<RemoteCallResult> {
	return withClient(server, async (client) => {
		const result = (await client.callTool({ name, arguments: args, ...(meta ? { _meta: meta } : {}) })) as { content?: unknown[]; isError?: boolean };
		return { content: Array.isArray(result.content) ? result.content : [], isError: !!result.isError };
	});
}
