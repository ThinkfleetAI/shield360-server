import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { ch, num, readCollector, Window } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { keyHintToken, matchKeys, parseKeyPrints } from "@/lib/platform/spend/key-hints";
import { VENDOR_COSTS_TABLE, VENDOR_KEYS_TABLE } from "@/lib/platform/spend/table-details";
import { AI_SOURCES, NOT_PLAN_USAGE_SOURCES } from "./types";

// Whose spend is it?
//
// An app that calls an API directly tells nobody what it spent — the tokens
// are inside its own process. But the vendor knows which API key spent the
// money, and the collector sees which key each process on each machine uses.
// Matching the two attributes a real bill to a person and an app without
// changing a line of that app's code, and without a proxy.
//
// Keys are matched on keyed hashes of the vendor-visible hint (provider, family
// prefix, last four) that the collector computes over the key it saw and the
// platform computes over the hint the vendor lists (see key-hints.ts). Neither
// side stores any character of a key, and nothing here can reconstruct one.

export type KeyUse = { userName: string; hostName: string; process: string; lastSeen: string };

export type AttributedKey = {
	keyId: string;
	product: string;
	/** The key's name at the vendor, when it has one. */
	name: string;
	/** The key's hint fingerprint token, `[key_hint:fp_xxxxxxxx]`, or `[key_hint]` before it is hashed. */
	token: string;
	project: string;
	/** The vendor's own owner for the key (OpenAI names the member). */
	ownerEmail: string;
	amount: number;
	/** Days the key spent anything, and the models it spent on. */
	days: number;
	models: string[];
	/** Who and what was seen using this key, from the machines that report. */
	uses: KeyUse[];
	/** vendor: the vendor named an owner. observed: matched to machines. none. */
	attribution: "vendor" | "observed" | "none";
};

export type KeyAttribution = {
	/** Whether any connector has listed keys yet. */
	connected: boolean;
	total: number;
	attributed: number;
	keys: AttributedKey[];
	/** Spend the vendor reported against no key at all (console use, shared workspaces). */
	unkeyed: number;
	/** Keys seen on machines that no connected vendor account lists. */
	unknownKeys: { provider: string; variable: string; token: string; uses: KeyUse[] }[];
};

export type Observed = { provider: string; variable: string; hintHash: string; shapeHash: string; uses: KeyUse[] };

/** Every API key the machines reported, with who and what used it. */
export async function observedKeys(tenantId: string, window: Window): Promise<Observed[]> {
	// SHIELD: the aggregate is named seen_at, not last_seen. Named after the
	// column, ClickHouse read the WHERE filter on last_seen as the aggregate
	// and refused the query (ILLEGAL_AGGREGATION), and the catch below turned
	// that into "no keys seen" — so attribution and key hygiene saw none.
	const rows = await readCollector<{ provider: string; process: string; user_name: string; host_name: string; fingerprints: string; seen_at: string }>(
		`SELECT provider, process, user_name, host_name, key_fingerprints AS fingerprints, toString(max(last_seen)) AS seen_at
		FROM ${COLLECTOR_TABLES.networkObservations} FINAL
		WHERE ${tenantPredicate(tenantId)} AND last_seen >= ${ch(window.start)} AND key_fingerprints != ''
		GROUP BY provider, process, user_name, host_name, fingerprints
		ORDER BY seen_at DESC LIMIT 2000`,
		tenantId
	).catch(() => []);

	const byKey = new Map<string, Observed>();
	for (const row of rows) {
		// Hashed prints only: what older collectors sent (a hint and last four)
		// is neither matched on nor shown.
		for (const print of parseKeyPrints(row.fingerprints)) {
			const id = `${print.hintHash}|${print.shapeHash}`;
			const entry = byKey.get(id) ?? { provider: print.provider || row.provider, variable: print.variable, hintHash: print.hintHash, shapeHash: print.shapeHash, uses: [] };
			if (!entry.uses.some((u) => u.userName === row.user_name && u.hostName === row.host_name && u.process === row.process)) {
				entry.uses.push({ userName: row.user_name, hostName: row.host_name, process: row.process, lastSeen: row.seen_at });
			}
			byKey.set(id, entry);
		}
	}
	return Array.from(byKey.values());
}

/** What each API key spent in the window, whose it is, and where it is used. */
export async function attributeKeySpend(tenantId: string, window: Window): Promise<KeyAttribution> {
	const t = tenantPredicate(tenantId);
	const day = (d: Date) => esc(d.toISOString().slice(0, 10));
	const [spend, listed, observed] = await Promise.all([
		// SHIELD: plan-usage bills (Claude Enterprise) belong to members, not keys; they are not unkeyed spend.
		readCollector<{ key_id: string; product: string; amount: number; days: number; models: string[] }>(
			`SELECT key_id, any(product) AS product, sum(amount) AS amount, uniqExact(day) AS days, groupUniqArrayIf(10)(item, item != '') AS models
			FROM ${VENDOR_COSTS_TABLE} FINAL
			WHERE ${t} AND ${AI_SOURCES} AND ${NOT_PLAN_USAGE_SOURCES} AND item != 'seats' AND day >= '${day(window.start)}' AND day <= '${day(window.end)}'
			GROUP BY key_id`,
			tenantId
		).catch(() => []),
		readCollector<{ key_id: string; product: string; name: string; hint_hash: string; shape_hash: string; project: string; owner_email: string }>(
			`SELECT key_id, product, name, hint_hash, shape_hash, project, owner_email FROM ${VENDOR_KEYS_TABLE} FINAL WHERE ${t}`,
			tenantId
		).catch(() => []),
		observedKeys(tenantId, window),
	]);

	const byId = new Map(listed.map((k) => [k.key_id, k]));
	const hashed = listed.map((k) => ({ ...k, hintHash: k.hint_hash || "", shapeHash: k.shape_hash || "" }));
	const matches = matchKeys(hashed, observed);
	const usesOf = new Map(hashed.map((k) => [k.key_id, matches.get(k) ?? []]));
	const matchedObserved = new Set<Observed>(Array.from(matches.values()).flat());
	const keys: AttributedKey[] = [];
	let unkeyed = 0;
	let total = 0;
	let attributed = 0;

	for (const row of spend) {
		const amount = num(row.amount);
		total += amount;
		if (!row.key_id) {
			unkeyed += amount;
			continue;
		}
		const listing = byId.get(row.key_id);
		const uses: KeyUse[] = (usesOf.get(row.key_id) ?? []).flatMap((candidate) => candidate.uses);
		const attribution: AttributedKey["attribution"] = uses.length ? "observed" : listing?.owner_email ? "vendor" : "none";
		if (attribution !== "none") attributed += amount;
		keys.push({
			keyId: row.key_id,
			product: listing?.product || row.product || "",
			name: listing?.name || "",
			token: keyHintToken(listing?.hint_hash),
			project: listing?.project || "",
			ownerEmail: listing?.owner_email || "",
			amount,
			days: num(row.days),
			models: row.models || [],
			uses,
			attribution,
		});
	}

	// Keys seen on machines that no connected account lists: someone is using
	// a key from an account Shield360 cannot see the bill for.
	const unknownKeys = observed
		.filter((o) => !matchedObserved.has(o))
		.map((o) => ({ provider: o.provider, variable: o.variable, token: keyHintToken(o.hintHash), uses: o.uses }));

	return {
		connected: listed.length > 0,
		total: Math.round(total * 100) / 100,
		attributed: Math.round(attributed * 100) / 100,
		keys: keys.sort((a, b) => b.amount - a.amount),
		unkeyed: Math.round(unkeyed * 100) / 100,
		unknownKeys,
	};
}

/** What each person spent on API keys, for the per-person cost views. */
export function spendByPerson(attribution: KeyAttribution): { userName: string; amount: number; keys: number }[] {
	const people = new Map<string, { amount: number; keys: number }>();
	for (const key of attribution.keys) {
		// A key used by several people is split between them: the vendor cannot
		// say who made which call, and pretending otherwise would be a guess.
		const names = Array.from(new Set(key.uses.map((u) => u.userName).filter(Boolean)));
		const owners = names.length ? names : key.ownerEmail ? [key.ownerEmail] : [];
		if (!owners.length) continue;
		for (const name of owners) {
			const entry = people.get(name) ?? { amount: 0, keys: 0 };
			entry.amount += key.amount / owners.length;
			entry.keys += 1;
			people.set(name, entry);
		}
	}
	return Array.from(people.entries())
		.map(([userName, v]) => ({ userName, amount: Math.round(v.amount * 100) / 100, keys: v.keys }))
		.sort((a, b) => b.amount - a.amount);
}
