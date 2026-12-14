import prisma from "@/lib/prisma";
import { alertableRaspRows, hasMonitoredCustomRule, storedCustomRules, type RaspCustomRule } from "./custom-rules";

// SHIELD: runtime protection (RASP) — an environment's custom rules. Since
// the security rules engine they are rules of the environment's rule set
// (RASP expression rules, lib/security/rules/legacy.ts), and the rule set is
// their only writer. The old table (one row per rule, in order) is read
// until the environment's rules are imported (lib/security/rules/import.ts
// empties it), so nothing an SDK was sent is lost in between.

/** The old table's rules, in evaluation order: only until the import has run. */
export async function listLegacyCustomRules(databaseConfigId: string): Promise<{ rules: RaspCustomRule[]; updatedAt: string | null }> {
	const rows = await prisma.raspCustomRule.findMany({ where: { databaseConfigId }, orderBy: [{ position: "asc" }, { createdAt: "asc" }] });
	const updated = rows.reduce<Date | null>((latest, row) => (!latest || row.updatedAt > latest ? row.updatedAt : latest), null);
	return { rules: storedCustomRules(rows), updatedAt: updated ? updated.toISOString() : null };
}

/**
 * The environment's custom rules in evaluation order, as the old shape had
 * them: the rule set's RASP expression rules, then anything not imported yet.
 * For the readers that judge events by rule (alerts, learning mode, the old
 * rules route's read); the signed config compiles the rule set itself.
 */
export async function listCustomRules(databaseConfigId: string): Promise<{ rules: RaspCustomRule[]; updatedAt: string | null }> {
	const [{ getRuleSet }, { expressionRulesAsCustom }] = await Promise.all([import("@/lib/security/rules/store"), import("@/lib/security/rules/legacy")]);
	const [stored, legacy] = await Promise.all([getRuleSet(databaseConfigId), listLegacyCustomRules(databaseConfigId)]);
	const engine = expressionRulesAsCustom(stored.set.rules);
	const ids = new Set(engine.map((r) => r.id));
	const updatedAt = [stored.updatedAt, legacy.updatedAt].filter((x): x is string => !!x).sort().pop() ?? null;
	return { rules: [...engine, ...legacy.rules.filter((r) => !ids.has(r.id))], updatedAt };
}

/** The ingest rows that raise rasp.attack: custom `monitor` rules record without alerting. Never throws. */
export async function raspRowsToAlert<T extends Record<string, string | number>>(tenantId: string, rows: T[]): Promise<T[]> {
	if (!hasMonitoredCustomRule(rows)) return rows;
	try {
		const { rules } = await listCustomRules(tenantId);
		return alertableRaspRows(rows, rules);
	} catch {
		// The rules could not be read: alert on everything rather than nothing.
		return rows;
	}
}
