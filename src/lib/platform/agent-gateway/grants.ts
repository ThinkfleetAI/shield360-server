import prisma from "@/lib/prisma";
import { documentSource } from "@/lib/platform/connectors/documents/source";
import getMessage from "@/constants/messages";
import { AgentGatewayError } from "./identity";

// Grants: what an agent may use. Nothing is allowed that is not granted.
//
//   tool_resource / <resource id>   an MCP service: the tools named, or every tool when said so (allTools)
//   documents / <connector id>      a document connector, narrowed to folders
//   contexts / <context id>         one context
//   contexts / *                    every active context

export const GRANT_KINDS = ["tool_resource", "documents", "contexts"] as const;
export type GrantKind = (typeof GRANT_KINDS)[number];

export type PublicGrant = {
	id: string;
	resourceKind: GrantKind;
	resourceId: string;
	tools: string[];
	/** SHIELD: Shield Protect — every tool of the service, said explicitly; an empty tool list without it allows none. */
	allTools: boolean;
	/** Document sources: the folders allowed. Empty means everything the connection sees. */
	scopes: string[];
	scopeLabels: Record<string, string>;
	expiresAt: Date | null;
	createdAt: Date;
};

function labelsOf(raw: unknown): Record<string, string> {
	return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, string>) : {};
}

export async function listGrants(tenantId: string, agentId: string): Promise<PublicGrant[]> {
	const rows = await prisma.agentGrant.findMany({
		where: { databaseConfigId: tenantId, agentId },
		orderBy: { createdAt: "asc" },
	});
	return rows.map((row) => ({
		id: row.id,
		resourceKind: row.resourceKind as GrantKind,
		resourceId: row.resourceId,
		tools: row.tools,
		allTools: row.allTools,
		scopes: row.scopes,
		scopeLabels: labelsOf(row.scopeLabels),
		expiresAt: row.expiresAt,
		createdAt: row.createdAt,
	}));
}

/** Grants (or re-grants, replacing the tool list and expiry) one resource. */
export async function grant(
	tenantId: string,
	userId: string,
	agentId: string,
	input: { resourceKind?: unknown; resourceId?: unknown; tools?: unknown; allTools?: unknown; scopes?: unknown; scopeLabels?: unknown; expiresAt?: unknown }
): Promise<PublicGrant> {
	const agent = await prisma.agentIdentity.findFirst({ where: { id: agentId, databaseConfigId: tenantId } });
	if (!agent) throw new AgentGatewayError("Agent not found.", 404);
	const kind = GRANT_KINDS.find((k) => k === input.resourceKind);
	if (!kind) throw new AgentGatewayError("Choose what to grant.");
	const resourceId = typeof input.resourceId === "string" ? input.resourceId.trim() : "";
	if (!resourceId) throw new AgentGatewayError("Choose what to grant.");
	if (kind === "tool_resource") {
		// The resource must be this tenant's: a grant must never reach across.
		const resource = await prisma.toolResource.findFirst({ where: { id: resourceId, databaseConfigId: tenantId } });
		if (!resource) throw new AgentGatewayError("That MCP service does not exist here.", 404);
	}
	if (kind === "documents" && !(await documentSource(tenantId, resourceId))) {
		// Only a connector of this tenant's own project and environment.
		throw new AgentGatewayError("That document source does not exist here.", 404);
	}
	const tools = Array.isArray(input.tools)
		? Array.from(new Set(input.tools.filter((t): t is string => typeof t === "string" && !!t.trim()).map((t) => t.trim()))).slice(0, 500)
		: [];
	// SHIELD: Shield Protect — "every tool" is said, never implied by an empty list.
	const allTools = kind !== "tool_resource" || input.allTools === true;
	if (kind === "tool_resource" && !allTools && !tools.length) throw new AgentGatewayError(getMessage().AGENT_ACCESS_GRANT_TOOLS_REQUIRED);
	const scopes = Array.isArray(input.scopes)
		? Array.from(new Set(input.scopes.filter((t): t is string => typeof t === "string" && !!t.trim()).map((t) => t.trim().slice(0, 500)))).slice(0, 100)
		: [];
	const givenLabels = labelsOf(input.scopeLabels);
	const scopeLabels: Record<string, string> = {};
	for (const id of scopes) if (typeof givenLabels[id] === "string") scopeLabels[id] = givenLabels[id].slice(0, 200);
	let expiresAt: Date | null = null;
	if (input.expiresAt) {
		const date = new Date(String(input.expiresAt));
		if (Number.isNaN(date.getTime()) || date <= new Date()) throw new AgentGatewayError("The expiry must be in the future.");
		expiresAt = date;
	}
	const row = await prisma.agentGrant.upsert({
		where: { agentId_resourceKind_resourceId: { agentId, resourceKind: kind, resourceId } },
		create: { databaseConfigId: tenantId, agentId, resourceKind: kind, resourceId, tools: allTools ? [] : tools, allTools, scopes, scopeLabels, expiresAt, createdByUserId: userId },
		update: { tools: allTools ? [] : tools, allTools, scopes, scopeLabels, expiresAt },
	});
	return {
		id: row.id,
		resourceKind: kind,
		resourceId,
		tools: row.tools,
		allTools: row.allTools,
		scopes: row.scopes,
		scopeLabels,
		expiresAt: row.expiresAt,
		createdAt: row.createdAt,
	};
}

export async function revokeGrant(tenantId: string, agentId: string, grantId: string): Promise<boolean> {
	const { count } = await prisma.agentGrant.deleteMany({ where: { id: grantId, agentId, databaseConfigId: tenantId } });
	return count > 0;
}

/** The grants in force for an agent right now: unexpired, this tenant only. */
export async function activeGrants(tenantId: string, agentId: string) {
	return prisma.agentGrant.findMany({
		where: {
			databaseConfigId: tenantId,
			agentId,
			OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
		},
	});
}

/** Every grant of one kind in the tenant, with the agent it belongs to. */
export async function tenantGrants(tenantId: string, resourceKind: GrantKind) {
	const rows = await prisma.agentGrant.findMany({
		where: { databaseConfigId: tenantId, resourceKind },
		include: { agent: { select: { id: true, name: true, revokedAt: true } } },
		orderBy: { createdAt: "asc" },
	});
	return rows.map((row) => ({
		id: row.id,
		agentId: row.agentId,
		agentName: row.agent.name,
		agentRevoked: !!row.agent.revokedAt,
		resourceId: row.resourceId,
		scopes: row.scopes,
		scopeLabels: labelsOf(row.scopeLabels),
		expiresAt: row.expiresAt,
		createdAt: row.createdAt,
	}));
}
