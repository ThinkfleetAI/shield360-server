// SHIELD: Claude plan limits and extra usage — one reading as the collector
// sends it on the account-identity event (cli/internal/collector/planusage),
// validated. Anything that is not in the expected shape is dropped rather
// than guessed at: the collector already reports an unreadable section as
// "unavailable" with no figures, and this refuses figures that arrive anyway.

export type PlanUsageReading = {
	accountHash: string;
	fetchedAt: Date;
	anchorDay: number | null;
	fiveHour: PlanWindow | null;
	sevenDay: PlanWindow | null;
	extra: {
		status: "ok" | "unavailable" | "";
		enabled: boolean | null;
		/** Billed so far in the month, in `currency`; null when not stated. */
		used: number | null;
		currency: string;
		monthlyLimit: number | null;
		capReached: boolean;
	};
};

export type PlanWindow = {
	utilization: number;
	resetsAt: Date | null;
	lockedReason: string;
};

type Attrs = Record<string, unknown>;

const HASH = /^[0-9a-f]{32}$/;
const CURRENCY = /^[A-Z]{3}$/;
const REASON = /^[a-z0-9_.-]{1,64}$/;
const P = "shield360.plan_usage.";

function num(v: unknown): number | null {
	const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
	return Number.isFinite(n) ? n : null;
}

function bool(v: unknown): boolean | null {
	if (v === true || v === "true") return true;
	if (v === false || v === "false") return false;
	return null;
}

function date(v: unknown): Date | null {
	if (typeof v !== "string" || v.length > 40) return null;
	const d = new Date(v);
	return Number.isFinite(d.getTime()) ? d : null;
}

function windowOf(attrs: Attrs, name: "five_hour" | "seven_day"): PlanWindow | null {
	if (attrs[`${P}${name}.status`] !== "ok") return null;
	const utilization = num(attrs[`${P}${name}.utilization`]);
	if (utilization === null || utilization < 0 || utilization > 1000) return null;
	const reason = typeof attrs[`${P}${name}.locked_reason`] === "string" ? String(attrs[`${P}${name}.locked_reason`]) : "";
	return {
		utilization,
		resetsAt: date(attrs[`${P}${name}.resets_at`]),
		lockedReason: REASON.test(reason) ? reason : "",
	};
}

/** The plan-usage part of an account reading, or null when it carries none. */
export function parsePlanUsage(attrs: Attrs, now = new Date()): PlanUsageReading | null {
	if (attrs[`${P}status`] !== "ok") return null;
	const accountHash = typeof attrs[`${P}account`] === "string" ? String(attrs[`${P}account`]) : "";
	const fetchedAt = date(attrs[`${P}fetched_at`]);
	if (!HASH.test(accountHash) || !fetchedAt) return null;
	// A fetch from the future is a skewed clock, not a reading.
	if (fetchedAt.getTime() > now.getTime() + 24 * 3600_000 || fetchedAt.getTime() < Date.UTC(2020, 0, 1)) return null;
	const anchor = num(attrs[`${P}billing_anchor_day`]);

	const status = attrs[`${P}extra.status`];
	const extra: PlanUsageReading["extra"] = {
		status: "",
		enabled: null,
		used: null,
		currency: "",
		monthlyLimit: null,
		capReached: false,
	};
	if (status === "unavailable") extra.status = "unavailable";
	if (status === "ok") {
		extra.status = "ok";
		extra.enabled = bool(attrs[`${P}extra.enabled`]);
		extra.capReached = bool(attrs[`${P}extra.spend_limit_reached`]) === true;
		const currency = attrs[`${P}extra.currency`];
		const used = num(attrs[`${P}extra.used`]);
		// An amount without a currency code is not money anyone can count.
		if (typeof currency === "string" && CURRENCY.test(currency) && used !== null && used >= 0 && used < 1_000_000) {
			extra.used = Math.round(used * 10_000) / 10_000;
			extra.currency = currency;
			const limit = num(attrs[`${P}extra.monthly_limit`]);
			extra.monthlyLimit = limit !== null && limit > 0 && limit < 10_000_000 ? limit : null;
		}
	}
	return {
		accountHash,
		fetchedAt,
		anchorDay: anchor !== null && Number.isInteger(anchor) && anchor >= 1 && anchor <= 31 ? anchor : null,
		fiveHour: windowOf(attrs, "five_hour"),
		sevenDay: windowOf(attrs, "seven_day"),
		extra,
	};
}

/** Whether a window's limit is used up. */
export function limitReached(window: Pick<PlanWindow, "utilization" | "lockedReason"> | null | undefined): boolean {
	return Boolean(window && (window.utilization >= 100 || window.lockedReason));
}
