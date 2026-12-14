import type { Prisma } from "@prisma/client";
import getMessage from "@/constants/messages";
import { RASP_CUSTOM_RULE_LIMITS, type RaspCustomRule } from "@/lib/security/rasp/custom-rules";
import { utf8Length } from "@/lib/security/rasp/rule-expr";
import { expressionRulesAsCustom, importedRules } from "./legacy";
import { emptyRuleSet, parseRuleSet, storedRuleSet, type SecurityRule } from "./model";
import { EMPTY_HASH, storedAppRoutes, writeVersion } from "./store";

// SHIELD: security rules engine — RASP learning mode's accepted rule
// suggestions as rules of the rule set (they used to be rows of the old
// custom rules table). Added at the end of the set, inside the decision's own
// transaction; undoing the decision takes the rule out again unless someone
// has changed it since.

type Tx = Prisma.TransactionClient;

async function current(tx: Tx, databaseConfigId: string) {
	const row = await tx.securityRuleSetVersion.findFirst({ where: { databaseConfigId }, orderBy: { version: "desc" } });
	return { set: row ? storedRuleSet(row.rules) : emptyRuleSet(), hash: row?.hash ?? EMPTY_HASH, appRoutes: storedAppRoutes(row?.appRoutes ?? {}) };
}

/** Adds a learned custom rule to the rule set; the reason when it cannot. */
export async function addLearnedRule(tx: Tx, databaseConfigId: string, rule: RaspCustomRule, userId: string | null): Promise<"rule_exists" | "rules_full" | null> {
	const now = await current(tx, databaseConfigId);
	const custom = expressionRulesAsCustom(now.set.rules);
	if (custom.some((r) => r.id === rule.id)) return "rule_exists";
	if (custom.length >= RASP_CUSTOM_RULE_LIMITS.rules || utf8Length(JSON.stringify([...custom, rule])) > RASP_CUSTOM_RULE_LIMITS.totalBytes) return "rules_full";
	const [added] = importedRules({ rasp: [rule], waf: null }, new Set(now.set.rules.map((r) => r.id)));
	const parsed = parseRuleSet({ ...now.set, rules: [...now.set.rules, { ...added, changedAt: new Date().toISOString(), changedByUserId: userId }] });
	if (!parsed.ok) return "rules_full";
	await writeVersion(tx, databaseConfigId, parsed.set, now.appRoutes, { userId, change: "updated", source: "direct", comment: getMessage().SR_LEARNED_COMMENT, baseHash: now.hash });
	return null;
}

/** The learned rule as the rule set holds it now, in the old shape, or null. */
export async function learnedRule(tx: Tx, databaseConfigId: string, raspId: string): Promise<{ rule: SecurityRule; custom: RaspCustomRule } | null> {
	const now = await current(tx, databaseConfigId);
	const rule = now.set.rules.find((r) => r.threat.kind === "rasp_expression" && r.threat.raspId === raspId);
	return rule ? { rule, custom: expressionRulesAsCustom([rule])[0] } : null;
}

/** Takes a learned rule out of the rule set. */
export async function removeLearnedRule(tx: Tx, databaseConfigId: string, ruleId: string, userId: string | null): Promise<void> {
	const now = await current(tx, databaseConfigId);
	const set = { ...now.set, rules: now.set.rules.filter((r) => r.id !== ruleId) };
	await writeVersion(tx, databaseConfigId, set, now.appRoutes, { userId, change: "updated", source: "direct", comment: getMessage().SR_LEARNED_UNDO_COMMENT, baseHash: now.hash });
}
