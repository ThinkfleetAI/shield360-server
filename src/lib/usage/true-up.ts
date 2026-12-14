// SHIELD: usage true-up — the numbers behind a customer's quarterly true-up,
// worked out the way sales quoted them. Pure and client-safe: the true-up API
// (GET /api/usage/true-up) computes the view, Settings → True-up shows it and
// exports its monthly table as CSV.
//
// The rules (lib/usage/shared.ts, lib/usage/reporting-shared.ts):
//
//   - What was bought: a per-user licence's `users` or the hosted plan's
//     monitored-employee seats, and a licence's `apps`. Absent is unlimited:
//     nothing to true up.
//   - Up to 10% over is included: allowed = licensed + ceil(10% of licensed).
//   - A quarter is judged on its peak month, per meter, with the same
//     function that raises the super admin's true-up flag (quarterTrueUp).
//   - Past the allowance, the true-up adds peak − licensed from the next
//     period on. Never backdated.
//   - A company-wide licence covers everyone at the customer: no user
//     true-up, whatever the count. Production applications still count.
//
// Prices are not in the licence or here: quantities only.

import { quarterMonths, quarterOf, previousQuarter, quarterTrueUp } from "@/lib/usage/reporting-shared";
import {
	USAGE_BUFFER_PERCENT,
	bufferCeiling,
	companyWideHeadcount,
	monthOf,
	monthRange,
	shiftMonth,
	type CompanyWideTerms,
	type UsageAllowanceSource,
	type UsageMonthView,
	type UsagePeopleBySource,
} from "@/lib/usage/shared";

/** Months of history the true-up page shows, the current one included. */
export const TRUE_UP_HISTORY_MONTHS = 12;
/** Production applications listed for the latest month. */
export const TRUE_UP_TOP_APPS = 10;

/**
 * What was bought, as the true-up reads it. `users` is the per-user quantity
 * only (a licence's `users`, or plan seats): a company-wide headcount is not
 * a quantity to true up against.
 */
export type TrueUpTerms = {
	source: UsageAllowanceSource;
	users: number | null;
	apps: number | null;
	companyWide?: CompanyWideTerms;
};

export type TrueUpChannel = "self-hosted" | "hosted" | null;

export type TrueUpInput = {
	now: Date;
	channel: TrueUpChannel;
	/** What the counts are: the caller's organisation, or (self-hosted licence) the whole install. */
	scope: "organisation" | "deployment";
	terms: TrueUpTerms;
	/** The measured monthly rows (any order, any months; others are ignored). */
	months: UsageMonthView[];
	/**
	 * The organisation's own rows, for application names. On a self-hosted
	 * install the counts are install-wide, but application names stay with the
	 * organisation that runs them.
	 */
	appMonths?: UsageMonthView[];
	/** The licence's expiry or the subscription's period end, ISO. */
	contractEndsAt: string | null;
};

/** applies: a quantity to true up · company_wide: covered by headcount · unlimited: nothing bought by it. */
export type TrueUpApplies = "applies" | "company_wide" | "unlimited";

export type TrueUpMeter = {
	applies: TrueUpApplies;
	licensed: number | null;
	/** Licensed plus the buffer; null when no true-up applies. */
	allowed: number | null;
	/** The quarter's highest month so far; null when no month in it was counted. */
	peak: number | null;
	peakMonth: string | null;
	over: boolean;
	/** Added from the next period on: peak − licensed, only past the allowance. */
	additional: number;
};

export type TrueUpQuarter = {
	quarter: string;
	/** The quarter in progress: its figures are so far. */
	inProgress: boolean;
	months: string[];
	/** Months in the quarter, up to now, with no count. */
	missingMonths: string[];
	/** Months in the quarter still to come. */
	upcomingMonths: string[];
	/** The quarter's last day (YYYY-MM-DD): when it is reviewed. */
	reviewDate: string;
	users: TrueUpMeter;
	apps: TrueUpMeter;
	due: boolean;
};

export type TrueUpHistoryRow = {
	month: string;
	/** Null: no count for the month. */
	monitoredPeople: number | null;
	productionApps: number | null;
	appCalls: number | null;
	final: boolean | null;
};

export type TrueUpView = {
	month: string;
	channel: TrueUpChannel;
	scope: "organisation" | "deployment";
	source: UsageAllowanceSource;
	bufferPercent: number;
	users: { applies: TrueUpApplies; licensed: number | null; allowed: number | null };
	apps: { applies: TrueUpApplies; licensed: number | null; allowed: number | null };
	companyWide: { terms: CompanyWideTerms; headcount: number | null } | null;
	/** The current quarter, then the one before. */
	quarters: [TrueUpQuarter, TrueUpQuarter];
	nextReviewDate: string;
	contractEndsAt: string | null;
	/** Oldest first, the current month last, a row for every month. */
	history: TrueUpHistoryRow[];
	/** The newest counted month's people by source. */
	latest: { month: string; monitoredPeople: number; peopleBySource: UsagePeopleBySource; unattributedPeople: number } | null;
	/** The newest month's production applications by AI calls, most first. */
	topApps: { month: string; apps: { name: string; calls: number }[] } | null;
};

const isQuantity = (value: number | null | undefined): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;

/** The last day of a quarter, YYYY-MM-DD. */
export function quarterEndDate(quarter: string): string {
	const last = quarterMonths(quarter)[2];
	const end = new Date(monthRange(last).end.getTime() - 24 * 60 * 60 * 1000);
	return end.toISOString().slice(0, 10);
}

function meter(applies: TrueUpApplies, licensed: number | null, peak: number | null, peakMonth: string | null, over: boolean): TrueUpMeter {
	if (applies !== "applies" || licensed === null) {
		return { applies, licensed: applies === "company_wide" ? null : licensed, allowed: null, peak, peakMonth, over: false, additional: 0 };
	}
	const allowed = bufferCeiling(licensed);
	return { applies, licensed, allowed, peak, peakMonth, over, additional: over && peak !== null ? peak - licensed : 0 };
}

function quarterView(quarter: string, current: string, rows: UsageMonthView[], users: number | null, apps: number | null, usersApplies: TrueUpApplies, appsApplies: TrueUpApplies): TrueUpQuarter {
	const months = quarterMonths(quarter);
	const counted = new Set(rows.map((row) => row.month));
	const flag = quarterTrueUp(
		quarter,
		rows.map((row) => ({ month: row.month, monitoredPeople: row.monitoredPeople, productionApps: row.productionApps })),
		{ users: usersApplies === "applies" ? users : null, apps: appsApplies === "applies" ? apps : null }
	);
	const userMeter = meter(usersApplies, users, flag.peakPeople, flag.peakPeopleMonth, flag.peopleOver);
	const appMeter = meter(appsApplies, apps, flag.peakApps, flag.peakAppsMonth, flag.appsOver);
	return {
		quarter,
		inProgress: months.includes(current),
		months,
		missingMonths: months.filter((month) => month <= current && !counted.has(month)),
		upcomingMonths: months.filter((month) => month > current),
		reviewDate: quarterEndDate(quarter),
		users: userMeter,
		apps: appMeter,
		due: flag.due,
	};
}

/** The true-up view: pure, from the counts and what was bought. */
export function trueUpView(input: TrueUpInput): TrueUpView {
	const month = monthOf(input.now);
	// One row per month: a later recount of the same month replaces nothing here, the store already keeps one.
	const byMonth = new Map<string, UsageMonthView>();
	for (const row of input.months) if (row.month <= month) byMonth.set(row.month, row);
	const rows = Array.from(byMonth.values());

	const users = isQuantity(input.terms.users) ? input.terms.users : null;
	const apps = isQuantity(input.terms.apps) ? input.terms.apps : null;
	const usersApplies: TrueUpApplies = users !== null ? "applies" : input.terms.companyWide ? "company_wide" : "unlimited";
	const appsApplies: TrueUpApplies = apps !== null ? "applies" : "unlimited";

	const current = quarterOf(month);
	const quarters: [TrueUpQuarter, TrueUpQuarter] = [
		quarterView(current, month, rows, users, apps, usersApplies, appsApplies),
		quarterView(previousQuarter(current), month, rows, users, apps, usersApplies, appsApplies),
	];

	const history: TrueUpHistoryRow[] = Array.from({ length: TRUE_UP_HISTORY_MONTHS }, (_, i) => shiftMonth(month, TRUE_UP_HISTORY_MONTHS - 1 - i)).map((m) => {
		const row = byMonth.get(m);
		return row
			? { month: m, monitoredPeople: row.monitoredPeople, productionApps: row.productionApps, appCalls: row.appCalls, final: row.final }
			: { month: m, monitoredPeople: null, productionApps: null, appCalls: null, final: null };
	});

	const newest = rows.sort((a, b) => (a.month < b.month ? 1 : a.month > b.month ? -1 : 0))[0] ?? null;
	const appSource = (input.appMonths ?? input.months).filter((row) => row.month <= month).sort((a, b) => (a.month < b.month ? 1 : a.month > b.month ? -1 : 0))[0] ?? null;

	return {
		month,
		channel: input.channel,
		scope: input.scope,
		source: input.terms.source,
		bufferPercent: USAGE_BUFFER_PERCENT,
		users: { applies: usersApplies, licensed: usersApplies === "applies" ? users : null, allowed: users !== null && usersApplies === "applies" ? bufferCeiling(users) : null },
		apps: { applies: appsApplies, licensed: apps, allowed: apps !== null ? bufferCeiling(apps) : null },
		companyWide: input.terms.companyWide ? { terms: input.terms.companyWide, headcount: companyWideHeadcount(input.terms.companyWide) } : null,
		quarters,
		nextReviewDate: quarterEndDate(current),
		contractEndsAt: input.contractEndsAt,
		history,
		latest: newest
			? { month: newest.month, monitoredPeople: newest.monitoredPeople, peopleBySource: newest.peopleBySource, unattributedPeople: newest.unattributedPeople }
			: null,
		topApps: appSource
			? { month: appSource.month, apps: [...appSource.apps].sort((a, b) => b.calls - a.calls).slice(0, TRUE_UP_TOP_APPS) }
			: null,
	};
}

// --------------------------------------------------------------------- CSV

export type TrueUpCsvHeaders = {
	month: string;
	people: string;
	licensedUsers: string;
	allowedUsers: string;
	apps: string;
	licensedApps: string;
	allowedApps: string;
	calls: string;
	final: string;
};

const cell = (value: string | number | null | undefined) => {
	if (value === null || value === undefined) return "";
	const text = String(value);
	// Months and counts only, but a header comes from messages: quote what needs it, and never start a cell with a formula sign.
	const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
	return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** The monthly table as CSV, oldest month first. Empty cells: not counted, or no limit. */
export function trueUpCsv(view: TrueUpView, headers: TrueUpCsvHeaders, yes: string, no: string): string {
	const lines = [
		[headers.month, headers.people, headers.licensedUsers, headers.allowedUsers, headers.apps, headers.licensedApps, headers.allowedApps, headers.calls, headers.final],
		...view.history.map((row) => [
			row.month,
			row.monitoredPeople,
			view.users.licensed,
			view.users.allowed,
			row.productionApps,
			view.apps.licensed,
			view.apps.allowed,
			row.appCalls,
			row.final === null ? null : row.final ? yes : no,
		]),
	];
	return `${lines.map((line) => line.map(cell).join(",")).join("\r\n")}\r\n`;
}
