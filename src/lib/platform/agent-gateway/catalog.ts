import prisma from "@/lib/prisma";
import { documentSources } from "@/lib/platform/connectors/documents/source";
import { activeGrants } from "./grants";
import { catalogOf } from "./resources";
import type { ApiTool } from "./openapi";
import type { RemoteToolAnnotations } from "./mcp-client";
// SHIELD: agent data gateway.
import { DATA_TOOLS, type DataToolAction } from "@/lib/platform/data-gateway/mcp";
import { hasDataAccess } from "@/lib/platform/data-gateway/store";
// SHIELD: agent authorization.
import { elevatedTools } from "@/lib/platform/agent-authorization/gateway";

// The tools one agent may use, built from its grants each time it asks — so a
// grant revoked a moment ago is gone on the very next call, on every pod.

export type CatalogTool = {
	/** As the agent sees it: "<resource slug>.<tool>". */
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
	/** SHIELD: the description as the service wrote it, for prompt-injection checks. */
	upstreamDescription?: string;
	source:
		// SHIELD: agent authorization — the tool's MCP annotations, when its server gave them (actions.ts).
		| { kind: "mcp"; resourceId: string; remoteName: string; annotations?: RemoteToolAnnotations }
		| { kind: "api"; resourceId: string; http: ApiTool["http"]; annotations?: RemoteToolAnnotations }
		| { kind: "docs"; resourceId: string; action: "search" | "list_folder" | "read"; scopes: string[] }
		| { kind: "contexts"; action: "search" | "read" | "read_document"; allowed: Set<string> | "*" }
		// SHIELD: agent data gateway — present while the agent holds an enabled data authorization.
		| { kind: "data"; action: DataToolAction };
};

const DOC_TOOLS: { name: string; action: "search" | "list_folder" | "read"; description: string; inputSchema: Record<string, unknown> }[] = [
	{
		name: "search",
		action: "search",
		description: "Search documents by name and content. Returns file names and ids; read one with the matching read tool.",
		inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
	},
	{
		name: "list_folder",
		action: "list_folder",
		description: "List a folder's files and subfolders. With no folderId, lists the folders you may read.",
		inputSchema: { type: "object", properties: { folderId: { type: "string" } } },
	},
	{
		name: "read",
		action: "read",
		description: "Read a document's text by its id (from search or list_folder). PDF, Word, Google Docs/Sheets/Slides and text files.",
		inputSchema: { type: "object", properties: { fileId: { type: "string" } }, required: ["fileId"] },
	},
];

/** A tool prefix from a connector's name, unique within this catalog. */
function docPrefix(name: string, taken: Set<string>): string {
	const base =
		name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "_")
			.replace(/^_+|_+$/g, "")
			.replace(/^[^a-z]+/, "")
			.slice(0, 28) || "docs";
	let prefix = base;
	for (let n = 2; taken.has(prefix); n++) prefix = `${base}_${n}`;
	taken.add(prefix);
	return prefix;
}

const CONTEXT_TOOLS: { name: string; action: "search" | "read" | "read_document"; description: string; inputSchema: Record<string, unknown> }[] = [
	{
		name: "contexts.search",
		action: "search",
		description:
			"Search the organization's contexts — procedures, policies and reference material written for AI agents. Returns names and ids; read one with contexts.read.",
		inputSchema: {
			type: "object",
			properties: { query: { type: "string", description: "Words to look for in names, descriptions and tags. Empty lists all." } },
		},
	},
	{
		name: "contexts.read",
		action: "read",
		description: "Read one context's content by its id (from contexts.search). Lists any documents linked to it.",
		inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
	},
	{
		name: "contexts.read_document",
		action: "read_document",
		description: "Read a document linked to a context, by the context id and the document's fileId (from contexts.read).",
		inputSchema: {
			type: "object",
			properties: { contextId: { type: "string" }, fileId: { type: "string" } },
			required: ["contextId", "fileId"],
		},
	},
];

export async function agentCatalog(tenantId: string, agentId: string): Promise<CatalogTool[]> {
	const grants = await activeGrants(tenantId, agentId);
	const tools: CatalogTool[] = [];

	const resourceGrants = grants.filter((g) => g.resourceKind === "tool_resource");
	if (resourceGrants.length) {
		const resources = await prisma.toolResource.findMany({
			where: { databaseConfigId: tenantId, enabled: true, id: { in: resourceGrants.map((g) => g.resourceId) } },
		});
		// SHIELD: agent authorization — tools an approved elevation adds to a grant that names its tools, until it lapses.
		const elevated = resourceGrants.some((g) => !g.allTools) ? await elevatedTools(tenantId, agentId) : new Map<string, string[]>();
		for (const resource of resources) {
			const grant = resourceGrants.find((g) => g.resourceId === resource.id)!;
			// SHIELD: Shield Protect — every tool only when the grant says so; a grant naming no tool allows none.
			const allowedTools = grant.allTools ? null : new Set([...grant.tools, ...(elevated.get(resource.id) ?? [])]);
			for (const entry of catalogOf(resource)) {
				if (allowedTools && !allowedTools.has(entry.name)) continue;
				const base = {
					name: `${resource.slug}.${entry.name}`,
					description: entry.description ? `${entry.description} (via ${resource.name})` : `Via ${resource.name}.`,
					inputSchema: entry.inputSchema || { type: "object" },
					upstreamDescription: entry.description || "",
				};
				const annotations = entry.annotations ? { annotations: entry.annotations } : {};
				if (entry.http) {
					tools.push({ ...base, source: { kind: "api", resourceId: resource.id, http: entry.http, ...annotations } });
				} else {
					tools.push({ ...base, source: { kind: "mcp", resourceId: resource.id, remoteName: entry.name, ...annotations } });
				}
			}
		}
	}

	const docGrants = grants.filter((g) => g.resourceKind === "documents");
	if (docGrants.length) {
		const taken = new Set(tools.map((t) => t.name.split(".")[0]));
		taken.add("contexts");
		const sources = await documentSources(tenantId, docGrants.map((g) => g.resourceId));
		for (const source of sources) {
			const grant = docGrants.find((g) => g.resourceId === source.id)!;
			const prefix = docPrefix(source.name, taken);
			for (const tool of DOC_TOOLS) {
				tools.push({
					name: `${prefix}.${tool.name}`,
					description: `${tool.description} (${source.name})`,
					inputSchema: tool.inputSchema,
					source: { kind: "docs", resourceId: source.id, action: tool.action, scopes: grant.scopes },
				});
			}
		}
	}

	const contextGrants = grants.filter((g) => g.resourceKind === "contexts");
	if (contextGrants.length) {
		const allowed: Set<string> | "*" = contextGrants.some((g) => g.resourceId === "*")
			? "*"
			: new Set(contextGrants.map((g) => g.resourceId));
		for (const tool of CONTEXT_TOOLS) {
			tools.push({
				name: tool.name,
				description: tool.description,
				inputSchema: tool.inputSchema,
				source: { kind: "contexts", action: tool.action, allowed },
			});
		}
	}

	// SHIELD: agent data gateway — the data authorization is the grant.
	if (await hasDataAccess(tenantId, agentId)) {
		for (const tool of DATA_TOOLS) {
			tools.push({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema, source: { kind: "data", action: tool.action } });
		}
	}

	return tools;
}
