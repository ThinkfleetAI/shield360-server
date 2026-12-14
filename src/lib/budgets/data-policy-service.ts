import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { BudgetError, type BudgetCaller } from "@/lib/budgets/scope";
import { type DataPolicy, type DataPolicyInput, type DataPolicyList, DATA_POLICY_MAX, validateDataPolicyInput } from "@/lib/budgets/data-policy";
import { isAiGuardAction, isAiGuardKind, type AiGuardKinds } from "@/lib/platform/collector/ai-guard";
import { sensitiveKey, type EnforcementSettings } from "@/lib/platform/collector/enforcement-settings";
import { targetPersonKey } from "@/lib/platform/collector/enforcement-targets";
import { allows } from "@/lib/rbac/permissions";

const inCaller = (caller: BudgetCaller) => ({
	organisationId: caller.organisationId,
	projectId: caller.projectId,
	databaseConfigId: caller.databaseConfigId,
});

type DataPolicyRecord = {
	id: string;
	entityType: string;
	entityValue: string;
	entityLabel: string | null;
	defaultAction: string;
	kindOverrides: unknown;
	enabled: boolean;
	createdAt: Date;
	updatedAt: Date;
};

function toView(row: DataPolicyRecord): DataPolicy {
	const overrides = row.kindOverrides && typeof row.kindOverrides === "object" ? (row.kindOverrides as AiGuardKinds) : {};
	return {
		id: row.id,
		entityType: row.entityType as DataPolicy["entityType"],
		entityValue: row.entityValue,
		entityLabel: row.entityLabel,
		defaultAction: row.defaultAction as DataPolicy["defaultAction"],
		kindOverrides: overrides,
		enabled: row.enabled,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

// ------------------------------------------------------------- enforcement
// SHIELD: data policy enforcement — a device policy request looks up which
// data policies apply to the people on the device, converts them to the
// enforcement settings flat map, and merges with strictestSettings so the
// data policy can only make things stricter.

const DATA_POLICY_CACHE_TTL_MS = 30_000;
const policyCache = new Map<string, { at: number; rows: Promise<DataPolicyRecord[]> }>();

function cachedPolicies(databaseConfigId: string, now = Date.now()): Promise<DataPolicyRecord[]> {
	const hit = policyCache.get(databaseConfigId);
	if (hit && now - hit.at < DATA_POLICY_CACHE_TTL_MS) return hit.rows;
	const rows = prisma.dataPolicy.findMany({
		where: { databaseConfigId, enabled: true },
		select: { id: true, entityType: true, entityValue: true, entityLabel: true, defaultAction: true, kindOverrides: true, enabled: true, createdAt: true, updatedAt: true },
	});
	policyCache.set(databaseConfigId, { at: now, rows });
	rows.catch(() => policyCache.delete(databaseConfigId));
	return rows;
}

export function resetDataPolicyCache(databaseConfigId?: string): void {
	if (databaseConfigId) policyCache.delete(databaseConfigId);
	else policyCache.clear();
}

function dataPolicyToSettings(row: DataPolicyRecord): EnforcementSettings | null {
	if (!isAiGuardAction(row.defaultAction)) return null;
	const settings: EnforcementSettings = { [sensitiveKey("all", "default")]: row.defaultAction };
	if (row.kindOverrides && typeof row.kindOverrides === "object") {
		for (const [kind, act] of Object.entries(row.kindOverrides as Record<string, string>)) {
			if (isAiGuardKind(kind) && isAiGuardAction(act)) settings[sensitiveKey("all", kind)] = act;
		}
	}
	return settings;
}

const RANK: Record<string, number> = { off: 0, warn: 1, mask: 2, block: 3 };

/**
 * The enforcement settings that data policies impose on the named people.
 * Returns null when no enabled policy matches, so the caller keeps the
 * environment's policy unchanged. Multiple matches are merged strictest-wins.
 */
export async function dataPolicySettingsFor(databaseConfigId: string, names: string[]): Promise<EnforcementSettings | null> {
	const keys = new Set(names.map(targetPersonKey).filter(Boolean));
	if (!keys.size) return null;
	let all: DataPolicyRecord[];
	try {
		all = await cachedPolicies(databaseConfigId);
	} catch (err: unknown) {
		if (err instanceof Error && err.message.includes("does not exist")) return null;
		throw err;
	}
	const matched = all
		.filter((p) => p.entityType === "person" && keys.has(p.entityValue.trim().toLowerCase()))
		.map(dataPolicyToSettings)
		.filter((s): s is EnforcementSettings => !!s);
	if (!matched.length) return null;
	if (matched.length === 1) return matched[0];
	const merged: EnforcementSettings = {};
	for (const map of matched) {
		for (const [key, value] of Object.entries(map)) {
			const existing = merged[key];
			if (existing === undefined) { merged[key] = value; continue; }
			if (typeof value === "string" && typeof existing === "string") {
				merged[key] = (RANK[value] ?? 0) > (RANK[existing] ?? 0) ? value : existing;
			}
		}
	}
	return merged;
}

// ------------------------------------------------------------- CRUD

export async function listDataPolicies(caller: BudgetCaller): Promise<DataPolicyList> {
	try {
		const rows = await prisma.dataPolicy.findMany({
			where: inCaller(caller),
			orderBy: [{ entityType: "asc" }, { entityValue: "asc" }],
			select: { id: true, entityType: true, entityValue: true, entityLabel: true, defaultAction: true, kindOverrides: true, enabled: true, createdAt: true, updatedAt: true },
		});
		return { canManage: caller.canManage, policies: rows.map(toView) };
	} catch (err: unknown) {
		if (err instanceof Error && err.message.includes("does not exist")) return { canManage: caller.canManage, policies: [] };
		throw err;
	}
}

export async function createDataPolicy(caller: BudgetCaller, body: unknown): Promise<DataPolicy> {
	const input = validateDataPolicyInput(body);
	if (typeof input === "string") throw new BudgetError(input);
	const count = await prisma.dataPolicy.count({ where: inCaller(caller) });
	if (count >= DATA_POLICY_MAX) throw new BudgetError(`At most ${DATA_POLICY_MAX} data policies per environment.`);
	const existing = await prisma.dataPolicy.findFirst({
		where: { ...inCaller(caller), entityType: input.entityType, entityValue: input.entityValue },
	});
	if (existing) throw new BudgetError(`A data policy for this ${input.entityType} already exists.`);
	const row = await prisma.dataPolicy.create({
		data: {
			...inCaller(caller),
			entityType: input.entityType,
			entityValue: input.entityValue,
			entityLabel: input.entityLabel ?? null,
			defaultAction: input.defaultAction,
			kindOverrides: input.kindOverrides as Record<string, string>,
			enabled: input.enabled ?? true,
			createdByUserId: caller.userId,
		},
	});
	resetDataPolicyCache(caller.databaseConfigId);
	return toView(row);
}

export async function updateDataPolicy(caller: BudgetCaller, id: string, body: unknown): Promise<DataPolicy> {
	const input = validateDataPolicyInput(body);
	if (typeof input === "string") throw new BudgetError(input);
	const existing = await prisma.dataPolicy.findFirst({ where: { id, ...inCaller(caller) } });
	if (!existing) throw new BudgetError(getMessage().BUDGET_NOT_FOUND, 404);
	const row = await prisma.dataPolicy.update({
		where: { id },
		data: {
			entityType: input.entityType,
			entityValue: input.entityValue,
			entityLabel: input.entityLabel ?? null,
			defaultAction: input.defaultAction,
			kindOverrides: input.kindOverrides as Record<string, string>,
			enabled: input.enabled ?? true,
		},
	});
	resetDataPolicyCache(caller.databaseConfigId);
	return toView(row);
}

export async function deleteDataPolicy(caller: BudgetCaller, id: string): Promise<void> {
	const existing = await prisma.dataPolicy.findFirst({ where: { id, ...inCaller(caller) } });
	if (!existing) throw new BudgetError(getMessage().BUDGET_NOT_FOUND, 404);
	await prisma.dataPolicy.delete({ where: { id } });
	resetDataPolicyCache(caller.databaseConfigId);
}
