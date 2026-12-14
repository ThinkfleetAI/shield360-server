import getMessage from "@/constants/messages";
import {
	VERDICT_RANK,
	allowDecision,
	type BudgetEnforcement,
	type EnforcementRule,
	type SpendDecision,
	type SpendFigure,
	type SpendSubject,
	type SpendVerdict,
} from "@/lib/budgets/enforcement/shared";

// SHIELD: budget enforcement — THE spend decision. One pure function every
// enforcement point's answer comes from: the AI proxy, the coding-agent hooks
// and the browser extension all reach it through GET /api/budgets/decision,
// and per-agent spend limits plug in as one more source of SpendLimits
// (limits.ts) rather than a second decision.
//
//   decideSpend({ subject, estimatedCost, limits, overrides, now })
//     -> { action: allow | warn | throttle | block, reason, … }
//
// For each limit on the subject it carries the last measurement forward to
// now at the run rate (vendor bills lag, so the freshest figure is an
// estimate and is labelled one), adds what this request may cost, and finds
// the strongest rule reached. Throttle and block within the grace margin are
// warnings. An approved override in force lifts the limit for its subject.
// The strictest verdict across limits wins. A limit never measured is not
// enforced: no data is not a reason to stop anyone.
//
// The answer also carries headroomUsd: how much more may be spent before any
// limit on the subject reaches a stricter action. Enforcement points reuse a
// decision for ttlSeconds only while the requests since fit in it, so a large
// request never rides on the allow a small one was given.

export type LimitScope =
	| { kind: "project" }
	| { kind: "person" | "team" | "tool" | "model" | "api_key" | "agent" | "app"; value: string };

export type LimitMeasurement = {
	spent: number;
	measuredAt: string | null;
	periodKey: string;
	periodStart: string;
	periodEnd: string;
	/** Expected cost of a day, from the forecast: what is carried forward from measuredAt. */
	dailyRate: number;
};

export type SpendLimit = {
	id: string;
	/** "budget" for budgets; another source (per-agent limits) names itself. */
	source: string;
	name: string;
	scope: LimitScope;
	/** How the scope reads in a message: "Project", "Person: ana@example.com". */
	scopeLabel: string;
	amount: number;
	enforcement: BudgetEnforcement;
	measurement: LimitMeasurement | null;
	contact: { name: string | null; email: string | null } | null;
};

export type ActiveOverride = {
	id: string;
	limitId: string;
	/** null lifts the limit for everyone it covers. */
	subjectPerson: string | null;
	startsAt: string;
	expiresAt: string;
};

export type DecideInput = {
	subject: SpendSubject;
	/** What the enforcement point says this request may cost, in USD; 0 when it cannot say. */
	estimatedCost: number;
	limits: SpendLimit[];
	overrides: ActiveOverride[];
	now: Date;
	/** Where a person asks for an override of this limit; null when it cannot be asked. */
	overrideUrl?: (limit: SpendLimit, subject: SpendSubject) => string | null;
	ttlSeconds?: number;
};

const DAY_MS = 86_400_000;
const MAX_CARRY_DAYS = 31;
export const DEFAULT_DECISION_TTL_SECONDS = 60;

const same = (a: string | null | undefined, b: string | null | undefined) =>
	!!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/** Whether a limit is on this subject. */
export function limitApplies(scope: LimitScope, subject: SpendSubject): boolean {
	switch (scope.kind) {
		case "project":
			return true;
		case "person":
			return same(scope.value, subject.person);
		case "team":
			return same(scope.value, subject.team);
		case "tool":
			return same(scope.value, subject.tool);
		case "model":
			return same(scope.value, subject.model);
		case "api_key":
			return !!subject.keyId && scope.value === subject.keyId;
		case "agent":
			return same(scope.value, subject.agent);
		// SHIELD: cost per app — a service name is matched exactly, as the traces record it.
		case "app":
			return !!subject.app && scope.value === subject.app.trim();
	}
	return false;
}

const cents = (v: number) => Math.round(v * 100) / 100;
const money = (v: number) => `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The last measurement carried to now at the run rate, unrounded. */
function carriedSpend(meas: LimitMeasurement, now: Date): { measured: number; since: number; rate: number; from: "new_period" | "measurement" | "none" } {
	const rate = Number.isFinite(meas.dailyRate) && meas.dailyRate > 0 ? meas.dailyRate : 0;
	const periodEnd = Date.parse(meas.periodEnd);
	const measuredAt = meas.measuredAt ? Date.parse(meas.measuredAt) : NaN;
	const spent = Number.isFinite(meas.spent) ? meas.spent : 0;
	if (Number.isFinite(periodEnd) && now.getTime() >= periodEnd) {
		// The measurement belongs to a period that has ended: a new one starts at nothing.
		return { measured: 0, since: rate * Math.min(MAX_CARRY_DAYS, (now.getTime() - periodEnd) / DAY_MS), rate, from: "new_period" };
	}
	if (Number.isFinite(measuredAt)) {
		return { measured: spent, since: rate * Math.min(MAX_CARRY_DAYS, Math.max(0, now.getTime() - measuredAt) / DAY_MS), rate, from: "measurement" };
	}
	return { measured: spent, since: 0, rate, from: "none" };
}

/** The percentage a figure is compared with rules at: a tenth of a percent. */
const percentOf = (projected: number, amount: number) => (amount > 0 ? Math.round((projected / amount) * 1000) / 10 : 0);

/** The last measurement carried to now, plus this request: the figure enforcement acts on. */
export function projectSpend(limit: Pick<SpendLimit, "amount" | "measurement">, estimatedCost: number, now: Date): SpendFigure | null {
	const m = getMessage();
	const meas = limit.measurement;
	if (!meas) return null;
	const request = Number.isFinite(estimatedCost) && estimatedCost > 0 ? estimatedCost : 0;
	const trail: string[] = [];
	const { measured, since, rate, from } = carriedSpend(meas, now);
	if (from === "new_period") trail.push(m.BUDGET_TRAIL_NEW_PERIOD(meas.periodKey, money(Number.isFinite(meas.spent) ? meas.spent : 0)));
	else if (from === "measurement") trail.push(m.BUDGET_TRAIL_MEASURED(money(measured), meas.measuredAt!, meas.periodKey));
	if (since > 0) trail.push(m.BUDGET_TRAIL_RUN_RATE(money(rate), money(since)));
	if (request > 0) trail.push(m.BUDGET_TRAIL_REQUEST(money(request)));
	const projected = measured + since + request;
	trail.push(m.BUDGET_TRAIL_ESTIMATE);
	return {
		basis: "estimate",
		amount: limit.amount,
		measured: cents(measured),
		measuredAt: meas.measuredAt,
		sinceMeasured: cents(since),
		request: cents(request),
		projected: cents(projected),
		percent: percentOf(projected, limit.amount),
		periodKey: meas.periodKey,
		trail,
	};
}

/** The strongest rule reached at `percent`, softened to a warning inside the grace margin. */
export function ruleAt(enforcement: BudgetEnforcement, percent: number): { verdict: SpendVerdict; rule: EnforcementRule | null; inGrace: boolean } {
	let best: { verdict: SpendVerdict; rule: EnforcementRule | null; inGrace: boolean } = { verdict: "allow", rule: null, inGrace: false };
	for (const rule of enforcement.rules) {
		if (percent < rule.atPercent) continue;
		const hard = rule.action !== "warn";
		const inGrace = hard && percent < rule.atPercent + enforcement.gracePercent;
		const verdict: SpendVerdict = inGrace ? "warn" : rule.action;
		if (VERDICT_RANK[verdict] > VERDICT_RANK[best.verdict] || (VERDICT_RANK[verdict] === VERDICT_RANK[best.verdict] && inGrace && !best.inGrace)) {
			best = { verdict, rule, inGrace };
		}
	}
	return best;
}

/**
 * What may still be spent, in USD, before this limit reaches a stricter
 * action than it is at now (the figure without any request), or null when
 * spending cannot make it stricter. The verdict can only change at a rule's
 * percentage or, for throttle and block, where the grace margin ends; the
 * first of those past now with a stricter verdict is the edge. Figures are
 * compared rounded to a tenth of a percent, so the edge is taken half a tenth
 * early, and the result is rounded down to a millionth of a dollar: an
 * enforcement point that trusts it refetches a little early, never late.
 */
export function limitHeadroom(limit: Pick<SpendLimit, "amount" | "measurement" | "enforcement">, now: Date): number | null {
	if (!limit.measurement || !limit.enforcement.rules.length || !(limit.amount > 0)) return null;
	const { measured, since } = carriedSpend(limit.measurement, now);
	const base = measured + since;
	const percent = percentOf(base, limit.amount);
	const current = VERDICT_RANK[ruleAt(limit.enforcement, percent).verdict];
	const edges = new Set<number>();
	for (const rule of limit.enforcement.rules) {
		edges.add(rule.atPercent);
		if (rule.action !== "warn" && limit.enforcement.gracePercent > 0) edges.add(rule.atPercent + limit.enforcement.gracePercent);
	}
	const next = Array.from(edges)
		.filter((p) => p > percent && VERDICT_RANK[ruleAt(limit.enforcement, p).verdict] > current)
		.sort((a, b) => a - b)[0];
	if (next === undefined) return null;
	return Math.floor((((next - 0.05) / 100) * limit.amount - base) * 1e6) / 1e6;
}

function overrideFor(limit: SpendLimit, subject: SpendSubject, overrides: ActiveOverride[], now: Date): ActiveOverride | null {
	const t = now.getTime();
	return (
		overrides.find(
			(o) =>
				o.limitId === limit.id &&
				Date.parse(o.startsAt) <= t &&
				t < Date.parse(o.expiresAt) &&
				(o.subjectPerson === null || same(o.subjectPerson, subject.person))
		) ?? null
	);
}

function contactText(limit: SpendLimit): string {
	const m = getMessage();
	const c = limit.contact;
	if (c?.email) return c.name ? `${c.name} (${c.email})` : c.email;
	return m.BUDGET_ENFORCE_CONTACT_MANAGERS;
}

export function decideSpend(input: DecideInput): SpendDecision {
	const m = getMessage();
	const ttl = input.ttlSeconds ?? DEFAULT_DECISION_TTL_SECONDS;
	const now = input.now;
	let best: SpendDecision = allowDecision(now, ttl);
	let bestPercent = -1;
	let failClosed = false;
	let headroom: number | null = null;

	for (const limit of input.limits) {
		if (!limit.enforcement.rules.length || !limitApplies(limit.scope, input.subject)) continue;
		if (limit.enforcement.failClosed) failClosed = true;
		const figure = projectSpend(limit, input.estimatedCost, now);
		if (!figure) continue;
		// An override in force keeps this limit at allow however much is spent.
		const room = overrideFor(limit, input.subject, input.overrides, now) ? null : limitHeadroom(limit, now);
		if (room !== null && (headroom === null || room < headroom)) headroom = room;
		const reached = ruleAt(limit.enforcement, figure.percent);
		if (reached.verdict === "allow") continue;

		const pct = `${figure.percent}%`;
		const who = contactText(limit);
		const url = limit.enforcement.overridable ? (input.overrideUrl?.(limit, input.subject) ?? null) : null;
		const base = {
			limit: { id: limit.id, source: limit.source, name: limit.name, scope: limit.scopeLabel, rule: reached.rule, inGrace: reached.inGrace },
			figure,
			contact: limit.contact,
			overrideUrl: url,
			failClosed,
			ttlSeconds: ttl,
			headroomUsd: null,
			decidedAt: now.toISOString(),
		};

		const lifted = overrideFor(limit, input.subject, input.overrides, now);
		let candidate: SpendDecision;
		if (lifted) {
			candidate = {
				...base,
				action: "allow",
				code: "budget_override",
				reason: m.BUDGET_ENFORCE_OVERRIDE(limit.name, lifted.expiresAt),
				overrideUrl: null,
				throttle: null,
				override: { id: lifted.id, expiresAt: lifted.expiresAt },
			};
		} else if (reached.verdict === "warn") {
			const hardAt = reached.inGrace && reached.rule ? reached.rule.atPercent + limit.enforcement.gracePercent : null;
			candidate = {
				...base,
				action: "warn",
				code: "budget_warn",
				reason: [
					hardAt !== null
						? m.BUDGET_ENFORCE_GRACE(limit.name, limit.scopeLabel, pct, reached.rule!.action, `${hardAt}%`, who)
						: m.BUDGET_ENFORCE_WARNED(limit.name, limit.scopeLabel, pct, who),
					m.BUDGET_ENFORCE_ESTIMATE_NOTE(figure.measuredAt),
				].join(" "),
				throttle: null,
				override: null,
			};
		} else if (reached.verdict === "throttle") {
			const rpm = reached.rule?.requestsPerMinute ?? 1;
			candidate = {
				...base,
				action: "throttle",
				code: "budget_throttle",
				reason: [
					m.BUDGET_ENFORCE_THROTTLED(limit.name, limit.scopeLabel, pct, rpm, who),
					url ? m.BUDGET_ENFORCE_ASK_OVERRIDE(url) : "",
					m.BUDGET_ENFORCE_ESTIMATE_NOTE(figure.measuredAt),
				]
					.filter(Boolean)
					.join(" "),
				throttle: { requestsPerMinute: rpm },
				override: null,
			};
		} else {
			candidate = {
				...base,
				action: "block",
				code: "budget_block",
				reason: [
					m.BUDGET_ENFORCE_BLOCKED(limit.name, limit.scopeLabel, pct, who),
					url ? m.BUDGET_ENFORCE_ASK_OVERRIDE(url) : "",
					m.BUDGET_ENFORCE_ESTIMATE_NOTE(figure.measuredAt),
				]
					.filter(Boolean)
					.join(" "),
				throttle: null,
				override: null,
			};
		}

		const rank = VERDICT_RANK[candidate.action];
		const bestRank = VERDICT_RANK[best.action];
		// The strictest wins; between equals, the fuller budget; an override
		// notice only shows when nothing else does.
		if (rank > bestRank || (rank === bestRank && (best.code === "budget_ok" || figure.percent > bestPercent))) {
			best = candidate;
			bestPercent = figure.percent;
		}
	}
	return { ...best, failClosed, headroomUsd: headroom };
}
