import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { usesBase316 } from "@/lib/base316/config";
import { organisationIdOf, usagePeriod } from "@/lib/base316/fair-use";
import { planSnapshot, type PlanSnapshot } from "@/lib/base316/plan-record";
import type { PlanCap, ControlOutcome } from "@/lib/ingest-controls/engine";
import type { IngestSignal } from "@/lib/ingest-controls/model";
import { ABUSE_CEILING_ALERTS, ANNUAL_ALLOWANCE_MONTHS, abuseCeiling } from "@/lib/base316/plans";
import type { CeilingView } from "@/lib/billing/pillars";
import { consoleLog } from "@/utils/log";

// SHIELD: four-pillar billing (SaaS) — the Free plan's hard caps at ingest.
// Reached only through lib/billing/plan-caps, and only where Base316 sells
// the plans.
//
// Free includes a month (UTC) of spans, log GB and metric samples
// (plans.ts SAAS_ALLOWANCES). Once the organization's month, across all its
// environments, reaches one, the rest of that signal is dropped at the ingest
// entrance (lib/ingest-controls/engine.ts, the same path the environment's own
// caps use) and counted as capped in the usage meter. Administrators are
// alerted at 80% and 100%, once per signal and month.
//
// A paid plan (Team, Business, Enterprise, a legacy Team key) never gets a
// plan cap: usage above the included amounts is billed (pillar metering),
// and only the customer's own caps and sampling limit data.
//
// The month's use is the flushed ingest_usage_days rows (re-read every
// USE_REFRESH_MS) plus what this pod kept since. Fails open: no plan, an
// unreadable plan or a database error means no cap.

const USE_REFRESH_MS = 15_000;
const CONFIG_CACHE_MS = 5 * 60_000;

export const FREE_CAP_WARN_PERCENT = 80;

type OrgUse = { at: number; month: string; flushed: Record<IngestSignal, number>; since: Record<IngestSignal, number> };

const configOrganisation = new Map<string, { organisationId: string | null; at: number }>();
const orgUse = new Map<string, OrgUse>();
const alerted = new Set<string>();

/** Whether a plan is Free for caps: what applies now is Personal (Free, no subscription, or a lapsed one). */
export const isFreePlan = (snapshot: Pick<PlanSnapshot, "effectivePlan"> | null | undefined) => snapshot?.effectivePlan === "personal";

/** The Free plan's monthly allowance per signal (logs in bytes); null where none applies. */
export function freeCapLimits(snapshot: PlanSnapshot | null): Record<IngestSignal, number | null> | null {
	if (!snapshot || !isFreePlan(snapshot)) return null;
	const { telemetrySpansPerMonth, logGbPerMonth, metricSamplesPerMonth } = snapshot.limits;
	return {
		spans: telemetrySpansPerMonth,
		logs: logGbPerMonth === null ? null : logGbPerMonth * 1e9,
		metrics: metricSamplesPerMonth,
	};
}

async function organisationOfConfig(databaseConfigId: string): Promise<string | null> {
	const hit = configOrganisation.get(databaseConfigId);
	if (hit && Date.now() - hit.at < CONFIG_CACHE_MS) return hit.organisationId;
	const config = await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId }, select: { projectId: true } });
	const organisationId = config?.projectId ? await organisationIdOf(config.projectId) : null;
	configOrganisation.set(databaseConfigId, { organisationId, at: Date.now() });
	return organisationId;
}

const monthStartOf = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

/** The organization's month so far per signal (records kept; logs: bytes kept), from the flushed meter rows. */
export async function monthUseFromRows(organisationId: string, now: Date): Promise<Record<IngestSignal, number>> {
	const rows = await prisma.ingestUsageDay.groupBy({
		by: ["signal"],
		where: { day: { gte: monthStartOf(now) }, databaseConfig: { project: { organisationId } } },
		_sum: { kept: true, bytes: true },
	});
	const out: Record<IngestSignal, number> = { spans: 0, logs: 0, metrics: 0 };
	for (const row of rows) {
		if (row.signal === "spans" || row.signal === "metrics") out[row.signal] = Number(row._sum.kept ?? 0);
		else if (row.signal === "logs") out.logs = Number(row._sum.bytes ?? 0);
	}
	return out;
}

async function monthUseFor(organisationId: string, now: Date): Promise<OrgUse> {
	const month = usagePeriod(now);
	const hit = orgUse.get(organisationId);
	if (hit && hit.month === month && Date.now() - hit.at < USE_REFRESH_MS) return hit;
	try {
		const flushed = await monthUseFromRows(organisationId, now);
		const value: OrgUse = { at: Date.now(), month, flushed, since: { spans: 0, logs: 0, metrics: 0 } };
		orgUse.set(organisationId, value);
		return value;
	} catch (err) {
		if (hit && hit.month === month) return hit;
		throw err;
	}
}

export type FreeCapGate = {
	organisationId: string;
	cap: PlanCap | null;
	/** After the request: adds what it kept to the month and raises the 80% / 100% alerts it crossed. */
	settle: (outcome: ControlOutcome) => Promise<void>;
};

const SIGNAL_OF = { traces: "spans", logs: "logs", metrics: "metrics" } as const;

/** The Free plan's cap for one environment's request, or null when none applies (not hosted, a paid plan, unreadable). */
export async function freeCapGate(databaseConfigId: string, otlpSignal: "traces" | "logs" | "metrics", now = new Date()): Promise<FreeCapGate | null> {
	if (!usesBase316()) return null;
	try {
		const organisationId = await organisationOfConfig(databaseConfigId);
		if (!organisationId) return null;
		const { isDemoOrganisationId } = await import("@/lib/demo/config");
		if (isDemoOrganisationId(organisationId)) return null;
		const snapshot = await planSnapshot(organisationId);
		const signal = SIGNAL_OF[otlpSignal];
		// SHIELD: four-pillar billing — a paid plan gets no Free cap, only its abuse ceiling (far above the allowance).
		if (snapshot && !isFreePlan(snapshot)) return await ceilingGate(organisationId, snapshot, signal, now);
		const limits = freeCapLimits(snapshot);
		const limit = limits?.[signal] ?? null;
		if (limit === null) return null;
		const use = await monthUseFor(organisationId, now);
		const used = use.flushed[signal] + use.since[signal];
		return {
			organisationId,
			cap: { limit, unit: signal === "logs" ? "bytes" : "records", used },
			settle: async (outcome) => {
				use.since[signal] += outcome.planKept;
				await alertFreeCap(organisationId, signal, used + outcome.planKept, limit, outcome.planCapped > 0, use.month);
			},
		};
	} catch (err) {
		consoleLog(`Plan caps did not run: ${err instanceof Error ? err.name : "error"}`);
		return null;
	}
}

/** The levels reached: 80% and 100%; a request that had records dropped by the plan has reached 100%. Pure. */
export function freeCapLevels(used: number, limit: number, dropped: boolean): (80 | 100)[] {
	const out: (80 | 100)[] = [];
	if (dropped || used >= (limit * FREE_CAP_WARN_PERCENT) / 100) out.push(FREE_CAP_WARN_PERCENT);
	if (dropped || used >= limit) out.push(100);
	return out;
}

async function alertFreeCap(organisationId: string, signal: IngestSignal, used: number, limit: number, dropped: boolean, month: string) {
	const m = getMessage();
	for (const level of freeCapLevels(used, limit, dropped)) {
		const key = `plan-cap:${organisationId}:${month}:${signal}:${level}`;
		if (alerted.has(key)) continue;
		alerted.add(key);
		if (alerted.size > 10_000) alerted.delete(alerted.values().next().value as string);
		const { emitAlertEvent } = await import("@/lib/alerts/emit");
		await emitAlertEvent({
			organisationId,
			kind: level === 100 ? "plan.free_cap_reached" : "plan.free_cap_warning",
			severity: level === 100 ? "critical" : "warning",
			title: level === 100 ? m.PLAN_FREE_CAP_REACHED_TITLE(m.INGEST_SIGNAL_LABELS[signal]) : m.PLAN_FREE_CAP_WARNING_TITLE(m.INGEST_SIGNAL_LABELS[signal], level),
			body: m.PLAN_FREE_CAP_BODY,
			link: "/settings/billing",
			// Once per signal and month across pods and restarts.
			dedupeKey: key,
			attributes: { signal, month, percent: level },
		}).catch(() => undefined);
	}
}

// ---------------------------------------------------------------- abuse ceiling
//
// SHIELD: four-pillar billing (OWNER 2026-11-18: "alert and notify them, and
// once it reaches a level we define on the plan we drop new"). A paid plan is
// never capped at its allowance: usage above it is billed. Its only limit is
// an abuse ceiling per signal (plans.ts abuseCeiling: 10× the period's
// included amount unless the record sets its own), over the same period the
// usage is billed for: the calendar month, or the subscription year on an
// annual plan, across all the organization's environments (Shield360's
// servers and its own ClickHouse alike).
//
// The organization's alert channels AND Shield360's platform administrators
// (email to SHIELD360_PLATFORM_ADMINS) are told at 80% and 100% of the
// included amount, at 50% and 90% of the ceiling, and when the ceiling is
// reached: each once per signal and period, claimed in base316_usage_reports
// as an unsent `alert:` row. Past the ceiling, NEW data of that signal is
// dropped at ingest and counted as capped_ceiling, until the period resets or
// the ceiling is raised. Settings → Billing says so, and how to raise it.

export type CeilingLevel = { what: "included" | "ceiling"; percent: number };

/** The levels reached for one signal: of the included amount and of the ceiling; a request that dropped has reached the ceiling. Pure. */
export function ceilingLevels(used: number, included: number | null, ceiling: number, dropped: boolean): CeilingLevel[] {
	const out: CeilingLevel[] = [];
	if (included !== null && included > 0) for (const percent of ABUSE_CEILING_ALERTS.includedPercents) if (used >= (included * percent) / 100) out.push({ what: "included", percent });
	for (const percent of ABUSE_CEILING_ALERTS.ceilingPercents) if (dropped || used >= (ceiling * percent) / 100) out.push({ what: "ceiling", percent });
	return out;
}

type PeriodOf = { key: string; start: Date; end: Date; annual: boolean };

function periodOf(snapshot: PlanSnapshot, now: Date): PeriodOf {
	if (snapshot.saasInterval === "annual") {
		const end = snapshot.currentPeriodEnd && snapshot.currentPeriodEnd > now ? new Date(snapshot.currentPeriodEnd) : new Date(Date.UTC(now.getUTCFullYear() + 1, 0, 1));
		const start = new Date(end);
		start.setUTCFullYear(start.getUTCFullYear() - 1);
		return { key: start.toISOString().slice(0, 10), start, end, annual: true };
	}
	const start = monthStartOf(now);
	return { key: usagePeriod(now), start, end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)), annual: false };
}

/** A signal's included amount for the period, in its unit (logs: bytes), and its ceiling; null: no ceiling. */
export function ceilingFor(snapshot: PlanSnapshot, signal: IngestSignal, annual: boolean): { included: number | null; ceiling: number | null } {
	const monthly = signal === "spans" ? snapshot.limits.telemetrySpansPerMonth : signal === "logs" ? snapshot.limits.logGbPerMonth : snapshot.limits.metricSamplesPerMonth;
	const included = monthly === null ? null : monthly * (annual ? ANNUAL_ALLOWANCE_MONTHS : 1);
	const ceiling = abuseCeiling(signal, included, snapshot.saasTier, snapshot.ingestCeilings ?? {});
	const toUnit = (v: number | null) => (v === null ? null : signal === "logs" ? v * 1e9 : v);
	return { included: toUnit(included), ceiling: toUnit(ceiling) };
}

const periodUse = new Map<string, OrgUse>();

/** The organization's period so far per signal (logs: bytes): the month's meter rows, or the year's reports plus today. */
async function periodUseFor(organisationId: string, period: PeriodOf, now: Date): Promise<OrgUse> {
	if (!period.annual) return monthUseFor(organisationId, now);
	const key = `${organisationId}:${period.key}`;
	const hit = periodUse.get(key);
	if (hit && Date.now() - hit.at < USE_REFRESH_MS) return hit;
	const { yearToDate } = await import("@/lib/base316/pillar-usage");
	const ytd = await yearToDate(organisationId, period.start, now);
	const value: OrgUse = {
		at: Date.now(),
		month: period.key,
		flushed: { spans: ytd.spans, logs: ytd.logGb * 1e9, metrics: ytd.metricSamples },
		since: { spans: 0, logs: 0, metrics: 0 },
	};
	periodUse.set(key, value);
	return value;
}

async function ceilingGate(organisationId: string, snapshot: PlanSnapshot, signal: IngestSignal, now: Date): Promise<FreeCapGate | null> {
	const period = periodOf(snapshot, now);
	const { included, ceiling } = ceilingFor(snapshot, signal, period.annual);
	if (ceiling === null) return null;
	const use = await periodUseFor(organisationId, period, now);
	const used = use.flushed[signal] + use.since[signal];
	return {
		organisationId,
		cap: { limit: ceiling, unit: signal === "logs" ? "bytes" : "records", used, kind: "ceiling" },
		settle: async (outcome) => {
			use.since[signal] += outcome.planKept;
			await alertCeiling(organisationId, signal, used + outcome.planKept, included, ceiling, outcome.planCapped > 0, period);
		},
	};
}

/** Claims one alert for good: true for exactly one caller, across pods and restarts. */
async function claimAlert(organisationId: string, period: PeriodOf, key: string, used: number): Promise<boolean> {
	if (alerted.has(key)) return false;
	alerted.add(key);
	if (alerted.size > 10_000) alerted.delete(alerted.values().next().value as string);
	const { count } = await prisma.base316UsageReport.createMany({
		data: [{ organisationId, day: period.start, meter: `alert:${key.split(":").slice(-3).join(":")}`, value: String(Math.round(used)), idempotencyKey: key, status: "reported", reportedAt: new Date() }],
		skipDuplicates: true,
	});
	return count === 1;
}

async function alertCeiling(organisationId: string, signal: IngestSignal, used: number, included: number | null, ceiling: number, dropped: boolean, period: PeriodOf) {
	const m = getMessage();
	const label = m.INGEST_SIGNAL_LABELS[signal];
	for (const level of ceilingLevels(used, included, ceiling, dropped)) {
		const key = `ingest-ceiling:${organisationId}:${period.key}:${signal}:${level.what}:${level.percent}`;
		if (!(await claimAlert(organisationId, period, key, used).catch(() => false))) continue;
		const reached = level.what === "ceiling" && level.percent >= 100;
		const title = level.what === "included" ? m.PLAN_INCLUDED_ALERT_TITLE(label, level.percent) : reached ? m.PLAN_CEILING_REACHED_TITLE(label) : m.PLAN_CEILING_WARNING_TITLE(label, level.percent);
		const body = level.what === "included" ? m.PLAN_INCLUDED_ALERT_BODY : m.PLAN_CEILING_BODY(period.end.toISOString().slice(0, 10));
		const { emitAlertEvent } = await import("@/lib/alerts/emit");
		await emitAlertEvent({
			organisationId,
			kind: level.what === "included" ? "plan.included_threshold" : reached ? "plan.ceiling_reached" : "plan.ceiling_warning",
			severity: reached ? "critical" : "warning",
			title,
			body,
			link: "/settings/billing",
			dedupeKey: key,
			attributes: { signal, what: level.what, percent: level.percent, period: period.key },
		}).catch(() => undefined);
		await notifyPlatformAdmins(organisationId, title, period.key).catch(() => undefined);
	}
}

/** Shield360's own staff (SHIELD360_PLATFORM_ADMINS): the organization, the signal and the level only, never data. */
async function notifyPlatformAdmins(organisationId: string, title: string, period: string): Promise<boolean> {
	const [{ platformAdmins }, { sendPortalEmail }] = await Promise.all([import("@/lib/access/platform-admin"), import("@/lib/portal/mail")]);
	const to = Array.from(platformAdmins(process.env));
	if (!to.length) return false;
	const organisation = await prisma.organisation.findUnique({ where: { id: organisationId }, select: { name: true } }).catch(() => null);
	const m = getMessage();
	const text = m.PLAN_CEILING_STAFF_BODY(organisation?.name ?? organisationId, organisationId, title, period);
	return sendPortalEmail(to, { subject: m.PLAN_CEILING_STAFF_SUBJECT(title), text, html: `<p>${text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)}</p>` });
}

/** Settings → Billing: the paid plan's ceilings at 50% or more this period (logs in GB). Empty for Free, self-hosted or none. */
export async function ceilingView(organisationId: string, now = new Date()): Promise<CeilingView[]> {
	if (!usesBase316()) return [];
	const snapshot = await planSnapshot(organisationId);
	if (!snapshot || isFreePlan(snapshot)) return [];
	const period = periodOf(snapshot, now);
	const use = await periodUseFor(organisationId, period, now);
	const out: CeilingView[] = [];
	for (const signal of ["spans", "logs", "metrics"] as IngestSignal[]) {
		const { ceiling } = ceilingFor(snapshot, signal, period.annual);
		if (ceiling === null || ceiling <= 0) continue;
		const used = use.flushed[signal] + use.since[signal];
		const percent = Math.round((used / ceiling) * 1000) / 10;
		if (percent < 50) continue;
		const gb = (v: number) => (signal === "logs" ? Math.round((v / 1e9) * 100) / 100 : v);
		out.push({ signal, ceiling: gb(ceiling), used: gb(used), percent, reached: used >= ceiling, periodEnd: period.end.toISOString().slice(0, 10) });
	}
	return out;
}

/** Tests only. */
export function resetPlanCapState() {
	configOrganisation.clear();
	orgUse.clear();
	periodUse.clear();
	alerted.clear();
}
