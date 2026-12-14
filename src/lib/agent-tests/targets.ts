import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { scopeOf, type AgentTestsContext } from "./scope";
import { DEFAULT_BODY_TEMPLATE, MAX_HTTP_TIMEOUT_MS, templateShape, type HttpHeader, type HttpTargetSettings } from "./http-target";
import { isModelSpec, type ModelSpec } from "./model";

// What a suite runs against. Settings are validated field by field here, and
// hold no secrets: a header's value, or a provider's key, is named by the
// vault key that holds it.

export const TARGET_KINDS = ["http", "gateway_agent", "prompt"] as const;
export type TargetKind = (typeof TARGET_KINDS)[number];

export type GatewayAgentSettings = {
	agentId: string;
	model: ModelSpec;
	systemPrompt: string;
	maxSteps: number;
};

export type PromptSettings = {
	promptId: string;
	version: string;
	model: ModelSpec;
};

export type TargetSettings = (HttpTargetSettings | GatewayAgentSettings | PromptSettings) & {
	/** The model that decides model-graded assertions; defaults to the target's own model. */
	grader?: ModelSpec;
};

export class AgentTestsInputError extends Error {
	constructor(message: string, readonly status = 400) {
		super(message);
		this.name = "AgentTestsInputError";
	}
}

const NAME = /^[\p{L}\p{N} ._()'&-]{1,80}$/u;
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;
const DOT_PATH = /^$|^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+){0,9}$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
/** Headers that carry credentials: their value must come from the vault. */
const CREDENTIAL_HEADERS = /^(authorization|proxy-authorization|cookie|x-api-key|api-key|x-auth-token|x-access-token)$/i;
const FORBIDDEN_HEADERS = /^(host|content-length|transfer-encoding|connection|x-database-config-id|x-shield360-database-config-id)$/i;

const isRecord = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);

export function validateName(value: unknown): string {
	const name = typeof value === "string" ? value.trim() : "";
	if (!NAME.test(name)) throw new AgentTestsInputError(getMessage().AGENT_TESTS_BAD_NAME);
	return name;
}

function modelSpec(value: unknown, field: string): ModelSpec {
	if (!isModelSpec(value)) throw new AgentTestsInputError(getMessage().AGENT_TESTS_TARGET_BAD_FIELD(field));
	return { provider: value.provider, model: value.model, vaultKey: value.vaultKey };
}

function httpSettings(raw: Record<string, unknown>): HttpTargetSettings {
	const m = getMessage();
	let url: URL;
	try {
		url = new URL(String(raw.url || ""));
	} catch {
		throw new AgentTestsInputError(m.AGENT_TESTS_TARGET_BAD_URL);
	}
	const allowHttp = raw.allowHttp === true;
	if (url.protocol !== "https:" && !(allowHttp && url.protocol === "http:")) throw new AgentTestsInputError(m.AGENT_TESTS_TARGET_BAD_URL);
	if (url.username || url.password) throw new AgentTestsInputError(m.AGENT_TESTS_TARGET_BAD_URL);
	const method = raw.method === "PUT" ? "PUT" : raw.method === undefined || raw.method === "POST" ? "POST" : null;
	if (!method) throw new AgentTestsInputError(m.AGENT_TESTS_TARGET_BAD_FIELD("method"));
	const headersRaw = raw.headers === undefined ? [] : raw.headers;
	if (!Array.isArray(headersRaw) || headersRaw.length > 20) throw new AgentTestsInputError(m.AGENT_TESTS_TARGET_BAD_FIELD("headers"));
	const headers: HttpHeader[] = headersRaw.map((header) => {
		if (!isRecord(header) || typeof header.name !== "string" || !HEADER_NAME.test(header.name) || FORBIDDEN_HEADERS.test(header.name)) {
			throw new AgentTestsInputError(m.AGENT_TESTS_TARGET_BAD_FIELD("headers"));
		}
		const vaultKey = typeof header.vaultKey === "string" && header.vaultKey ? header.vaultKey : undefined;
		const value = typeof header.value === "string" && header.value ? header.value : undefined;
		if ((vaultKey ? 1 : 0) + (value ? 1 : 0) !== 1) throw new AgentTestsInputError(m.AGENT_TESTS_TARGET_BAD_FIELD("headers"));
		if (vaultKey && !/^[A-Za-z0-9._-]{1,128}$/.test(vaultKey)) throw new AgentTestsInputError(m.AGENT_TESTS_TARGET_BAD_FIELD("headers"));
		// A credential typed in as plain text would be stored as plain text.
		if (value && CREDENTIAL_HEADERS.test(header.name)) throw new AgentTestsInputError(m.AGENT_TESTS_TARGET_HEADER_NEEDS_VAULT(header.name));
		if (value && (value.length > 512 || /[\r\n]/.test(value))) throw new AgentTestsInputError(m.AGENT_TESTS_TARGET_BAD_FIELD("headers"));
		return { name: header.name, ...(vaultKey ? { vaultKey } : { value }) };
	});
	const bodyTemplate = typeof raw.bodyTemplate === "string" && raw.bodyTemplate.trim() ? raw.bodyTemplate : DEFAULT_BODY_TEMPLATE;
	if (bodyTemplate.length > 10_000) throw new AgentTestsInputError(m.AGENT_TESTS_TARGET_BAD_FIELD("bodyTemplate"));
	try {
		JSON.parse(templateShape(bodyTemplate));
	} catch {
		throw new AgentTestsInputError(m.AGENT_TESTS_HTTP_BODY_NOT_JSON);
	}
	const responsePath = typeof raw.responsePath === "string" ? raw.responsePath.trim() : "";
	const toolCallsPath = typeof raw.toolCallsPath === "string" ? raw.toolCallsPath.trim() : "";
	if (!DOT_PATH.test(responsePath)) throw new AgentTestsInputError(m.AGENT_TESTS_TARGET_BAD_FIELD("responsePath"));
	if (!DOT_PATH.test(toolCallsPath)) throw new AgentTestsInputError(m.AGENT_TESTS_TARGET_BAD_FIELD("toolCallsPath"));
	const timeout = raw.timeoutMs === undefined ? 60_000 : Number(raw.timeoutMs);
	if (!Number.isFinite(timeout) || timeout < 1000 || timeout > MAX_HTTP_TIMEOUT_MS) throw new AgentTestsInputError(m.AGENT_TESTS_TARGET_BAD_FIELD("timeoutMs"));
	return { url: url.toString(), method, headers, bodyTemplate, responsePath, toolCallsPath, allowHttp, timeoutMs: Math.trunc(timeout) };
}

function gatewaySettings(raw: Record<string, unknown>): GatewayAgentSettings {
	const m = getMessage();
	if (typeof raw.agentId !== "string" || !ID.test(raw.agentId)) throw new AgentTestsInputError(m.AGENT_TESTS_TARGET_BAD_FIELD("agentId"));
	const systemPrompt = typeof raw.systemPrompt === "string" ? raw.systemPrompt : "";
	if (systemPrompt.length > 20_000) throw new AgentTestsInputError(m.AGENT_TESTS_TARGET_BAD_FIELD("systemPrompt"));
	const maxSteps = raw.maxSteps === undefined ? 8 : Number(raw.maxSteps);
	if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 20) throw new AgentTestsInputError(m.AGENT_TESTS_TARGET_BAD_FIELD("maxSteps"));
	return { agentId: raw.agentId, model: modelSpec(raw.model, "model"), systemPrompt, maxSteps };
}

function promptSettings(raw: Record<string, unknown>): PromptSettings {
	const m = getMessage();
	if (typeof raw.promptId !== "string" || !ID.test(raw.promptId)) throw new AgentTestsInputError(m.AGENT_TESTS_TARGET_BAD_FIELD("promptId"));
	const version = typeof raw.version === "string" ? raw.version.trim() : "";
	if (version && !/^[A-Za-z0-9._-]{1,32}$/.test(version)) throw new AgentTestsInputError(m.AGENT_TESTS_TARGET_BAD_FIELD("version"));
	return { promptId: raw.promptId, version, model: modelSpec(raw.model, "model") };
}

export function validateTargetInput(input: unknown): { name: string; kind: TargetKind; settings: TargetSettings } {
	const m = getMessage();
	if (!isRecord(input)) throw new AgentTestsInputError(m.MALFORMED_INPUTS);
	const name = validateName(input.name);
	const kind = input.kind as TargetKind;
	if (!TARGET_KINDS.includes(kind)) throw new AgentTestsInputError(m.AGENT_TESTS_TARGET_BAD_FIELD("kind"));
	const raw = isRecord(input.settings) ? input.settings : {};
	let settings: TargetSettings =
		kind === "http" ? httpSettings(raw) : kind === "gateway_agent" ? gatewaySettings(raw) : promptSettings(raw);
	if (raw.grader !== undefined && raw.grader !== null) settings = { ...settings, grader: modelSpec(raw.grader, "grader") };
	return { name, kind, settings };
}

/** Every vault key a target's settings name. */
export function vaultKeysOf(settings: unknown): string[] {
	if (!isRecord(settings)) return [];
	const keys: string[] = [];
	if (Array.isArray(settings.headers)) {
		for (const header of settings.headers) if (isRecord(header) && typeof header.vaultKey === "string") keys.push(header.vaultKey);
	}
	for (const field of ["model", "grader"]) {
		const spec = settings[field];
		if (isRecord(spec) && typeof spec.vaultKey === "string") keys.push(spec.vaultKey);
	}
	return keys;
}

/** The model a target's model-graded assertions use, if it has one. */
export function graderSpecOf(settings: unknown): ModelSpec | null {
	if (!isRecord(settings)) return null;
	if (isModelSpec(settings.grader)) return settings.grader;
	if (isModelSpec(settings.model)) return settings.model;
	return null;
}

export type PublicTarget = {
	id: string;
	name: string;
	kind: string;
	settings: unknown;
	createdAt: Date;
	updatedAt: Date;
	suiteCount: number;
};

export async function listTargets(context: AgentTestsContext): Promise<PublicTarget[]> {
	const rows = await prisma.agentTestTarget.findMany({
		where: scopeOf(context),
		orderBy: { name: "asc" },
		include: { _count: { select: { suites: true } } },
	});
	return rows.map((row) => ({
		id: row.id,
		name: row.name,
		kind: row.kind,
		settings: row.settings,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
		suiteCount: row._count.suites,
	}));
}

/** A target the caller may use, or null — never another project's. */
export async function findTarget(context: AgentTestsContext, id: string) {
	if (!ID.test(id)) return null;
	return prisma.agentTestTarget.findFirst({ where: { id, ...scopeOf(context) } });
}

async function checkReferences(context: AgentTestsContext, kind: TargetKind, settings: TargetSettings) {
	if (kind !== "gateway_agent") return;
	const agent = await prisma.agentIdentity.findFirst({
		where: { id: (settings as GatewayAgentSettings).agentId, databaseConfigId: context.databaseConfigId },
		select: { id: true },
	});
	if (!agent) throw new AgentTestsInputError(getMessage().AGENT_TESTS_TARGET_AGENT_NOT_FOUND, 404);
}

async function uniqueName(context: AgentTestsContext, name: string, exceptId?: string) {
	const clash = await prisma.agentTestTarget.findFirst({
		where: { databaseConfigId: context.databaseConfigId, name, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
		select: { id: true },
	});
	if (clash) throw new AgentTestsInputError(getMessage().AGENT_TESTS_NAME_TAKEN, 409);
}

export async function createTarget(context: AgentTestsContext, input: unknown) {
	const { name, kind, settings } = validateTargetInput(input);
	await checkReferences(context, kind, settings);
	await uniqueName(context, name);
	return prisma.agentTestTarget.create({
		data: { ...scopeOf(context), name, kind, settings: settings as object, createdByUserId: context.userId || "system" },
	});
}

export async function updateTarget(context: AgentTestsContext, id: string, input: unknown) {
	const existing = await findTarget(context, id);
	if (!existing) return null;
	const { name, kind, settings } = validateTargetInput(input);
	await checkReferences(context, kind, settings);
	await uniqueName(context, name, id);
	return prisma.agentTestTarget.update({ where: { id: existing.id }, data: { name, kind, settings: settings as object } });
}

export async function deleteTarget(context: AgentTestsContext, id: string): Promise<boolean> {
	const existing = await findTarget(context, id);
	if (!existing) return false;
	await prisma.agentTestTarget.delete({ where: { id: existing.id } });
	return true;
}
