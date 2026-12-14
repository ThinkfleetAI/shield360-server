import { Prisma } from "@prisma/client";
import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import prisma from "@/lib/prisma";
import { readStoredEdgeWaf } from "@/lib/platform/edge/waf-settings";
// SHIELD: Edge firewall rules — the Edge screen's firewall table moves into the rule set too.
import { engineRuleOf, readStoredNetworkFirewall } from "@/lib/platform/edge/network-firewall";
// SHIELD: fast delivery — the moved lists are checked for again at once on this server.
import { invalidateDelivery } from "@/lib/platform/response-rules/delivery-cache";
import { storedCustomRules } from "@/lib/security/rasp/custom-rules";
import { consoleLog } from "@/utils/log";
import { hasEdgeRules, importedRules, wafWithoutRules } from "./legacy";
import { emptyRuleSet, parseRuleSet, storedRuleSet } from "./model";
import { EMPTY_HASH, StaleRuleSetError, storedAppRoutes, writeVersion } from "./store";

// SHIELD: security rules engine — the one-time move of an environment's old
// custom rules into its rule set (legacy.ts says what each becomes).
//
// Run on the first read of the rule set (the Rules page, the old editors'
// reads), before every change, and when a layer's policy is served while the
// old stores still hold rules. One transaction writes the new version
// ("Imported N custom rules") and empties the old stores, so it is
// idempotent: a second run finds nothing to move, and two runs at once
// collide on the version number and the loser changes nothing.
//
// Until it has run, the layers are served exactly as before (the old stores
// merged after the compiled rules), so an environment nobody has opened
// keeps working; after it, the rule set is the only source.

export type ImportResult = { imported: number; skipped: number };

export class RuleImportError extends Error {
	constructor(readonly problem: string) {
		super("import");
	}
}

/** Moves the old custom rules (and the Edge screen's firewall rules) into the rule set, if any are left. */
export async function importLegacyRules(databaseConfigId: string, userId: string | null = null): Promise<ImportResult> {
	const own = await importOwnLegacyRules(databaseConfigId, userId);
	// SHIELD: Edge firewall rules — a separate move: one that cannot be made never holds back the other.
	const nfw = await importNetworkFirewallRules(databaseConfigId, userId);
	return { imported: own.imported + nfw.imported, skipped: own.skipped + nfw.skipped };
}

async function importOwnLegacyRules(databaseConfigId: string, userId: string | null): Promise<ImportResult> {
	const [count, edgeRow] = await Promise.all([prisma.raspCustomRule.count({ where: { databaseConfigId } }), prisma.edgeSettings.findUnique({ where: { databaseConfigId }, select: { waf: true } })]);
	if (!count && !hasEdgeRules(readStoredEdgeWaf(edgeRow?.waf ?? null))) return { imported: 0, skipped: 0 };
	const m = getMessage();
	let result: ImportResult & { version: number };
	try {
		result = await prisma.$transaction(async (tx) => {
			if (edgeRow) await tx.$queryRaw(Prisma.sql`SELECT 1 FROM edge_settings WHERE database_config_id = ${databaseConfigId} FOR UPDATE`);
			const rows = await tx.raspCustomRule.findMany({ where: { databaseConfigId }, orderBy: [{ position: "asc" }, { createdAt: "asc" }] });
			// What the SDKs were sent: rows that no longer parse, or past the size budget, never ran.
			const rasp = storedCustomRules(rows);
			const row = edgeRow ? await tx.edgeSettings.findUnique({ where: { databaseConfigId }, select: { waf: true } }) : null;
			const waf = readStoredEdgeWaf(row?.waf ?? null);
			const edgeHasRules = hasEdgeRules(waf);
			if (!rows.length && !edgeHasRules) return { imported: 0, skipped: 0, version: 0 };
			const current = await tx.securityRuleSetVersion.findFirst({ where: { databaseConfigId }, orderBy: { version: "desc" } });
			const set = current ? storedRuleSet(current.rules) : emptyRuleSet();
			const imported = importedRules({ rasp, waf: edgeHasRules ? waf : null }, new Set(set.rules.map((r) => r.id)));
			const at = new Date().toISOString();
			const next = { ...set, rules: [...set.rules, ...imported.map((r) => ({ ...r, changedAt: at, changedByUserId: userId }))] };
			const parsed = parseRuleSet(next);
			if (!parsed.ok) throw new RuleImportError(parsed.problem);
			const saved = await writeVersion(tx, databaseConfigId, parsed.set, storedAppRoutes(current?.appRoutes ?? {}), {
				userId,
				change: "imported",
				source: "import",
				comment: m.SR_IMPORTED_COMMENT(imported.length),
				baseHash: current?.hash ?? EMPTY_HASH,
			});
			await tx.raspCustomRule.deleteMany({ where: { databaseConfigId } });
			if (row && edgeHasRules) await tx.edgeSettings.update({ where: { databaseConfigId }, data: { waf: wafWithoutRules(waf) as unknown as Prisma.InputJsonValue } });
			return { imported: imported.length, skipped: rows.length - rasp.length, version: saved.version };
		});
	} catch (err) {
		// Another import (or save) won the version: it has done the work, or the next read will.
		if (err instanceof StaleRuleSetError || (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) return { imported: 0, skipped: 0 };
		throw err;
	}
	if (!result.version) return { imported: 0, skipped: 0 };
	invalidateDelivery(databaseConfigId);
	await recordAuditEvent({
		action: "security_rules.import",
		category: "change",
		targetType: "environment",
		targetId: databaseConfigId,
		metadata: { tenantId: databaseConfigId, version: result.version, imported: result.imported, skipped: result.skipped },
	}).catch(() => undefined);
	return { imported: result.imported, skipped: result.skipped };
}

/**
 * SHIELD: Edge firewall rules — the one-time move of the Edge screen's network
 * firewall rules into the rule set (edge_firewall rules, after the rules
 * already there, in table order), in one transaction that also empties the
 * old table and stamps when it moved. The named groups stay where they are:
 * they are the IP sets the rules refer to. Idempotent like the import above.
 */
export async function importNetworkFirewallRules(databaseConfigId: string, userId: string | null = null): Promise<ImportResult> {
	const first = await prisma.edgeNetworkFirewallSettings.findUnique({ where: { databaseConfigId }, select: { rules: true } });
	if (!first || !Array.isArray(first.rules) || !first.rules.length) return { imported: 0, skipped: 0 };
	const m = getMessage();
	let result: ImportResult & { version: number };
	try {
		result = await prisma.$transaction(async (tx) => {
			await tx.$queryRaw(Prisma.sql`SELECT 1 FROM edge_network_firewall_settings WHERE database_config_id = ${databaseConfigId} FOR UPDATE`);
			const row = await tx.edgeNetworkFirewallSettings.findUnique({ where: { databaseConfigId } });
			const raw = Array.isArray(row?.rules) ? row.rules : [];
			if (!row || !raw.length) return { imported: 0, skipped: 0, version: 0 };
			// What Edge was sent: a table that no longer parses sent nothing (readStoredNetworkFirewall).
			const table = readStoredNetworkFirewall({ groups: row.groups, rules: row.rules });
			const current = await tx.securityRuleSetVersion.findFirst({ where: { databaseConfigId }, orderBy: { version: "desc" } });
			const set = current ? storedRuleSet(current.rules) : emptyRuleSet();
			const taken = new Set(set.rules.map((r) => r.id));
			const at = new Date().toISOString();
			const moved = table.rules.map((r) => ({ ...engineRuleOf(r, taken, m.SR_EDGE_FIREWALL_IMPORTED_NAME), changedAt: at, changedByUserId: userId }));
			if (moved.length) {
				const parsed = parseRuleSet({ ...set, rules: [...set.rules, ...moved] });
				if (!parsed.ok) throw new RuleImportError(parsed.problem);
				const saved = await writeVersion(tx, databaseConfigId, parsed.set, storedAppRoutes(current?.appRoutes ?? {}), {
					userId,
					change: "imported",
					source: "import",
					comment: m.SR_EDGE_FIREWALL_IMPORTED_COMMENT(moved.length),
					baseHash: current?.hash ?? EMPTY_HASH,
				});
				await tx.edgeNetworkFirewallSettings.update({ where: { databaseConfigId }, data: { rules: [], rulesMovedAt: new Date() } });
				return { imported: moved.length, skipped: raw.length - moved.length, version: saved.version };
			}
			// Nothing in it parses (Edge never got it): left as it is, for a person to see, never dropped.
			return { imported: 0, skipped: raw.length, version: 0 };
		});
	} catch (err) {
		if (err instanceof StaleRuleSetError || (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) return { imported: 0, skipped: 0 };
		throw err;
	}
	if (!result.version) return { imported: 0, skipped: result.skipped };
	invalidateDelivery(databaseConfigId);
	await recordAuditEvent({
		action: "security_rules.import",
		category: "change",
		targetType: "environment",
		targetId: databaseConfigId,
		metadata: { tenantId: databaseConfigId, version: result.version, imported: result.imported, skipped: result.skipped, from: "edge_network_firewall" },
	}).catch(() => undefined);
	return { imported: result.imported, skipped: result.skipped };
}

/** The import, where a failure must not stop the read or the policy: the old stores stay in force and it runs again next time. */
export async function importQuietly(databaseConfigId: string, userId: string | null = null): Promise<ImportResult | null> {
	try {
		return await importLegacyRules(databaseConfigId, userId);
	} catch (err) {
		consoleLog(`Security rules: custom rules not imported yet (${err instanceof RuleImportError ? err.problem : err instanceof Error ? err.name : "error"})`);
		return null;
	}
}
