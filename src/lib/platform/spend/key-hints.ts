import { createHmac } from "crypto";
import { tokenFor } from "@/lib/platform/retention/sensitive";

// Matching an API key a machine uses to the key a vendor bills, on keyed
// hashes rather than characters.
//
// Vendors list each key with a redacted hint (Anthropic `sk-ant-api03-R2D...igAA`,
// OpenAI `sk-abc...def`). What every hint has in common is the provider and
// the key's last four characters; most also start with the key's family
// prefix, a fixed public marker such as `sk-proj-`. Both sides hash exactly
// those parts with the tenant's guard fingerprint key — the collector over
// the key it read (cli/internal/collector/keyprint), the platform over the
// hint a spend connector lists — and only the hashes are kept:
//
//   hintHash  = HMAC-SHA256(key, `${provider}:...${last4}`)            first 16 hex
//   shapeHash = HMAC-SHA256(key, `${provider}:${family}...${last4}`)   first 16 hex
//
// The hint hash is the join; the shape hash only tells apart two keys whose
// hint hashes collide (two keys ending in the same four characters). Without
// the tenant's key there are no hashes: an unkeyed hash of four characters is
// reversed by hashing every candidate. Shared vectors:
// cli/internal/collector/keyprint/testdata/hint-hashes.json.

/** Key family prefixes, longest first. Must match keyprint.knownPrefixes. */
export const KEY_FAMILIES = ["sk-ant-api03-", "sk-ant-admin01-", "sk-ant-", "sk-proj-", "sk-or-v1-", "xai-", "gsk_", "sk-"] as const;

/** The token kind a key hint fingerprint is shown as: `[key_hint:fp_xxxxxxxx]`. */
export const KEY_HINT_KIND = "key_hint";

/** The provider whose keys a spend connector lists. */
export const PROVIDER_OF_SOURCE: Readonly<Record<string, string>> = Object.freeze({
	openai_costs: "openai",
	anthropic_costs: "anthropic",
});

export type HintHashes = { hintHash: string; shapeHash: string };

/** A key a machine reported: where it came from and its hashes, never its characters. */
export type KeyPrint = HintHashes & { provider: string; variable: string };

const TAIL = 4;
const HASH = /^[0-9a-f]{16}$/;
const PROVIDER = /^[a-z0-9_-]{1,32}$/;
const VARIABLE = /^[A-Z0-9_]{1,64}$/;
const NONE: HintHashes = Object.freeze({ hintHash: "", shapeHash: "" });

function keyed(key: string, message: string): string {
	return createHmac("sha256", key).update(message, "utf8").digest("hex").slice(0, 16);
}

/** Keyed hash of a provider and a key's last four characters; "" without a key. */
export function hintHash(key: string | null | undefined, provider: string, last4: string): string {
	if (!key || !provider || last4.length !== TAIL) return "";
	return keyed(key, `${provider}:...${last4}`);
}

/** Keyed hash of a provider, a key's family and its last four; "" without all three and a key. */
export function shapeHash(key: string | null | undefined, provider: string, family: string, last4: string): string {
	if (!key || !provider || !family || last4.length !== TAIL) return "";
	return keyed(key, `${provider}:${family}...${last4}`);
}

/** The longest key family `text` starts with, or "". */
export function familyOf(text: string): string {
	return KEY_FAMILIES.find((family) => text.startsWith(family)) ?? "";
}

/**
 * The hashes of a hint in a vendor's redacted form (`lead...tail`, or the
 * tail alone). The hint itself is used only here and never returned.
 */
export function vendorHintHashes(key: string | null | undefined, provider: string, hint: string): HintHashes {
	const cleaned = String(hint || "").trim();
	if (!key || !provider || !cleaned) return NONE;
	const cut = cleaned.indexOf("...");
	const lead = cut < 0 ? "" : cleaned.slice(0, cut);
	const tail = (cut < 0 ? cleaned : cleaned.slice(cut + 3)).replace(/^[.…*•]+|[.…*•]+$/g, "");
	if (tail.length < TAIL) return NONE;
	const last4 = tail.slice(-TAIL);
	return { hintHash: hintHash(key, provider, last4), shapeHash: shapeHash(key, provider, familyOf(lead), last4) };
}

const text = (value: unknown, re: RegExp) => (typeof value === "string" && re.test(value) ? value : "");

function printsOf(raw: unknown): Record<string, unknown>[] {
	let list: unknown = raw;
	if (typeof raw === "string") {
		if (!raw) return [];
		try {
			list = JSON.parse(raw);
		} catch {
			return [];
		}
	}
	return Array.isArray(list) ? list.filter((p): p is Record<string, unknown> => !!p && typeof p === "object").slice(0, 20) : [];
}

/**
 * The keys a network observation carries, as hashes. Prints from collectors
 * that predate hashing (a `hint` and `last4`) yield nothing here: their
 * characters are never read for display or matching.
 */
export function parseKeyPrints(raw: unknown): KeyPrint[] {
	const out: KeyPrint[] = [];
	for (const p of printsOf(raw)) {
		const hash = text(p.hintHash, HASH);
		if (!hash) continue;
		out.push({ provider: text(p.provider, PROVIDER), variable: text(p.variable, VARIABLE), hintHash: hash, shapeHash: text(p.shapeHash, HASH) });
	}
	return out;
}

/**
 * What ingest keeps of a reported key list: hashed prints only, as JSON, or
 * "" when none remain. A print from an older collector that still carries a
 * hint and last four is hashed here under the tenant's key and its
 * characters dropped; without the key it is dropped whole.
 */
export function normaliseKeyPrints(raw: unknown, key: string | null | undefined): string {
	const out: KeyPrint[] = [];
	for (const p of printsOf(raw)) {
		const provider = text(p.provider, PROVIDER);
		const variable = text(p.variable, VARIABLE);
		let hashes: HintHashes = { hintHash: text(p.hintHash, HASH), shapeHash: text(p.shapeHash, HASH) };
		if (!hashes.hintHash) {
			const hint = typeof p.hint === "string" ? p.hint : "";
			const last4 = typeof p.last4 === "string" ? p.last4 : "";
			hashes = vendorHintHashes(key, provider, hint.includes("...") ? hint : last4 ? `...${last4}` : "");
		}
		if (hashes.hintHash) out.push({ provider, variable, ...hashes });
	}
	return out.length ? JSON.stringify(out) : "";
}

/** How a key is shown: its hint fingerprint token, `[key_hint:fp_xxxxxxxx]`. */
export function keyHintToken(hash: string | null | undefined): string {
	return tokenFor(KEY_HINT_KIND, hash && HASH.test(hash) ? hash : "");
}

/**
 * Which observed keys are which listed key. A listed key and an observed one
 * match when their hint hashes agree; where several listed keys share that
 * hash, the shape hash narrows them when it can. A tie it cannot break
 * matches every tied key, as the vendor's own hints cannot tell them apart.
 */
export function matchKeys<L extends HintHashes, O extends HintHashes>(listed: readonly L[], observed: readonly O[]): Map<L, O[]> {
	const byHint = new Map<string, L[]>();
	for (const key of listed) {
		if (!key.hintHash) continue;
		byHint.set(key.hintHash, [...(byHint.get(key.hintHash) ?? []), key]);
	}
	const out = new Map<L, O[]>();
	for (const o of observed) {
		const candidates = o.hintHash ? (byHint.get(o.hintHash) ?? []) : [];
		const narrowed = candidates.length > 1 && o.shapeHash ? candidates.filter((k) => k.shapeHash === o.shapeHash) : [];
		for (const key of narrowed.length ? narrowed : candidates) out.set(key, [...(out.get(key) ?? []), o]);
	}
	return out;
}

/**
 * ClickHouse: the hint hashes in a network observation's key_fingerprints,
 * one row each (`arrayJoin`); a row without any keeps one empty value so it
 * is not dropped. Legacy prints without hashes contribute nothing.
 */
export const KEY_HASHES_SQL = (column = "key_fingerprints") =>
	`arrayJoin(if(empty(arrayFilter(x -> x != '', arrayMap(x -> JSONExtractString(x, 'hintHash'), JSONExtractArrayRaw(${column})))), [''], arrayFilter(x -> x != '', arrayMap(x -> JSONExtractString(x, 'hintHash'), JSONExtractArrayRaw(${column})))))`;
