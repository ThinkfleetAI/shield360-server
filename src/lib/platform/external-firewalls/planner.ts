import { createHash } from "crypto";
import { ENTRY_KEY, OWNED_MARK, type Actor, type FirewallAction } from "./model";
import type { DesiredEntry, Plan, RemoteRule } from "./connectors/types";

// SHIELD: external firewalls — what a firewall needs so it holds exactly the
// Shield360 entries in force: add the missing ones, remove owned ones nothing
// asks for any more (expired, undone) and owned duplicates (a create that was
// retried after a timeout). A rule without Shield360's mark and a valid key
// is never in the plan, whatever it says.

/** The same block always gets the same key: re-sending it changes nothing. */
export function entryKey(actor: Actor, action: FirewallAction, paths: readonly string[]): string {
	const canonical = JSON.stringify([actor.kind, actor.value.toLowerCase(), action, Array.from(new Set(paths)).sort()]);
	return createHash("sha256").update(canonical).digest("hex").slice(0, 16);
}

/** The key in an owned name or description: `shield360<sep><key>…`. Null when it is not Shield360's. */
export function ownedKey(text: string | undefined | null): string | null {
	if (!text || !text.startsWith(OWNED_MARK)) return null;
	const rest = text.slice(OWNED_MARK.length).replace(/^[-:_ ]/, "");
	const key = rest.slice(0, 16);
	return ENTRY_KEY.test(key) ? key : null;
}

export function planEntries(desired: DesiredEntry[], remote: RemoteRule[]): Plan {
	const want = new Map(desired.map((d) => [d.key, d]));
	const have = new Map<string, RemoteRule>();
	const remove: RemoteRule[] = [];
	for (const rule of remote) {
		if (!rule.owned || !rule.key || !ENTRY_KEY.test(rule.key)) continue;
		if (have.has(rule.key) || !want.has(rule.key)) remove.push(rule);
		else have.set(rule.key, rule);
	}
	const add = Array.from(want.values()).filter((d) => !have.has(d.key));
	return { add, remove };
}

/** The lowest free priorities at or above a base, skipping those taken. */
export function freePriorities(taken: Iterable<number>, base: number, count: number, max = Number.MAX_SAFE_INTEGER): number[] {
	const used = new Set(taken);
	const out: number[] = [];
	for (let p = base; out.length < count && p <= max; p++) if (!used.has(p)) out.push(p);
	return out;
}

/** An address as a CIDR, the form every provider wants. */
export function asCidr(address: string): string {
	if (address.includes("/")) return address;
	return address.includes(":") ? `${address}/128` : `${address}/32`;
}
