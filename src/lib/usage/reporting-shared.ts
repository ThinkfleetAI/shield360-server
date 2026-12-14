// SHIELD: usage reporting — what a self-hosted install tells Shield360 about
// its usage, and how the portal judges it. Types, parsing and arithmetic
// only: safe to import from client components.
//
// A report or statement carries counts, months, the licence id, the
// deployment id, the product version and the install's own public key.
// Never a name, an email, an organisation, an application name or an
// address: the parsers below refuse a payload with any other field, so a
// release that tried to send more would be refused by the portal too.

import { USAGE_BUFFER_PERCENT, bufferCeiling } from "@/lib/usage/shared";

export const USAGE_REPORT_PREFIX = "S360U1";
/** A signed report or statement is a few kilobytes; anything larger is not one. */
export const MAX_USAGE_TOKEN_LENGTH = 16 * 1024;
/** Months of install-wide snapshots an offline statement carries, the current one included. */
export const STATEMENT_MONTHS = 3;
/** A deployment that has not reported for this long is flagged on the super admin view. */
export const STALE_REPORT_DAYS = 35;
export const DEFAULT_USAGE_REPORT_URL = "https://portal.shield360.ai/api/portal/usage";
export const STATEMENT_FORMAT = "shield360.usage-statement";

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const VERSION = /^[A-Za-z0-9_.+-]{1,64}$/;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_COUNT = 100_000_000;
const MAX_CALLS = Number.MAX_SAFE_INTEGER;

/** One month of the install's counts, as reported. */
export type ReportedMonth = {
	month: string;
	monitoredPeople: number;
	productionApps: number;
	appCalls: number;
	computedAt: string;
};

/** The daily report: one month. `publicKey` only until the portal has pinned it. */
export type UsageReportPayload = ReportedMonth & {
	v: 1;
	kind: "report";
	licenseId: string;
	deploymentId: string;
	productVersion: string;
	publicKey?: string;
};

export type StatementMonth = ReportedMonth & { final: boolean };

/** The offline statement: the last few months, always with the install's public key. */
export type UsageStatementPayload = {
	v: 1;
	kind: "statement";
	licenseId: string;
	deploymentId: string;
	productVersion: string;
	publicKey: string;
	generatedAt: string;
	months: StatementMonth[];
};

/** The file an admin downloads. Only `statement` is trusted; `contents` is there to read. */
export type UsageStatementFile = {
	format: typeof STATEMENT_FORMAT;
	version: 1;
	statement: string;
	contents: UsageStatementPayload;
};

/** Exactly the fields a report may carry. Anything else is refused. */
export const REPORT_FIELDS: readonly string[] = Object.freeze([
	"v",
	"kind",
	"licenseId",
	"deploymentId",
	"month",
	"monitoredPeople",
	"productionApps",
	"appCalls",
	"productVersion",
	"computedAt",
	"publicKey",
]);
export const STATEMENT_FIELDS: readonly string[] = Object.freeze(["v", "kind", "licenseId", "deploymentId", "productVersion", "publicKey", "generatedAt", "months"]);
export const STATEMENT_MONTH_FIELDS: readonly string[] = Object.freeze(["month", "monitoredPeople", "productionApps", "appCalls", "computedAt", "final"]);

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const onlyFields = (value: Record<string, unknown>, allowed: readonly string[]) => Object.keys(value).every((key) => allowed.includes(key));
const isCount = (value: unknown, max = MAX_COUNT): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max;
const isText = (value: unknown, pattern: RegExp): value is string => typeof value === "string" && pattern.test(value);
export const isMonth = (value: unknown): value is string => isText(value, MONTH);
const isInstant = (value: unknown): value is string => isText(value, ISO) && Number.isFinite(Date.parse(value as string));
export const isPublicKeyText = (value: unknown): value is string => typeof value === "string" && value.length <= 200 && B64.test(value);

function parseMonthFields(raw: Record<string, unknown>): ReportedMonth | null {
	if (!isMonth(raw.month) || !isCount(raw.monitoredPeople) || !isCount(raw.productionApps) || !isCount(raw.appCalls, MAX_CALLS) || !isInstant(raw.computedAt)) return null;
	return { month: raw.month, monitoredPeople: raw.monitoredPeople, productionApps: raw.productionApps, appCalls: raw.appCalls, computedAt: raw.computedAt };
}

/** A report's payload, checked. Null when any field is missing, malformed or not allowed. */
export function parseReportPayload(raw: unknown): UsageReportPayload | null {
	if (!isRecord(raw) || !onlyFields(raw, REPORT_FIELDS)) return null;
	if (raw.v !== 1 || raw.kind !== "report") return null;
	if (!isText(raw.licenseId, ID) || !isText(raw.deploymentId, ID) || !isText(raw.productVersion, VERSION)) return null;
	if (raw.publicKey !== undefined && !isPublicKeyText(raw.publicKey)) return null;
	const month = parseMonthFields(raw);
	if (!month) return null;
	return {
		v: 1,
		kind: "report",
		licenseId: raw.licenseId,
		deploymentId: raw.deploymentId,
		productVersion: raw.productVersion,
		...month,
		...(raw.publicKey !== undefined ? { publicKey: raw.publicKey as string } : {}),
	};
}

/** A statement's payload, checked the same way. */
export function parseStatementPayload(raw: unknown): UsageStatementPayload | null {
	if (!isRecord(raw) || !onlyFields(raw, STATEMENT_FIELDS)) return null;
	if (raw.v !== 1 || raw.kind !== "statement") return null;
	if (!isText(raw.licenseId, ID) || !isText(raw.deploymentId, ID) || !isText(raw.productVersion, VERSION)) return null;
	if (!isPublicKeyText(raw.publicKey) || !isInstant(raw.generatedAt)) return null;
	if (!Array.isArray(raw.months) || raw.months.length === 0 || raw.months.length > 12) return null;
	const months: StatementMonth[] = [];
	const seen = new Set<string>();
	for (const item of raw.months) {
		if (!isRecord(item) || !onlyFields(item, STATEMENT_MONTH_FIELDS) || typeof item.final !== "boolean") return null;
		const month = parseMonthFields(item);
		if (!month || seen.has(month.month)) return null;
		seen.add(month.month);
		months.push({ ...month, final: item.final });
	}
	return {
		v: 1,
		kind: "statement",
		licenseId: raw.licenseId,
		deploymentId: raw.deploymentId,
		productVersion: raw.productVersion,
		publicKey: raw.publicKey,
		generatedAt: raw.generatedAt,
		months,
	};
}

// ------------------------------------------------------------- the install

/** Whether the install sends its daily report: on unless SHIELD360_USAGE_REPORTING turns it off. */
export function usageReportingSwitchedOff(env: Record<string, string | undefined> = process.env): boolean {
	const value = (env.SHIELD360_USAGE_REPORTING || "").trim().toLowerCase();
	return ["off", "false", "0", "no", "disabled"].includes(value);
}

export type UsageReportingState = "on" | "off" | "not_licensed" | "not_required";

/** What Settings → Licence shows about the daily report. */
export type UsageReportingStatus = {
	state: UsageReportingState;
	/** The host reports go to; never the path's query or credentials. */
	destination: string | null;
	lastSentAt: string | null;
	lastSentMonth: string | null;
	lastAttemptAt: string | null;
	/** A short code (http_503, timeout, network), never a response body. */
	lastError: string | null;
	nextAttemptAt: string | null;
	/** SHA-256 of the install's public key, first 16 hex digits; null before the first report or statement. */
	keyFingerprint: string | null;
	keyPinned: boolean;
};

/** Hours to wait after the nth consecutive failure: 1, 2, 4, … up to a day. */
export function backoffHours(failures: number): number {
	if (failures <= 0) return 0;
	return Math.min(24, 2 ** Math.min(failures - 1, 5));
}

// -------------------------------------------------------------- the portal

/** "2026-Q4" for "2026-11". */
export function quarterOf(month: string): string {
	const [year, mm] = month.split("-").map(Number);
	return `${year}-Q${Math.floor((mm - 1) / 3) + 1}`;
}

/** The three months of a quarter, in order. */
export function quarterMonths(quarter: string): string[] {
	const [year, q] = quarter.split("-Q").map(Number);
	const first = (q - 1) * 3 + 1;
	return [0, 1, 2].map((i) => `${year}-${String(first + i).padStart(2, "0")}`);
}

/** The quarter before. */
export function previousQuarter(quarter: string): string {
	const [year, q] = quarter.split("-Q").map(Number);
	return q === 1 ? `${year - 1}-Q4` : `${year}-Q${q - 1}`;
}

export type LicensedTerms = { users: number | null; apps: number | null };
export type MonthCounts = { month: string; monitoredPeople: number; productionApps: number };

export type QuarterTrueUp = {
	quarter: string;
	/** The highest month in the quarter, per meter; null when nothing was reported in it. */
	peakPeople: number | null;
	peakApps: number | null;
	/** The month each peak fell in (the earliest, on a tie); null when nothing was reported. */
	peakPeopleMonth: string | null;
	peakAppsMonth: string | null;
	/** Licensed plus the 10% buffer (rounded up); null where the licence sets no number. */
	peopleCeiling: number | null;
	appsCeiling: number | null;
	peopleOver: boolean;
	appsOver: boolean;
	due: boolean;
};

/**
 * A quarter's true-up: due when any month in it went past what was licensed
 * plus the 10% buffer. The peak month counts, not the average: the licence is
 * a monthly number, and the buffer already absorbs ordinary movement.
 */
export function quarterTrueUp(quarter: string, months: MonthCounts[], licensed: LicensedTerms): QuarterTrueUp {
	const inQuarter = new Set(quarterMonths(quarter));
	const rows = months.filter((row) => inQuarter.has(row.month)).sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0));
	const peakRow = (pick: (row: MonthCounts) => number) =>
		rows.reduce<MonthCounts | null>((best, row) => (best === null || pick(row) > pick(best) ? row : best), null);
	const peopleRow = peakRow((row) => row.monitoredPeople);
	const appsRow = peakRow((row) => row.productionApps);
	const peakPeople = peopleRow ? peopleRow.monitoredPeople : null;
	const peakApps = appsRow ? appsRow.productionApps : null;
	const peopleCeiling = licensed.users === null ? null : bufferCeiling(licensed.users);
	const appsCeiling = licensed.apps === null ? null : bufferCeiling(licensed.apps);
	const peopleOver = peopleCeiling !== null && peakPeople !== null && peakPeople > peopleCeiling;
	const appsOver = appsCeiling !== null && peakApps !== null && peakApps > appsCeiling;
	return {
		quarter,
		peakPeople,
		peakApps,
		peakPeopleMonth: peopleRow?.month ?? null,
		peakAppsMonth: appsRow?.month ?? null,
		peopleCeiling, appsCeiling, peopleOver, appsOver, due: peopleOver || appsOver };
}

export const TRUE_UP_BUFFER_PERCENT = USAGE_BUFFER_PERCENT;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Stale when the newest report is older than 35 days; with none at all, when
 * the deployment was registered more than 35 days ago.
 */
export function isStale(lastReceivedAt: Date | null, registeredAt: Date, now: Date = new Date()): boolean {
	const since = lastReceivedAt ?? registeredAt;
	return now.getTime() - since.getTime() > STALE_REPORT_DAYS * DAY_MS;
}

/** One deployment as the super admin view shows it. */
export type DeploymentUsageView = {
	id: string;
	deploymentId: string;
	name: string;
	environment: string;
	registeredAt: string;
	licensed: LicensedTerms & { licenseId: string | null };
	lastReceivedAt: string | null;
	lastSource: "report" | "statement" | null;
	latest: (MonthCounts & { computedAt: string }) | null;
	keyPinnedAt: string | null;
	keyFingerprint: string | null;
	quarters: QuarterTrueUp[];
	trueUpDue: boolean;
	stale: boolean;
};

export type CustomerUsageView = {
	customerId: string;
	name: string;
	slug: string;
	deployments: DeploymentUsageView[];
	trueUpDue: boolean;
	stale: boolean;
};

/** One reported month as the customer sees it in the portal. */
export type PortalUsageMonthView = MonthCounts & {
	deploymentRowId: string;
	deploymentName: string;
	deploymentId: string;
	appCalls: number;
	computedAt: string;
	receivedAt: string;
	source: "report" | "statement";
};
