import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { AgentGatewayError } from "./identity";

// SHIELD: gateway workspaces.
//
// A workspace is a curated MCP endpoint, /api/mcp/w/<slug>: an administrator
// picks the tools a team or task needs, writes instructions for the agents
// that connect, and adds prompt templates. It is a filter, never a grant: a
// connecting agent sees only tools that are both granted to it and picked
// here, and every call still crosses the same authorization and Protect
// boundary as on /api/mcp.

export type WorkspacePromptArgument = { name: string; description: string; required: boolean };
export type WorkspacePrompt = { name: string; description: string; arguments: WorkspacePromptArgument[]; template: string };

/** What the gateway needs to serve a workspace. */
export type ServedWorkspace = {
	id: string;
	slug: string;
	name: string;
	instructions: string;
	tools: string[];
	prompts: WorkspacePrompt[];
};

export type PublicWorkspace = ServedWorkspace & {
	description: string;
	allAgents: boolean;
	agentIds: string[];
	enabled: boolean;
	createdAt: Date;
	updatedAt: Date;
};

type WorkspaceRow = {
	id: string;
	slug: string;
	name: string;
	description: string;
	instructions: string;
	tools: string[];
	allAgents: boolean;
	agentIds: string[];
	prompts: unknown;
	enabled: boolean;
	createdAt: Date;
	updatedAt: Date;
};

export const WORKSPACE_SLUG = /^[a-z][a-z0-9-]{0,47}$/;
/** "*", "<prefix>.*" or "<prefix>.<tool>". */
const TOOL_PATTERN = /^(\*|[a-z][a-z0-9_-]{0,47}\.(\*|[A-Za-z0-9_.:-]{1,128}))$/;
const PROMPT_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const ARG_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const PLACEHOLDER = /\{\{\s*([A-Za-z][A-Za-z0-9_]{0,63})\s*\}\}/g;

export const MAX_TOOL_PATTERNS = 200;
export const MAX_AGENTS = 500;
export const MAX_PROMPTS = 50;
export const MAX_PROMPT_ARGUMENTS = 20;
export const MAX_TEMPLATE_CHARS = 20_000;
export const MAX_INSTRUCTIONS_CHARS = 4_000;
export const MAX_ARGUMENT_VALUE_CHARS = 10_000;

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : undefined);

function slugify(name: string): string {
	return name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.replace(/^[^a-z]+/, "")
		.slice(0, 48);
}

/** Does a tool's gateway name fall within the workspace's patterns? */
export function toolInWorkspace(toolName: string, patterns: string[]): boolean {
	for (const pattern of patterns) {
		if (pattern === "*" || pattern === toolName) return true;
		if (pattern.endsWith(".*") && toolName.startsWith(pattern.slice(0, -1))) return true;
	}
	return false;
}

function readStringList(value: unknown, max: number, label: string): string[] {
	if (!Array.isArray(value)) throw new AgentGatewayError(getMessage().GATEWAY_WORKSPACE_LIST_INVALID(label));
	const items = [...new Set(value.map((v) => (typeof v === "string" ? v.trim() : "")).filter(Boolean))];
	if (items.length > max) throw new AgentGatewayError(getMessage().GATEWAY_WORKSPACE_LIST_TOO_LONG(label, max));
	return items;
}

function readToolPatterns(value: unknown): string[] {
	const patterns = readStringList(value, MAX_TOOL_PATTERNS, "tools");
	const bad = patterns.find((p) => !TOOL_PATTERN.test(p));
	if (bad) throw new AgentGatewayError(getMessage().GATEWAY_WORKSPACE_TOOL_PATTERN_INVALID(bad.slice(0, 80)));
	return patterns;
}

/** The placeholders a template uses, in order of first use. */
export function templatePlaceholders(template: string): string[] {
	return [...new Set([...template.matchAll(PLACEHOLDER)].map((m) => m[1]))];
}

export function readPrompts(value: unknown): WorkspacePrompt[] {
	const m = getMessage();
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value)) throw new AgentGatewayError(m.GATEWAY_WORKSPACE_LIST_INVALID("prompts"));
	if (value.length > MAX_PROMPTS) throw new AgentGatewayError(m.GATEWAY_WORKSPACE_LIST_TOO_LONG("prompts", MAX_PROMPTS));
	const names = new Set<string>();
	return value.map((raw) => {
		const input = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
		const name = str(input.name, 64) || "";
		if (!PROMPT_NAME.test(name)) throw new AgentGatewayError(m.GATEWAY_WORKSPACE_PROMPT_NAME_INVALID(name.slice(0, 64)));
		if (names.has(name)) throw new AgentGatewayError(m.GATEWAY_WORKSPACE_PROMPT_DUPLICATE(name));
		names.add(name);
		const template = typeof input.template === "string" ? input.template : "";
		if (!template.trim()) throw new AgentGatewayError(m.GATEWAY_WORKSPACE_PROMPT_EMPTY(name));
		if (template.length > MAX_TEMPLATE_CHARS) throw new AgentGatewayError(m.GATEWAY_WORKSPACE_PROMPT_TOO_LONG(name, MAX_TEMPLATE_CHARS));
		const rawArgs = Array.isArray(input.arguments) ? input.arguments : [];
		if (rawArgs.length > MAX_PROMPT_ARGUMENTS) throw new AgentGatewayError(m.GATEWAY_WORKSPACE_LIST_TOO_LONG(`${name} arguments`, MAX_PROMPT_ARGUMENTS));
		const declared = new Map<string, WorkspacePromptArgument>();
		for (const a of rawArgs) {
			const arg = (a && typeof a === "object" ? a : {}) as Record<string, unknown>;
			const argName = str(arg.name, 64) || "";
			if (!ARG_NAME.test(argName)) throw new AgentGatewayError(m.GATEWAY_WORKSPACE_ARGUMENT_NAME_INVALID(name, argName.slice(0, 64)));
			declared.set(argName, { name: argName, description: str(arg.description, 500) || "", required: arg.required !== false });
		}
		// Every placeholder is an argument; one the admin did not declare is a required one.
		for (const placeholder of templatePlaceholders(template)) {
			if (!declared.has(placeholder)) declared.set(placeholder, { name: placeholder, description: "", required: true });
		}
		if (declared.size > MAX_PROMPT_ARGUMENTS) throw new AgentGatewayError(m.GATEWAY_WORKSPACE_LIST_TOO_LONG(`${name} arguments`, MAX_PROMPT_ARGUMENTS));
		return { name, description: str(input.description, 500) || "", arguments: [...declared.values()], template };
	});
}

/** Prompts as stored; a row that no longer parses serves none rather than failing the endpoint. */
function storedPrompts(value: unknown): WorkspacePrompt[] {
	try {
		return readPrompts(value);
	} catch {
		return [];
	}
}

export class PromptArgumentError extends Error {}

/**
 * A prompt's text with its arguments filled in. Values are inserted as text,
 * once: a value that itself contains "{{x}}" is not expanded again.
 */
export function renderPrompt(prompt: WorkspacePrompt, args: unknown): string {
	const m = getMessage();
	const given = (args && typeof args === "object" && !Array.isArray(args) ? args : {}) as Record<string, unknown>;
	const values = new Map<string, string>();
	for (const arg of prompt.arguments) {
		const value = given[arg.name];
		if (value === undefined || value === null || value === "") {
			if (arg.required) throw new PromptArgumentError(m.GATEWAY_PROMPT_ARGUMENT_MISSING(arg.name));
			values.set(arg.name, "");
			continue;
		}
		if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
			throw new PromptArgumentError(m.GATEWAY_PROMPT_ARGUMENT_NOT_TEXT(arg.name));
		}
		const text = String(value);
		if (text.length > MAX_ARGUMENT_VALUE_CHARS) throw new PromptArgumentError(m.GATEWAY_PROMPT_ARGUMENT_TOO_LONG(arg.name, MAX_ARGUMENT_VALUE_CHARS));
		values.set(arg.name, text);
	}
	return prompt.template.replace(PLACEHOLDER, (_, name: string) => values.get(name) ?? "");
}

function toPublic(row: WorkspaceRow): PublicWorkspace {
	return {
		id: row.id,
		slug: row.slug,
		name: row.name,
		description: row.description,
		instructions: row.instructions,
		tools: row.tools,
		allAgents: row.allAgents,
		agentIds: row.agentIds,
		prompts: storedPrompts(row.prompts),
		enabled: row.enabled,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
	};
}

/** Agent ids from the form, kept only if they are this tenant's agents. */
async function tenantAgentIds(tenantId: string, value: unknown): Promise<string[]> {
	const ids = readStringList(value, MAX_AGENTS, "agents");
	if (!ids.length) return [];
	const found = await prisma.agentIdentity.findMany({ where: { databaseConfigId: tenantId, id: { in: ids } }, select: { id: true } });
	if (found.length !== ids.length) throw new AgentGatewayError(getMessage().GATEWAY_WORKSPACE_AGENT_UNKNOWN);
	return ids;
}

export async function listWorkspaces(tenantId: string): Promise<PublicWorkspace[]> {
	const rows = await prisma.gatewayWorkspace.findMany({ where: { databaseConfigId: tenantId }, orderBy: { name: "asc" } });
	return rows.map(toPublic);
}

function uniqueSlug(error: unknown): never {
	if ((error as { code?: string }).code === "P2002") throw new AgentGatewayError(getMessage().GATEWAY_WORKSPACE_SLUG_TAKEN, 409);
	throw error;
}

export async function createWorkspace(tenantId: string, userId: string, input: Record<string, unknown>): Promise<PublicWorkspace> {
	const m = getMessage();
	const name = str(input.name, 100);
	if (!name) throw new AgentGatewayError(m.GATEWAY_WORKSPACE_NAME_REQUIRED);
	const slug = str(input.slug, 48)?.toLowerCase() || slugify(name);
	if (!WORKSPACE_SLUG.test(slug)) throw new AgentGatewayError(m.GATEWAY_WORKSPACE_SLUG_INVALID);
	const data = {
		databaseConfigId: tenantId,
		name,
		slug,
		description: str(input.description, 500) || "",
		instructions: str(input.instructions, MAX_INSTRUCTIONS_CHARS) || "",
		tools: readToolPatterns(input.tools ?? []),
		allAgents: input.allAgents === true,
		agentIds: await tenantAgentIds(tenantId, input.agentIds ?? []),
		prompts: readPrompts(input.prompts) as object,
		enabled: input.enabled !== false,
		createdByUserId: userId,
	};
	try {
		return toPublic(await prisma.gatewayWorkspace.create({ data }));
	} catch (error) {
		uniqueSlug(error);
	}
}

export async function updateWorkspace(tenantId: string, id: string, input: Record<string, unknown>): Promise<PublicWorkspace> {
	const m = getMessage();
	const existing = await prisma.gatewayWorkspace.findFirst({ where: { id, databaseConfigId: tenantId } });
	if (!existing) throw new AgentGatewayError(m.GATEWAY_WORKSPACE_NOT_FOUND, 404);
	const data: Record<string, unknown> = {};
	if (input.name !== undefined) {
		const name = str(input.name, 100);
		if (!name) throw new AgentGatewayError(m.GATEWAY_WORKSPACE_NAME_REQUIRED);
		data.name = name;
	}
	if (input.slug !== undefined) {
		const slug = str(input.slug, 48)?.toLowerCase() || "";
		if (!WORKSPACE_SLUG.test(slug)) throw new AgentGatewayError(m.GATEWAY_WORKSPACE_SLUG_INVALID);
		data.slug = slug;
	}
	if (typeof input.description === "string") data.description = input.description.trim().slice(0, 500);
	if (typeof input.instructions === "string") data.instructions = input.instructions.trim().slice(0, MAX_INSTRUCTIONS_CHARS);
	if (input.tools !== undefined) data.tools = readToolPatterns(input.tools);
	if (typeof input.allAgents === "boolean") data.allAgents = input.allAgents;
	if (input.agentIds !== undefined) data.agentIds = await tenantAgentIds(tenantId, input.agentIds);
	if (input.prompts !== undefined) data.prompts = readPrompts(input.prompts) as object;
	if (typeof input.enabled === "boolean") data.enabled = input.enabled;
	try {
		return toPublic(await prisma.gatewayWorkspace.update({ where: { id: existing.id }, data }));
	} catch (error) {
		uniqueSlug(error);
	}
}

export async function deleteWorkspace(tenantId: string, id: string): Promise<boolean> {
	const { count } = await prisma.gatewayWorkspace.deleteMany({ where: { id, databaseConfigId: tenantId } });
	return count > 0;
}

/**
 * The workspace an agent connects to by slug, or null when there is none it
 * may use: unknown, disabled, another tenant's, or not open to this agent.
 * The caller answers all of these alike, so a slug's existence is not told.
 */
export async function workspaceForAgent(tenantId: string, agentId: string, slug: string): Promise<ServedWorkspace | null> {
	if (!WORKSPACE_SLUG.test(slug)) return null;
	const row = await prisma.gatewayWorkspace.findFirst({ where: { databaseConfigId: tenantId, slug, enabled: true } });
	if (!row) return null;
	if (!row.allAgents && !row.agentIds.includes(agentId)) return null;
	return { id: row.id, slug: row.slug, name: row.name, instructions: row.instructions, tools: row.tools, prompts: storedPrompts(row.prompts) };
}
