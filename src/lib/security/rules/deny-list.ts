import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
// SHIELD: fast delivery — a block made here is checked for again at once on this server.
import { invalidateDelivery } from "@/lib/platform/response-rules/delivery-cache";
import { importLegacyRules } from "./import";
import { emptyTarget, parseRuleSet, type SecurityRule } from "./model";
import { StaleRuleSetError, getRuleSet, writeVersion } from "./store";

// SHIELD: security rules engine — "Block this IP" (and its undo) as a change
// of the rule set: the address joins the Edge deny list rule (the WAF
// settings' deny list, imported; created at the end of the set when there is
// none), as a new version with a comment. Like the block it replaces, it is a
// quick action: it does not wait for change control. Removing an address
// takes it out of every Edge deny list rule.

export const DENY_LIST_RULE_ID = "edge-deny-list";

const isDenyList = (r: SecurityRule) => r.threat.kind === "edge_entry" && r.threat.entry.type === "access" && r.threat.entry.list === "deny";
const cidrsOf = (r: SecurityRule) => (r.threat.kind === "edge_entry" && r.threat.entry.type === "access" ? r.threat.entry.cidrs : []);
const withCidrs = (r: SecurityRule, cidrs: string[]): SecurityRule => ({ ...r, threat: { kind: "edge_entry", entry: { type: "access", list: "deny", cidrs } } });

/**
 * Changes the rule set's Edge deny list. `change` gets the addresses in force
 * and returns the new ones (the same array: nothing to change), or a refusal.
 */
export async function editRuleSetDenyList<R extends string>(
	databaseConfigId: string,
	userId: string,
	change: (deny: string[]) => string[] | { refused: R },
	comment: string
): Promise<{ changed: boolean } | { reason: R }> {
	await importLegacyRules(databaseConfigId, userId);
	for (let attempt = 0; attempt < 3; attempt++) {
		const current = await getRuleSet(databaseConfigId);
		const lists = current.set.rules.filter(isDenyList);
		const deny = lists.flatMap(cidrsOf);
		const next = change(deny);
		if (!Array.isArray(next)) return { reason: next.refused };
		if (next === deny) return { changed: false };
		const keep = new Set(next);
		let added = next.filter((a) => !deny.includes(a));
		const at = new Date().toISOString();
		const rules = current.set.rules.flatMap((r) => {
			if (!isDenyList(r)) return [r];
			const cidrs = [...cidrsOf(r).filter((a) => keep.has(a)), ...added];
			added = [];
			const same = cidrs.length === cidrsOf(r).length && cidrs.every((a, i) => a === cidrsOf(r)[i]);
			return same ? [r] : cidrs.length ? [{ ...withCidrs(r, cidrs), changedAt: at, changedByUserId: userId }] : [];
		});
		if (added.length) {
			rules.push({
				id: rules.some((r) => r.id === DENY_LIST_RULE_ID) ? `${DENY_LIST_RULE_ID}-${Date.now().toString(36)}` : DENY_LIST_RULE_ID,
				name: getMessage().SR_IMPORTED_NAMES.deny,
				enabled: true,
				threat: { kind: "edge_entry", entry: { type: "access", list: "deny", cidrs: added } },
				source: { kind: "any" },
				target: emptyTarget(),
				action: { type: "block" },
				enforcedAt: "edge",
				note: "",
				changedAt: at,
				changedByUserId: userId,
			});
		}
		const parsed = parseRuleSet({ ...current.set, rules });
		if (!parsed.ok) throw new Error("The deny list change made the rule set invalid.");
		try {
			await prisma.$transaction((tx) =>
				writeVersion(tx, databaseConfigId, parsed.set, current.appRoutes, { userId, change: "updated", source: "direct", comment, baseHash: current.hash })
			);
		} catch (err) {
			if (err instanceof StaleRuleSetError || (err as { code?: string })?.code === "P2002") continue;
			throw err;
		}
		invalidateDelivery(databaseConfigId);
		return { changed: true };
	}
	throw new StaleRuleSetError();
}
