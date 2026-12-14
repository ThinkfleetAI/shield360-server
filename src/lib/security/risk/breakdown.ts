import {
	basePoints,
	decayFactor,
	FACTORS_BY_TYPE,
	HALF_LIFE_HOURS,
	RISK_CATEGORIES,
	LOOKBACK_DAYS,
	riskBand,
	scoreEntities,
	scoreOf,
	type EntityType,
	type RiskCategory,
	type RiskSignal,
	type Severity,
	type SignalSource,
} from "./score";

// SHIELD: risk drill-down — every point of a risk score traced back to the
// record it came from. Pure and client-safe: the store reads the signals
// (bounded, the same reads as a scoring pass), this explains them.
//
//   breakdown   one entity's score: each factor (category) with its share,
//               and each contributing item (an alert, an automatic response,
//               a case) with its base points, what is left after decay and
//               how many score points it adds today
//   trend       the score at the end of each of the last TREND_DAYS days,
//               with how many items arrived and aged out in each day
//   changes     what changed in one window: the items that arrived, the items
//               that aged out of the lookback, and (environment-wide) the
//               entities whose band moved
//   factors     every factor that can count for the entity's type, with its
//               points today, how many items count and how many arrived on
//               each trend day (zero when the type has none, said plainly)
//   records     the entity's items in one window (default: the lookback),
//               optionally one factor, newest first, each with the detail
//               page of its record
//
// Every list is capped (DRILL_LIMITS) and says how many it left out.

const DAY_MS = 86_400_000;
export const TREND_DAYS = 7;
/** Signals a drill-down reads: the lookback plus the trend window, so the first trend day is scored with its whole lookback. */
export const DRILL_READ_DAYS = LOOKBACK_DAYS + TREND_DAYS;

export const DRILL_LIMITS = { itemsPerFactor: 50, changes: 100, movers: 50, related: 20, records: 100 } as const;

export const RISK_ITEM_API = "/api/security/risk/items";
export const RISK_BREAKDOWN_API = "/api/security/risk/breakdown";
export const RISK_TREND_API = "/api/security/risk/trend";
export const RISK_RECORDS_API = "/api/security/risk/records";

export type RiskItem = {
	source: SignalSource;
	id: string;
	kind: string;
	title: string;
	category: RiskCategory;
	severity: Severity | null;
	confidence: number | null;
	at: string;
	/** Points when it happened. */
	base: number;
	/** Points still counting at the moment of the breakdown, after decay. */
	remaining: number;
	/** Score points it adds (its share of the score); 0 once aged out. */
	adds: number;
	/** When it stops counting (LOOKBACK_DAYS after it happened). */
	agesOutAt: string;
	entityType: EntityType;
	entityKey: string;
	label: string;
	/** SHIELD: risk drill-down — the record's own detail page (alert, response rule, case), when known. */
	href: string | null;
	/** The raw security event behind an alert (event replay), when it names one. */
	eventHref: string | null;
};

export type FactorBreakdown = { category: RiskCategory; points: number; share: number; signals: number; latestAt: string; items: RiskItem[]; more: number };

export type EntityBreakdown = {
	entityType: EntityType;
	entityKey: string;
	label: string;
	score: number;
	/** Decayed raw points before the 0-100 curve. */
	raw: number;
	at: string;
	factors: FactorBreakdown[];
};

export type TrendPoint = { from: string; to: string; score: number; added: number; agedOut: number };
export type EnvTrendPoint = { from: string; to: string; high: number; medium: number; total: number; top: number; added: number; agedOut: number };

export type EntityMove = { entityType: EntityType; entityKey: string; label: string; before: number; after: number };
export type RiskChanges = { from: string; to: string; added: RiskItem[]; agedOut: RiskItem[]; addedTotal: number; agedOutTotal: number; movers: EntityMove[] };

const round1 = (n: number) => Math.round(n * 10) / 10;
const matches = (s: RiskSignal, type?: EntityType | null, key?: string | null) => (!type || s.entityType === type) && (!key || s.entityKey === key);

function item(s: RiskSignal, at: number, score: number, raw: number): RiskItem | null {
	if (!s.ref) return null;
	const base = basePoints(s);
	const remaining = s.at.getTime() <= at ? base * decayFactor(at - s.at.getTime()) : 0;
	return {
		source: s.ref.source,
		id: s.ref.id,
		kind: s.ref.kind,
		title: s.ref.title,
		category: s.category,
		severity: s.severity ?? null,
		confidence: typeof s.confidence === "number" ? s.confidence : null,
		at: s.at.toISOString(),
		base,
		remaining: round1(remaining),
		adds: raw > 0 ? round1((score * remaining) / raw) : 0,
		agesOutAt: new Date(s.at.getTime() + LOOKBACK_DAYS * DAY_MS).toISOString(),
		entityType: s.entityType,
		entityKey: s.entityKey,
		label: s.label,
		href: s.ref.href ?? null,
		eventHref: s.ref.eventHref ?? null,
	};
}

/** The signals that count at `at`: happened by then and not yet aged out. */
const live = (signals: readonly RiskSignal[], at: number) => signals.filter((s) => s.at.getTime() <= at && decayFactor(at - s.at.getTime()) > 0);

/** One entity's score at `now`, every factor and every item behind it. Null when nothing counts. */
export function entityBreakdown(signals: readonly RiskSignal[], type: EntityType, key: string, now: Date): EntityBreakdown | null {
	const at = now.getTime();
	const mine = live(signals, at).filter((s) => matches(s, type, key));
	if (!mine.length) return null;
	const raw = mine.reduce((sum, s) => sum + basePoints(s) * decayFactor(at - s.at.getTime()), 0);
	const score = scoreOf(raw);
	if (score <= 0) return null;
	const by = new Map<RiskCategory, RiskSignal[]>();
	for (const s of mine) by.set(s.category, [...(by.get(s.category) ?? []), s]);
	const factors: FactorBreakdown[] = Array.from(by.entries()).map(([category, list]) => {
		const factorRaw = list.reduce((sum, s) => sum + basePoints(s) * decayFactor(at - s.at.getTime()), 0);
		const items = list
			.map((s) => item(s, at, score, raw))
			.filter((i): i is RiskItem => !!i)
			.sort((a, b) => b.adds - a.adds || b.at.localeCompare(a.at));
		return {
			category,
			points: round1((score * factorRaw) / raw),
			share: Math.round((100 * factorRaw) / raw),
			signals: list.length,
			latestAt: new Date(Math.max(...list.map((s) => s.at.getTime()))).toISOString(),
			items: items.slice(0, DRILL_LIMITS.itemsPerFactor),
			more: Math.max(0, items.length - DRILL_LIMITS.itemsPerFactor),
		};
	});
	factors.sort((a, b) => b.points - a.points || a.category.localeCompare(b.category));
	return { entityType: type, entityKey: key, label: mine[0].label, score, raw: round1(raw), at: now.toISOString(), factors };
}

/** Window ends for the last `days` days, oldest first, the last one `now`. */
export function trendWindows(now: Date, days: number = TREND_DAYS): { from: number; to: number }[] {
	const out: { from: number; to: number }[] = [];
	for (let i = days - 1; i >= 0; i--) {
		const to = now.getTime() - i * DAY_MS;
		out.push({ from: to - DAY_MS, to });
	}
	return out;
}

const inWindow = (t: number, w: { from: number; to: number }) => t > w.from && t <= w.to;
const agesOut = (s: RiskSignal) => s.at.getTime() + LOOKBACK_DAYS * DAY_MS;

/** One entity's score at the end of each day, and how many items arrived and aged out that day. */
export function entityTrend(signals: readonly RiskSignal[], type: EntityType, key: string, now: Date, days: number = TREND_DAYS): TrendPoint[] {
	const mine = signals.filter((s) => matches(s, type, key));
	return trendWindows(now, days).map((w) => {
		const raw = live(mine, w.to).reduce((sum, s) => sum + basePoints(s) * decayFactor(w.to - s.at.getTime()), 0);
		return {
			from: new Date(w.from).toISOString(),
			to: new Date(w.to).toISOString(),
			score: scoreOf(raw),
			added: mine.filter((s) => inWindow(s.at.getTime(), w)).length,
			agedOut: mine.filter((s) => inWindow(agesOut(s), w)).length,
		};
	});
}

/** The environment at the end of each day: how many entities were high and medium, the top score, and the items that moved. */
export function environmentTrend(signals: readonly RiskSignal[], now: Date, days: number = TREND_DAYS): EnvTrendPoint[] {
	return trendWindows(now, days).map((w) => {
		const scores = scoreEntities(live(signals, w.to), new Date(w.to));
		return {
			from: new Date(w.from).toISOString(),
			to: new Date(w.to).toISOString(),
			high: scores.filter((e) => riskBand(e.score) === "high").length,
			medium: scores.filter((e) => riskBand(e.score) === "medium").length,
			total: scores.length,
			top: scores[0]?.score ?? 0,
			added: signals.filter((s) => inWindow(s.at.getTime(), w)).length,
			agedOut: signals.filter((s) => inWindow(agesOut(s), w)).length,
		};
	});
}

/**
 * What changed between `from` and `to`: items that arrived, items that aged
 * out, and (when no entity is named) the entities whose score moved, largest
 * move first. Arrived items carry what they add at `to`.
 */
export function riskChanges(signals: readonly RiskSignal[], from: Date, to: Date, type?: EntityType | null, key?: string | null): RiskChanges {
	const w = { from: from.getTime(), to: to.getTime() };
	const mine = signals.filter((s) => matches(s, type, key));
	const rawAt = new Map<string, number>();
	for (const s of live(mine, w.to)) {
		const k = `${s.entityType}|${s.entityKey}`;
		rawAt.set(k, (rawAt.get(k) ?? 0) + basePoints(s) * decayFactor(w.to - s.at.getTime()));
	}
	const asItem = (s: RiskSignal) => {
		const raw = rawAt.get(`${s.entityType}|${s.entityKey}`) ?? 0;
		return item(s, w.to, scoreOf(raw), raw);
	};
	const added = mine
		.filter((s) => inWindow(s.at.getTime(), w))
		.map(asItem)
		.filter((i): i is RiskItem => !!i)
		.sort((a, b) => b.adds - a.adds || b.at.localeCompare(a.at));
	const agedOut = mine
		.filter((s) => inWindow(agesOut(s), w))
		.map(asItem)
		.filter((i): i is RiskItem => !!i)
		.sort((a, b) => b.base - a.base || b.at.localeCompare(a.at));
	let movers: EntityMove[] = [];
	if (!type && !key) {
		const before = new Map(scoreEntities(live(mine, w.from), from).map((e) => [`${e.entityType}|${e.entityKey}`, e]));
		const after = new Map(scoreEntities(live(mine, w.to), to).map((e) => [`${e.entityType}|${e.entityKey}`, e]));
		const keys = new Set([...Array.from(before.keys()), ...Array.from(after.keys())]);
		movers = Array.from(keys)
			.map((k) => {
				const b = before.get(k);
				const a = after.get(k);
				const e = (a ?? b)!;
				return { entityType: e.entityType, entityKey: e.entityKey, label: e.label, before: b?.score ?? 0, after: a?.score ?? 0 };
			})
			.filter((mv) => mv.before !== mv.after)
			.sort((x, y) => Math.abs(y.after - y.before) - Math.abs(x.after - x.before) || x.label.localeCompare(y.label))
			.slice(0, DRILL_LIMITS.movers);
	}
	return {
		from: from.toISOString(),
		to: to.toISOString(),
		added: added.slice(0, DRILL_LIMITS.changes),
		agedOut: agedOut.slice(0, DRILL_LIMITS.changes),
		addedTotal: added.length,
		agedOutTotal: agedOut.length,
		movers,
	};
}

/** How many half-lives an item has decayed through, for the plain-words "why". */
export const halfLivesOf = (at: string, now: Date) => Math.max(0, (now.getTime() - new Date(at).getTime()) / (HALF_LIFE_HOURS * 3_600_000));

// ---------- SHIELD: risk drill-down — the data under the entity's chart ----------

export type FactorDay = { from: string; to: string; count: number };
export type FactorSummary = {
	category: RiskCategory;
	/** Score points it gives today (0 when nothing counts). */
	points: number;
	/** Its share of the raw points today, in percent. */
	share: number;
	/** Items that count today (inside the lookback). */
	count: number;
	latestAt: string | null;
	/** Items that arrived on each of the last TREND_DAYS days, oldest first. */
	trend: FactorDay[];
};

const rawOf = (list: readonly RiskSignal[], at: number) => list.reduce((sum, s) => sum + basePoints(s) * decayFactor(at - s.at.getTime()), 0);

/**
 * Every factor that can count for this entity type (and any other that does),
 * with its points today, its count and its arrivals per trend day. Largest
 * first; factors with nothing stay in the list at zero so the page can say so.
 */
export function entityFactors(signals: readonly RiskSignal[], type: EntityType, key: string, now: Date, days: number = TREND_DAYS): FactorSummary[] {
	const at = now.getTime();
	const mine = signals.filter((s) => matches(s, type, key));
	const counting = live(mine, at);
	const raw = rawOf(counting, at);
	const score = scoreOf(raw);
	const present = new Set(mine.map((s) => s.category));
	const categories = RISK_CATEGORIES.filter((c) => FACTORS_BY_TYPE[type].includes(c) || present.has(c));
	const windows = trendWindows(now, days);
	const order = (c: RiskCategory) => RISK_CATEGORIES.indexOf(c);
	return categories
		.map((category) => {
			const list = counting.filter((s) => s.category === category);
			const all = mine.filter((s) => s.category === category);
			const factorRaw = rawOf(list, at);
			const latest = all.length ? Math.max(...all.map((s) => s.at.getTime())) : null;
			return {
				category,
				points: raw > 0 ? round1((score * factorRaw) / raw) : 0,
				share: raw > 0 ? Math.round((100 * factorRaw) / raw) : 0,
				count: list.length,
				latestAt: latest === null ? null : new Date(latest).toISOString(),
				trend: windows.map((w) => ({ from: new Date(w.from).toISOString(), to: new Date(w.to).toISOString(), count: all.filter((s) => inWindow(s.at.getTime(), w)).length })),
			};
		})
		.sort((a, b) => b.points - a.points || b.count - a.count || order(a.category) - order(b.category));
}

export type RecordWindow = { from: Date; to: Date; category?: RiskCategory | null };
export type EntityRecords = { from: string; to: string; category: RiskCategory | null; items: RiskItem[]; total: number };

/** The default records window: the lookback, ending now. */
export const recordWindow = (now: Date): { from: Date; to: Date } => ({ from: new Date(now.getTime() - LOOKBACK_DAYS * DAY_MS), to: now });

/**
 * The entity's items that happened in (from, to], optionally one factor,
 * newest first and capped at DRILL_LIMITS.records (`total` says how many
 * there were). Each carries what it adds to today's score (0 once aged out)
 * and the detail page of its record.
 */
export function entityRecords(signals: readonly RiskSignal[], type: EntityType, key: string, now: Date, window: RecordWindow): EntityRecords {
	const at = now.getTime();
	const mine = signals.filter((s) => matches(s, type, key));
	const raw = rawOf(live(mine, at), at);
	const score = scoreOf(raw);
	const w = { from: window.from.getTime(), to: window.to.getTime() };
	const items = mine
		.filter((s) => inWindow(s.at.getTime(), w) && (!window.category || s.category === window.category))
		.map((s) => item(s, at, score, raw))
		.filter((i): i is RiskItem => !!i)
		.sort((a, b) => b.at.localeCompare(a.at) || b.adds - a.adds || a.id.localeCompare(b.id));
	return { from: window.from.toISOString(), to: window.to.toISOString(), category: window.category ?? null, items: items.slice(0, DRILL_LIMITS.records), total: items.length };
}
