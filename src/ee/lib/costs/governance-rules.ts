// SHIELD: AI governance rules — service layer for cost governance rules.
// Rules are stored per-organisation and enforce AI usage constraints:
// model restrictions, spend limits, kill switches and usage quotas.

import { randomUUID } from "crypto";

const db = async () => (await import("@/lib/prisma")).default;

export type GovernanceRuleType = "model_restriction" | "spend_limit" | "kill_switch" | "usage_quota";
export type GovernanceEntityType = "app" | "agent" | "person" | "team" | "repo";
export type GovernanceAction = "warn" | "throttle" | "block";
export type GovernancePeriod = "hour" | "day" | "week" | "month";

export interface GovernanceRule {
	id: string;
	name: string;
	type: GovernanceRuleType;
	entityType: GovernanceEntityType;
	entityValue: string;
	entityLabel: string | null;
	action: GovernanceAction;
	enabled: boolean;
	createdAt: string;
	updatedAt: string;
	allowedModels?: string[];
	blockedProviders?: string[];
	spendLimitCents?: number;
	spendPeriod?: GovernancePeriod;
	quotaLimit?: number;
	quotaPeriod?: GovernancePeriod;
}

export interface GovernanceRuleList {
	canManage: boolean;
	rules: GovernanceRule[];
}

const VALID_TYPES: GovernanceRuleType[] = ["model_restriction", "spend_limit", "kill_switch", "usage_quota"];
const VALID_ENTITY_TYPES: GovernanceEntityType[] = ["app", "agent", "person", "team", "repo"];
const VALID_ACTIONS: GovernanceAction[] = ["warn", "throttle", "block"];
const VALID_PERIODS: GovernancePeriod[] = ["hour", "day", "week", "month"];

function parseRow(row: Record<string, unknown>): GovernanceRule {
	const config = typeof row.config === "string" ? JSON.parse(row.config) : row.config || {};
	return {
		id: row.id as string,
		name: row.name as string,
		type: row.type as GovernanceRuleType,
		entityType: row.entityType as GovernanceEntityType,
		entityValue: row.entityValue as string,
		entityLabel: (row.entityLabel as string) || null,
		action: row.action as GovernanceAction,
		enabled: row.enabled as boolean,
		createdAt: (row.createdAt as Date).toISOString(),
		updatedAt: (row.updatedAt as Date).toISOString(),
		...(config.allowedModels ? { allowedModels: config.allowedModels } : {}),
		...(config.blockedProviders ? { blockedProviders: config.blockedProviders } : {}),
		...(config.spendLimitCents != null ? { spendLimitCents: config.spendLimitCents } : {}),
		...(config.spendPeriod ? { spendPeriod: config.spendPeriod } : {}),
		...(config.quotaLimit != null ? { quotaLimit: config.quotaLimit } : {}),
		...(config.quotaPeriod ? { quotaPeriod: config.quotaPeriod } : {}),
	};
}

export async function listGovernanceRules(orgId: string, _userId: string, canManage: boolean): Promise<GovernanceRuleList> {
	const prisma = await db();

	const rows = await prisma.governance_rule.findMany({
		where: { organisationId: orgId },
		orderBy: { createdAt: "desc" },
	});

	return { canManage, rules: rows.map((r: Record<string, unknown>) => parseRow(r)) };
}

function validateBody(body: Record<string, unknown>): string | null {
	if (typeof body.name !== "string" || !body.name.trim()) return "A name is required.";
	if (!VALID_TYPES.includes(body.type as GovernanceRuleType)) return "Invalid rule type.";
	if (!VALID_ENTITY_TYPES.includes(body.entityType as GovernanceEntityType)) return "Invalid entity type.";
	if (typeof body.entityValue !== "string" || !body.entityValue.trim()) return "Entity value is required.";
	if (!VALID_ACTIONS.includes(body.action as GovernanceAction)) return "Invalid action.";
	return null;
}

function configFromBody(body: Record<string, unknown>): Record<string, unknown> {
	const config: Record<string, unknown> = {};
	if (body.type === "model_restriction") {
		if (Array.isArray(body.allowedModels)) config.allowedModels = body.allowedModels;
		if (Array.isArray(body.blockedProviders)) config.blockedProviders = body.blockedProviders;
	}
	if (body.type === "spend_limit") {
		if (typeof body.spendLimitCents === "number") config.spendLimitCents = body.spendLimitCents;
		if (VALID_PERIODS.includes(body.spendPeriod as GovernancePeriod)) config.spendPeriod = body.spendPeriod;
	}
	if (body.type === "usage_quota") {
		if (typeof body.quotaLimit === "number") config.quotaLimit = body.quotaLimit;
		if (VALID_PERIODS.includes(body.quotaPeriod as GovernancePeriod)) config.quotaPeriod = body.quotaPeriod;
	}
	return config;
}

export async function createGovernanceRule(orgId: string, userId: string, body: Record<string, unknown>): Promise<GovernanceRule> {
	const err = validateBody(body);
	if (err) throw new Error(err);

	const prisma = await db();
	const now = new Date();
	const row = await prisma.governance_rule.create({
		data: {
			id: randomUUID(),
			organisationId: orgId,
			name: (body.name as string).trim(),
			type: body.type as string,
			entityType: body.entityType as string,
			entityValue: (body.entityValue as string).trim(),
			entityLabel: typeof body.entityLabel === "string" ? body.entityLabel.trim() || null : null,
			action: body.action as string,
			enabled: body.enabled !== false,
			config: JSON.stringify(configFromBody(body)),
			createdBy: userId,
			createdAt: now,
			updatedAt: now,
		},
	});
	return parseRow(row as Record<string, unknown>);
}

export async function updateGovernanceRule(orgId: string, userId: string, ruleId: string, body: Record<string, unknown>): Promise<GovernanceRule> {
	const prisma = await db();
	const existing = await prisma.governance_rule.findFirst({ where: { id: ruleId, organisationId: orgId } });
	if (!existing) throw new Error("Rule not found.");

	const updates: Record<string, unknown> = { updatedAt: new Date() };
	if (typeof body.name === "string") updates.name = body.name.trim();
	if (typeof body.action === "string" && VALID_ACTIONS.includes(body.action as GovernanceAction)) updates.action = body.action;
	if (typeof body.enabled === "boolean") updates.enabled = body.enabled;
	if (typeof body.entityLabel === "string") updates.entityLabel = body.entityLabel.trim() || null;

	const mergedBody = { ...existing, ...body, type: existing.type };
	updates.config = JSON.stringify(configFromBody(mergedBody as Record<string, unknown>));

	const row = await prisma.governance_rule.update({ where: { id: ruleId }, data: updates });
	return parseRow(row as Record<string, unknown>);
}

export async function deleteGovernanceRule(orgId: string, _userId: string, ruleId: string): Promise<void> {
	const prisma = await db();
	const existing = await prisma.governance_rule.findFirst({ where: { id: ruleId, organisationId: orgId } });
	if (!existing) throw new Error("Rule not found.");
	await prisma.governance_rule.delete({ where: { id: ruleId } });
}
