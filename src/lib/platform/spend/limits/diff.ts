import type { LimitRow } from "@/lib/platform/spend/types";

// What changed between the spend limits a connector stored last time and what
// the vendor reports now. Vendors keep no history of a limit and send no
// webhook when an administrator changes one, so a change is what two syncs
// disagree on: Jane's $500 last sync and $750 this one.
//
// Nothing here reaches a database; store.ts applies the result.

export type StoredLimit = {
	id: string;
	scopeType: string;
	scopeId: string;
	period: string;
	amount: number | null;
	origin: string;
	removedAt: Date | null;
};

export type LimitChangeKind = "added" | "changed" | "removed";

export type LimitChange = {
	kind: LimitChangeKind;
	key: string;
	/** The stored row it is about; absent for a limit seen for the first time. */
	storedId?: string;
	amountBefore: number | null;
	amountAfter: number | null;
	originBefore: string | null;
	originAfter: string | null;
};

export const limitKey = (l: { scopeType: string; scopeId: string; period: string }) => `${l.scopeType}\u0000${l.scopeId}\u0000${l.period}`;

/** Amounts are compared in cents: a vendor's float noise is not a change. */
const cents = (amount: number | null) => (amount === null ? null : Math.round(amount * 100));

export const sameAmount = (a: number | null, b: number | null) => cents(a) === cents(b);

/**
 * The limits that appeared, moved or went.
 *
 * `baseline` is the connector's first read: everything is new to Shield360,
 * not new in the vendor, so nothing is reported as added. A limit the vendor
 * lists twice (the same scope and period) counts once, the last one winning.
 */
export function diffLimits(stored: StoredLimit[], fresh: LimitRow[], baseline: boolean): LimitChange[] {
	const before = new Map(stored.map((s) => [limitKey(s), s]));
	const now = new Map(fresh.map((f) => [limitKey(f), f]));
	const changes: LimitChange[] = [];

	for (const [key, row] of Array.from(now.entries())) {
		const old = before.get(key);
		if (!old || old.removedAt) {
			if (baseline) continue;
			changes.push({
				kind: "added",
				key,
				storedId: old?.id,
				amountBefore: null,
				amountAfter: row.amount,
				originBefore: null,
				originAfter: row.origin,
			});
			continue;
		}
		if (!sameAmount(old.amount, row.amount) || old.origin !== row.origin) {
			changes.push({
				kind: "changed",
				key,
				storedId: old.id,
				amountBefore: old.amount,
				amountAfter: row.amount,
				originBefore: old.origin,
				originAfter: row.origin,
			});
		}
	}

	for (const [key, old] of Array.from(before.entries())) {
		if (old.removedAt || now.has(key)) continue;
		changes.push({
			kind: "removed",
			key,
			storedId: old.id,
			amountBefore: old.amount,
			amountAfter: null,
			originBefore: old.origin,
			originAfter: null,
		});
	}
	return changes;
}

/** The key of the period a threshold alert belongs to, so each is raised once per period. */
export function limitPeriodKey(period: string, now: Date, resetsAt: string | null): string {
	const iso = now.toISOString();
	if (period === "monthly") return iso.slice(0, 7);
	if (period === "daily") return iso.slice(0, 10);
	if (period === "yearly") return iso.slice(0, 4);
	if (period === "quarterly") return `${iso.slice(0, 4)}-Q${Math.floor(now.getUTCMonth() / 3) + 1}`;
	// Weekly, custom or rolling: the vendor's reset date names the period, when it gives one.
	return resetsAt ? `until-${resetsAt.slice(0, 10)}` : "total";
}

export const LIMIT_THRESHOLDS = [80, 100] as const;

/**
 * The thresholds a limit has newly crossed this period. A limit of 0 or none
 * has nothing to cross; a spend the vendor did not report crosses nothing.
 */
export function crossedThresholds(amount: number | null, spent: number | null, alerted: number[]): number[] {
	if (amount === null || amount <= 0 || spent === null) return [];
	const percent = (spent / amount) * 100;
	return LIMIT_THRESHOLDS.filter((t) => percent >= t && !alerted.includes(t));
}
