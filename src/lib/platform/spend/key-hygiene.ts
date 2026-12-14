import { readCollector } from "@/lib/platform/collector/queries";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { DIRECTORY_PEOPLE_TABLE } from "@/lib/platform/identity/table-details";
import { observedKeys } from "@/lib/platform/spend/attribution";
import { keyHintToken, matchKeys, type HintHashes } from "@/lib/platform/spend/key-hints";
import { VENDOR_COSTS_TABLE, VENDOR_KEYS_TABLE } from "@/lib/platform/spend/table-details";
import { AI_SOURCES } from "./types";

// Which AI vendor keys should not still be live?
//
// A key is a standing credential: it keeps working after the person who made
// it leaves and after the app that used it is switched off. The vendors list
// every key with what they know about it, the directory says who still works
// here, and the bills say when each key last spent anything. Put together they
// find the keys nobody would miss.
//
// Nothing here is a guess dressed up as a fact. A key is called stale only
// when there is evidence covering the period: the vendor's own last-used date,
// or billing history that reaches back far enough to show the silence.

export type KeyIssue =
	/** The directory has the owner, and their account is disabled. */
	| "owner-disabled"
	/** A directory is connected and does not know the owner at all. */
	| "owner-not-in-directory"
	/** Last used longer ago than the stale threshold. */
	| "stale"
	/** No use at all since it was created, or since billing history begins. */
	| "never-used"
	/** The vendor names no owner, and no reporting computer uses it. */
	| "unowned";

export type Severity = "high" | "medium" | "low";

export type KeyHygieneItem = {
	keyId: string;
	source: string;
	product: string;
	name: string;
	/** The key's hint fingerprint token (`[key_hint:fp_xxxxxxxx]`), never a character of it. */
	token: string;
	project: string;
	ownerEmail: string;
	ownerName: string;
	createdAt: string | null;
	/** The latest of the vendor's last-used date and the last day the key was billed. */
	lastActivity: string | null;
	issues: KeyIssue[];
	severity: Severity;
};

export type KeyHygiene = {
	/** Whether any connector has listed keys yet. */
	connected: boolean;
	/** Whether a directory is connected, so owners can be checked. */
	directoryConnected: boolean;
	/** Live keys looked at. */
	checked: number;
	staleAfterDays: number;
	items: KeyHygieneItem[];
};

/** A key as a vendor lists it, with the columns the checks need. */
export type ListedKey = {
	source: string;
	keyId: string;
	product: string;
	name: string;
	/** Keyed hashes of the vendor's hint (key-hints.ts); "" before the first hashed sync. */
	hintHash: string;
	shapeHash: string;
	project: string;
	ownerEmail: string;
	ownerName: string;
	status: string;
	createdAt: string | null;
	lastUsedAt: string | null;
};

export type HygieneEvidence = {
	keys: ListedKey[];
	/** Last day each key was billed anything, YYYY-MM-DD. */
	lastBilled: Map<string, string>;
	/** First day of billing history held for each source, YYYY-MM-DD. */
	historySince: Map<string, string>;
	/** Directory people by lower-cased UPN and email: whether the account is enabled. */
	people: Map<string, boolean>;
	/** Hint hashes of the keys reporting computers were seen using. */
	observed: HintHashes[];
};

export const STALE_AFTER_DAYS = 90;
/** A new key gets this long to be put to use before it is called unused. */
export const NEW_KEY_GRACE_DAYS = 30;

/** Sources whose key listing carries a last-used date of its own. */
const REPORTS_LAST_USE = new Set(["openai_costs"]);

/** Statuses meaning the vendor will no longer accept the key. */
const NOT_LIVE = new Set(["inactive", "archived", "revoked", "disabled", "expired", "deleted"]);

/** Whether the vendor still accepts a key with this status. Shared with the AI inventory. */
export const isLiveKeyStatus = (status: string) => !NOT_LIVE.has((status || "").trim().toLowerCase());

const SEVERITY: Record<KeyIssue, Severity> = {
	"owner-disabled": "high",
	"owner-not-in-directory": "medium",
	stale: "medium",
	"never-used": "medium",
	unowned: "low",
};
const RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

const DAY_MS = 86_400_000;

function time(value: string | null | undefined): number | null {
	if (!value || value === "\\N") return null;
	const t = new Date(value.length === 10 ? `${value}T00:00:00Z` : value.replace(" ", "T") + (/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? "" : "Z")).getTime();
	return Number.isFinite(t) ? t : null;
}

const iso = (t: number | null) => (t === null ? null : new Date(t).toISOString());

/** What is wrong with each live key, worst first. Keys with nothing wrong are left out. */
export function assessKeys(evidence: HygieneEvidence, now: Date, staleAfterDays = STALE_AFTER_DAYS): KeyHygieneItem[] {
	const nowMs = now.getTime();
	const directoryConnected = evidence.people.size > 0;
	const items: KeyHygieneItem[] = [];
	const seen = matchKeys(evidence.keys, evidence.observed);

	for (const key of evidence.keys) {
		if (!isLiveKeyStatus(key.status)) continue;
		const issues: KeyIssue[] = [];

		const owner = key.ownerEmail.trim().toLowerCase();
		if (owner && directoryConnected) {
			const enabled = evidence.people.get(owner);
			if (enabled === false) issues.push("owner-disabled");
			else if (enabled === undefined) issues.push("owner-not-in-directory");
		}

		const used = time(key.lastUsedAt);
		const billed = time(evidence.lastBilled.get(key.keyId));
		const last = used !== null && billed !== null ? Math.max(used, billed) : (used ?? billed);
		const created = time(key.createdAt);

		if (last !== null) {
			if (nowMs - last > staleAfterDays * DAY_MS) issues.push("stale");
		} else {
			// Silence counts only over a period something would have recorded use:
			// the vendor's own last-used date covers the key's whole life; billing
			// covers only as far back as the history held.
			const history = time(evidence.historySince.get(key.source));
			const since = REPORTS_LAST_USE.has(key.source)
				? created
				: history !== null && created !== null
					? Math.max(history, created)
					: history;
			if (since !== null && nowMs - since > NEW_KEY_GRACE_DAYS * DAY_MS) issues.push("never-used");
		}

		const observed = (seen.get(key)?.length ?? 0) > 0;
		if (!owner && !key.ownerName.trim() && !observed) issues.push("unowned");

		if (!issues.length) continue;
		items.push({
			keyId: key.keyId,
			source: key.source,
			product: key.product,
			name: key.name,
			token: keyHintToken(key.hintHash),
			project: key.project,
			ownerEmail: key.ownerEmail,
			ownerName: key.ownerName,
			createdAt: iso(created),
			lastActivity: iso(last),
			issues,
			severity: issues.map((issue) => SEVERITY[issue]).sort((a, b) => RANK[a] - RANK[b])[0],
		});
	}

	return items.sort(
		(a, b) =>
			RANK[a.severity] - RANK[b.severity] ||
			(time(a.lastActivity) ?? 0) - (time(b.lastActivity) ?? 0) ||
			a.keyId.localeCompare(b.keyId)
	);
}

const text = (value: unknown) => (value === null || value === undefined || value === "\\N" ? "" : String(value));
const nullable = (value: unknown) => text(value) || null;

/** Reads the evidence for one tenant and assesses every live key. */
export async function keyHygiene(tenantId: string, now = new Date()): Promise<KeyHygiene> {
	const t = tenantPredicate(tenantId);
	const [keys, billed, history, people, observed] = await Promise.all([
		readCollector<Record<string, unknown>>(
			`SELECT source, key_id, product, name, hint_hash, shape_hash, project, owner_email, owner_name, status,
				toString(created_at) AS created_at, toString(last_used_at) AS last_used_at
			FROM ${VENDOR_KEYS_TABLE} FINAL WHERE ${t}`,
			tenantId
		).catch(() => []),
		readCollector<Record<string, unknown>>(
			`SELECT key_id, toString(max(day)) AS day FROM ${VENDOR_COSTS_TABLE} FINAL
			WHERE ${t} AND key_id != '' AND amount > 0 GROUP BY key_id`,
			tenantId
		).catch(() => []),
		readCollector<Record<string, unknown>>(
			`SELECT source, toString(min(day)) AS day FROM ${VENDOR_COSTS_TABLE} FINAL
			WHERE ${t} AND ${AI_SOURCES} GROUP BY source`,
			tenantId
		).catch(() => []),
		readCollector<Record<string, unknown>>(
			`SELECT lower(upn) AS upn, lower(email) AS email, max(enabled) AS enabled
			FROM ${DIRECTORY_PEOPLE_TABLE} FINAL WHERE ${t} GROUP BY upn, email`,
			tenantId
		).catch(() => []),
		observedKeys(tenantId, { start: new Date(now.getTime() - STALE_AFTER_DAYS * DAY_MS), end: now }).catch(() => []),
	]);

	const directory = new Map<string, boolean>();
	for (const row of people) {
		const enabled = Number(row.enabled) === 1;
		for (const id of [text(row.upn), text(row.email)]) {
			// Enabled wins: someone listed twice is still here if either account is live.
			if (id) directory.set(id, enabled || directory.get(id) === true);
		}
	}

	const listed: ListedKey[] = keys.map((row) => ({
		source: text(row.source),
		keyId: text(row.key_id),
		product: text(row.product),
		name: text(row.name),
		hintHash: text(row.hint_hash),
		shapeHash: text(row.shape_hash),
		project: text(row.project),
		ownerEmail: text(row.owner_email),
		ownerName: text(row.owner_name),
		status: text(row.status),
		createdAt: nullable(row.created_at),
		lastUsedAt: nullable(row.last_used_at),
	}));
	const live = listed.filter((key) => isLiveKeyStatus(key.status));

	return {
		connected: listed.length > 0,
		directoryConnected: directory.size > 0,
		checked: live.length,
		staleAfterDays: STALE_AFTER_DAYS,
		items: assessKeys(
			{
				keys: listed,
				lastBilled: new Map(billed.map((row) => [text(row.key_id), text(row.day)])),
				historySince: new Map(history.map((row) => [text(row.source), text(row.day)])),
				people: directory,
				observed,
			},
			now
		),
	};
}
