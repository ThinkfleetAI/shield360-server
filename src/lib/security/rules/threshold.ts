import { Prisma } from "@prisma/client";
import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import type { RuleForDecision } from "@/lib/platform/response-rules/decide";
import { RESPONSE_LIMITS, type ResponseRuleInput, type ResponseRuleView } from "@/lib/platform/response-rules/shared";
import { toRuleView } from "@/lib/platform/response-rules/store";
import { consoleLog } from "@/utils/log";
import { emptyRuleSet, isThresholdRule, parseRuleSet, RULE_LIMITS, storedRuleSet } from "./model";
import { responseRuleAsRule, ruleAsResponseView, ruleForDecision } from "./threshold-map";
import { EMPTY_HASH, getRuleSet, StaleRuleSetError, storedAppRoutes, writeVersion } from "./store";

// SHIELD: one rules engine — threshold rules: where the threshold evaluator
// (the response rules' engine, lib/platform/response-rules/engine.ts) reads
// its rules, and the one-time move of the old response rules into the rule
// set.
//
// The move (importResponseRules) runs for every environment on the
// evaluator's next run, on the first read of the rule set and before every
// change. One transaction writes the new version ("Moved N response rules")
// and stamps the moved rows (response_rules.imported_at), so it is
// idempotent: a second run finds nothing to move, and two runs at once
// collide on the version number and the loser changes nothing. The old table
// is kept, read-only, until a later cleanup: the routes that wrote it answer
// 409 and point at PUT /api/security/rules.
//
// Rollout safety: SHIELD360_THRESHOLD_RULES_SOURCE=legacy makes the evaluator,
// the compatibility read and the old write routes use the old table exactly
// as before (default: rules, the rule set). A row changed while it is set is
// moved again (its imported_at is cleared) once it is unset.

export const THRESHOLD_SOURCE_ENV = "SHIELD360_THRESHOLD_RULES_SOURCE";
export type ThresholdSource = "rules" | "legacy";

export function thresholdSource(env: Record<string, string | undefined> = process.env): ThresholdSource {
	return (env[THRESHOLD_SOURCE_ENV] || "").trim().toLowerCase() === "legacy" ? "legacy" : "rules";
}

export class ThresholdImportError extends Error {
	constructor(readonly problem: string) {
		super("threshold import");
	}
}

export type ThresholdImport = { imported: number; skipped: number };

/** Moves the environment's response rules not moved yet into its rule set. */
export async function importResponseRules(databaseConfigId: string, userId: string | null = null, now = new Date()): Promise<ThresholdImport> {
	if (thresholdSource() === "legacy") return { imported: 0, skipped: 0 };
	const waiting = await prisma.responseRule.count({ where: { databaseConfigId, importedAt: null } });
	if (!waiting) return { imported: 0, skipped: 0 };
	let result: ThresholdImport & { version: number };
	try {
		result = await prisma.$transaction(async (tx) => {
			const rows = await tx.responseRule.findMany({ where: { databaseConfigId, importedAt: null }, orderBy: { createdAt: "asc" }, take: RESPONSE_LIMITS.rulesPerEnvironment });
			if (!rows.length) return { imported: 0, skipped: 0, version: 0 };
			const current = await tx.securityRuleSetVersion.findFirst({ where: { databaseConfigId }, orderBy: { version: "desc" } });
			const set = current ? storedRuleSet(current.rules) : emptyRuleSet();
			const rules = [...set.rules];
			let imported = 0;
			for (const row of rows) {
				const rule = responseRuleAsRule({ ...toRuleView(row), updatedAt: row.updatedAt, updatedByUserId: row.updatedByUserId, createdByUserId: row.createdByUserId });
				if (!rule) continue;
				const at = rules.findIndex((r) => r.id === rule.id);
				// Moved before and changed while the old table was in force again (the rollback flag): this version wins.
				if (at >= 0) rules[at] = rule;
				else rules.push(rule);
				imported += 1;
			}
			const parsed = parseRuleSet({ ...set, rules });
			if (!parsed.ok) throw new ThresholdImportError(parsed.problem);
			const saved = imported
				? await writeVersion(tx, databaseConfigId, parsed.set, storedAppRoutes(current?.appRoutes ?? {}), {
						userId,
						change: "imported",
						source: "import",
						comment: getMessage().SR_THRESHOLD_IMPORTED_COMMENT(imported),
						baseHash: current?.hash ?? EMPTY_HASH,
					})
				: null;
			await tx.responseRule.updateMany({ where: { databaseConfigId, id: { in: rows.map((r) => r.id) } }, data: { importedAt: now } });
			return { imported, skipped: rows.length - imported, version: saved?.version ?? 0 };
		});
	} catch (err) {
		if (err instanceof StaleRuleSetError || (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) return { imported: 0, skipped: 0 };
		throw err;
	}
	if (result.version) {
		const { recordAuditEvent } = await import("@/lib/audit/route");
		await recordAuditEvent({
			action: "security_rules.import",
			category: "change",
			targetType: "environment",
			targetId: databaseConfigId,
			metadata: { tenantId: databaseConfigId, version: result.version, imported: result.imported, skipped: result.skipped, kind: "response_rules" },
		}).catch(() => undefined);
	}
	return { imported: result.imported, skipped: result.skipped };
}

/** The move, where a failure must not stop a read or a run: it is tried again next time. */
export async function importResponseRulesQuietly(databaseConfigId: string, userId: string | null = null): Promise<ThresholdImport | null> {
	try {
		return await importResponseRules(databaseConfigId, userId);
	} catch (err) {
		consoleLog(`Security rules: response rules not moved yet (${err instanceof ThresholdImportError ? err.problem : err instanceof Error ? err.name : "error"})`);
		return null;
	}
}

type LegacyRow = ResponseRuleInput & { id: string; filter: string[] | null };

const legacyForDecision = (r: LegacyRow): RuleForDecision => ({
	id: r.id,
	name: r.name,
	mode: r.mode === "enforce" ? "enforce" : "monitor",
	trigger: r.trigger,
	groupBy: r.groupBy,
	threshold: r.threshold,
	windowSeconds: r.windowSeconds,
	action: r.action,
	blockTtlMinutes: r.blockTtlMinutes,
	cooldownMinutes: r.cooldownMinutes,
	requireApproval: r.requireApproval,
	filter: r.filter ?? [],
});

/** The enabled threshold rules the evaluator decides on, from the rule set (or the old table, under the rollback flag). */
export async function readThresholdRules(databaseConfigId: string): Promise<RuleForDecision[]> {
	if (thresholdSource() === "legacy") {
		const rows = await prisma.responseRule.findMany({ where: { databaseConfigId, enabled: true }, take: RESPONSE_LIMITS.rulesPerEnvironment });
		return rows.map((r) => legacyForDecision(r as unknown as LegacyRow));
	}
	const stored = await getRuleSet(databaseConfigId);
	return stored.set.rules
		.filter(isThresholdRule)
		.filter((r) => r.enabled)
		.slice(0, RULE_LIMITS.thresholdRules)
		.map(ruleForDecision);
}

/** Records when rules fired, where that is stored: the old table only; the rule set reads it from the activity. */
export async function markFired(databaseConfigId: string, ids: string[], now: Date): Promise<void> {
	if (!ids.length || thresholdSource() !== "legacy") return;
	await prisma.responseRule.updateMany({ where: { id: { in: ids }, databaseConfigId }, data: { lastFiredAt: now } });
}

/** When each rule last acted on something (its newest activity record). */
export async function lastFiredOf(databaseConfigId: string, ruleIds: string[]): Promise<Map<string, string>> {
	const out = new Map<string, string>();
	if (!ruleIds.length) return out;
	const rows = await prisma.responseAction.findMany({ where: { databaseConfigId, ruleId: { in: ruleIds } }, select: { ruleId: true, createdAt: true }, orderBy: { createdAt: "desc" }, take: 2000 });
	for (const r of rows) if (!out.has(r.ruleId)) out.set(r.ruleId, r.createdAt.toISOString());
	return out;
}

/** Every threshold rule, in the response rules' old shape (GET /api/response-rules). */
export async function listThresholdRuleViews(databaseConfigId: string, userId: string | null = null): Promise<ResponseRuleView[]> {
	if (thresholdSource() === "legacy") {
		const rows = await prisma.responseRule.findMany({ where: { databaseConfigId }, orderBy: { createdAt: "asc" }, take: RESPONSE_LIMITS.rulesPerEnvironment });
		return rows.map(toRuleView);
	}
	await importResponseRulesQuietly(databaseConfigId, userId);
	const stored = await getRuleSet(databaseConfigId);
	const rules = stored.set.rules.filter(isThresholdRule);
	const fired = await lastFiredOf(databaseConfigId, rules.map((r) => r.id));
	return rules.map((r) => ruleAsResponseView(r, fired.get(r.id) ?? null, stored.updatedAt));
}

/** How many threshold rules the environment has. */
export async function countThresholdRules(databaseConfigId: string): Promise<number> {
	if (thresholdSource() === "legacy") return prisma.responseRule.count({ where: { databaseConfigId } });
	const [stored, waiting] = await Promise.all([getRuleSet(databaseConfigId), prisma.responseRule.count({ where: { databaseConfigId, importedAt: null } })]);
	return stored.set.rules.filter(isThresholdRule).length + waiting;
}

/**
 * Environments with an enabled threshold rule, for the evaluator's run: rows
 * still waiting to be moved are moved first, then the environments whose
 * rule set in force has one (security_rule_set_versions.has_threshold on its
 * newest version).
 */
export async function thresholdEnvironments(take: number): Promise<string[]> {
	if (thresholdSource() === "legacy") {
		const rows = await prisma.responseRule.findMany({ where: { enabled: true }, select: { databaseConfigId: true }, distinct: ["databaseConfigId"], take });
		return rows.map((r) => r.databaseConfigId);
	}
	const waiting = await prisma.responseRule.findMany({ where: { importedAt: null }, select: { databaseConfigId: true }, distinct: ["databaseConfigId"], take });
	for (const { databaseConfigId } of waiting) await importResponseRulesQuietly(databaseConfigId);
	const rows = await prisma.$queryRaw<{ database_config_id: string }[]>(Prisma.sql`
		SELECT v.database_config_id FROM security_rule_set_versions v
		WHERE v.has_threshold
		  AND v.version = (SELECT MAX(w.version) FROM security_rule_set_versions w WHERE w.database_config_id = v.database_config_id)
		LIMIT ${take}`);
	return rows.map((r) => r.database_config_id);
}
