import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { organisationOfConfig } from "@/lib/audit/record";
import { AgentGatewayError } from "../identity";
import { copilotToolName } from "../copilot-schema";

// SHIELD: Copilot integration — approval rules for gateway tool calls.
//
// A rule says: when one of these agents (or any agent) calls a tool whose
// name matches one of these patterns, a person must approve the call first,
// and the approval card goes to these alert channels. Rules belong to one
// environment (database config); the channels are the organisation's own.

export const MAX_RULES = 50;
export const MAX_PATTERNS = 20;
export const MAX_AGENTS = 50;
export const MAX_CHANNELS = 5;
export const MIN_EXPIRES_MINUTES = 5;
export const MAX_EXPIRES_MINUTES = 7 * 24 * 60;
export const DEFAULT_EXPIRES_MINUTES = 60;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
/** Tool names as agents see them ("slug.tool"), with `*` wildcards. */
const PATTERN = /^[A-Za-z0-9_.*:-]{1,128}$/;

export type ApprovalRule = {
	id: string;
	name: string;
	toolPatterns: string[];
	agentIds: string[];
	channelIds: string[];
	expiresMinutes: number;
	enabled: boolean;
	createdAt: Date;
	updatedAt: Date;
};

export type ApprovalRuleInput = Omit<ApprovalRule, "id" | "createdAt" | "updatedAt">;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function stringList(value: unknown, max: number, re: RegExp): string[] | null {
	if (value === undefined) return [];
	if (!Array.isArray(value) || value.length > max) return null;
	const out: string[] = [];
	for (const item of value) {
		if (typeof item !== "string" || !re.test(item.trim())) return null;
		out.push(item.trim());
	}
	return Array.from(new Set(out));
}

/**
 * A pattern as stored: the gateway's "<service>.<tool>" form. A pattern
 * written with Copilot's "<service>__<tool>" names (no "." anywhere) is
 * turned into it. Matching tries both names either way (ruleFor).
 */
export function normalisePattern(pattern: string): string {
	const trimmed = pattern.trim();
	return !trimmed.includes(".") && trimmed.includes("__") ? trimmed.replace("__", ".") : trimmed;
}

/** A rule from a request body: every field checked, anything else ignored. */
export function parseApprovalRule(input: unknown): [string | null, ApprovalRuleInput | null] {
	const m = getMessage();
	if (!isObject(input)) return [m.GATEWAY_APPROVAL_RULE_INVALID_BODY, null];
	const name = typeof input.name === "string" ? input.name.trim() : "";
	if (!name || name.length > 100 || /[\u0000-\u001f\u007f]/.test(name)) return [m.GATEWAY_APPROVAL_RULE_NAME_REQUIRED, null];
	const listed = stringList(input.toolPatterns, MAX_PATTERNS, PATTERN);
	const toolPatterns = listed ? Array.from(new Set(listed.map(normalisePattern))) : null;
	if (!toolPatterns || !toolPatterns.length) return [m.GATEWAY_APPROVAL_RULE_PATTERNS_INVALID(MAX_PATTERNS), null];
	const agentIds = stringList(input.agentIds, MAX_AGENTS, ID);
	if (!agentIds) return [m.GATEWAY_APPROVAL_RULE_AGENTS_INVALID, null];
	const channelIds = stringList(input.channelIds, MAX_CHANNELS, ID);
	if (!channelIds) return [m.GATEWAY_APPROVAL_RULE_CHANNELS_INVALID(MAX_CHANNELS), null];
	let expiresMinutes = DEFAULT_EXPIRES_MINUTES;
	if (input.expiresMinutes !== undefined) {
		const v = input.expiresMinutes;
		if (typeof v !== "number" || !Number.isInteger(v) || v < MIN_EXPIRES_MINUTES || v > MAX_EXPIRES_MINUTES) {
			return [m.GATEWAY_APPROVAL_RULE_EXPIRY_INVALID(MIN_EXPIRES_MINUTES, MAX_EXPIRES_MINUTES), null];
		}
		expiresMinutes = v;
	}
	if (input.enabled !== undefined && typeof input.enabled !== "boolean") return [m.GATEWAY_APPROVAL_RULE_INVALID_BODY, null];
	return [null, { name, toolPatterns, agentIds, channelIds, expiresMinutes, enabled: input.enabled !== false }];
}

/** `*` matches any run of characters; everything else literally. Case-sensitive, like tool names. */
export function matchesPattern(pattern: string, tool: string): boolean {
	const re = new RegExp(`^${pattern.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
	return re.test(tool);
}

/**
 * The first enabled rule that covers this agent calling this tool. A tool is
 * matched by its gateway name ("github.delete_repo") and by the name Copilot
 * calls it by ("github__delete_repo"), so a rule written in either form holds
 * the call whichever name the agent used: a rule must never fail open.
 */
export function ruleFor<T extends Pick<ApprovalRule, "toolPatterns" | "agentIds" | "enabled">>(rules: T[], agentId: string, tool: string): T | null {
	const names = Array.from(new Set([tool, copilotToolName(tool)]));
	return (
		rules.find(
			(rule) =>
				rule.enabled &&
				(!rule.agentIds.length || rule.agentIds.includes(agentId)) &&
				rule.toolPatterns.some((p) => names.some((name) => matchesPattern(p, name)))
		) || null
	);
}

const toRule = (row: ApprovalRule): ApprovalRule => ({
	id: row.id,
	name: row.name,
	toolPatterns: row.toolPatterns,
	agentIds: row.agentIds,
	channelIds: row.channelIds,
	expiresMinutes: row.expiresMinutes,
	enabled: row.enabled,
	createdAt: row.createdAt,
	updatedAt: row.updatedAt,
});

export async function listApprovalRules(tenantId: string): Promise<ApprovalRule[]> {
	const rows = await prisma.gatewayApprovalRule.findMany({ where: { databaseConfigId: tenantId }, orderBy: { createdAt: "asc" } });
	return rows.map(toRule);
}

/** Agents and channels named by a rule must be the tenant's and the organisation's own. */
async function checkReferences(tenantId: string, input: ApprovalRuleInput): Promise<void> {
	const m = getMessage();
	if (input.agentIds.length) {
		const count = await prisma.agentIdentity.count({ where: { databaseConfigId: tenantId, id: { in: input.agentIds } } });
		if (count !== input.agentIds.length) throw new AgentGatewayError(m.GATEWAY_APPROVAL_RULE_AGENTS_INVALID);
	}
	if (input.channelIds.length) {
		const organisationId = await organisationOfConfig(tenantId);
		const count = organisationId
			? await prisma.alertChannel.count({ where: { organisationId, id: { in: input.channelIds } } })
			: 0;
		if (count !== input.channelIds.length) throw new AgentGatewayError(m.GATEWAY_APPROVAL_RULE_CHANNELS_INVALID(MAX_CHANNELS));
	}
}

export async function createApprovalRule(tenantId: string, userId: string, input: ApprovalRuleInput): Promise<ApprovalRule> {
	const m = getMessage();
	if ((await prisma.gatewayApprovalRule.count({ where: { databaseConfigId: tenantId } })) >= MAX_RULES) {
		throw new AgentGatewayError(m.GATEWAY_APPROVAL_RULE_LIMIT(MAX_RULES), 409);
	}
	await checkReferences(tenantId, input);
	const row = await prisma.gatewayApprovalRule.create({ data: { ...input, databaseConfigId: tenantId, createdByUserId: userId } });
	return toRule(row);
}

export async function updateApprovalRule(tenantId: string, id: string, input: ApprovalRuleInput): Promise<ApprovalRule> {
	if (!ID.test(id)) throw new AgentGatewayError(getMessage().GATEWAY_APPROVAL_RULE_NOT_FOUND, 404);
	const existing = await prisma.gatewayApprovalRule.findFirst({ where: { id, databaseConfigId: tenantId } });
	if (!existing) throw new AgentGatewayError(getMessage().GATEWAY_APPROVAL_RULE_NOT_FOUND, 404);
	await checkReferences(tenantId, input);
	return toRule(await prisma.gatewayApprovalRule.update({ where: { id: existing.id }, data: input }));
}

export async function deleteApprovalRule(tenantId: string, id: string): Promise<boolean> {
	if (!ID.test(id)) return false;
	const { count } = await prisma.gatewayApprovalRule.deleteMany({ where: { id, databaseConfigId: tenantId } });
	return count > 0;
}
