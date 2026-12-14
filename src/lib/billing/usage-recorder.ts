import { FeatureId } from "@/features";

export type UsageRecorderInput = {
	organisationId: string;
	projectId?: string | null;
	featureId: FeatureId;
	quantity?: number;
	periodStart: Date;
	periodEnd: Date;
};

export async function recordOrganisationUsageEvent(_input: UsageRecorderInput) {
	return null;
}

// SHIELD: usage reporting — the hosted edition's monthly usage, metered in
// Base316.
//
// Once a day (after the usage count, POST /api/usage/cron) every paying
// organisation's monitored people and production AI applications for the
// month so far go to Base316 as two usage events:
//
//   shield360.monitored_people   { value, month }
//   shield360.production_apps    { value, month }
//
// against the Base316 customer whose externalId is the organisation id. The
// idempotency key is organisation + month + day (+ meter), so a second run
// the same day changes nothing and each day's figure is recorded once. The
// figure is the month's running total, not an increment: the Base316 meters
// must aggregate it with MAX (or LAST) over the billing period, never SUM.
//
// Only organisations on a paid plan (Team, Enterprise) whose subscription is
// active or past due. Personal (free), trials, paused and cancelled plans are
// skipped. Does nothing unless the deployment uses Base316 (usesBase316()).
// Counts only: no names leave Shield360.

export const BASE316_USAGE_EVENTS = Object.freeze({
	monitoredPeople: "shield360.monitored_people",
	productionApps: "shield360.production_apps",
});

/** Plan statuses whose usage is billed. A trial is not billed; paused and cancelled fall back to Personal. */
const BILLED_STATUSES = new Set(["active", "past_due"]);

export type Base316UsageDeps = {
	now?: Date;
	enabled?: () => boolean;
	record?: (input: import("@/lib/base316/api").Base316UsageEvent) => Promise<{ id: string; duplicate: boolean }>;
};

export type Base316UsageSummary = {
	month: string;
	organisations: number;
	recorded: number;
	duplicates: number;
	skipped: number;
	failed: number;
};

/** The idempotency key for one organisation, meter and day. */
export const base316UsageKey = (organisationId: string, month: string, day: string, meter: "people" | "apps" | PillarMeterKey) =>
	`shield360-usage:${organisationId}:${month}:${day}:${meter}`;

/** Whether an organisation's plan is billed for usage. */
export function billedPlan(plan: { plan: string; status: string } | null | undefined): boolean {
	if (!plan) return false;
	return (plan.plan === "team" || plan.plan === "enterprise") && BILLED_STATUSES.has(plan.status);
}

export async function reportMonthlyUsageToBase316(deps: Base316UsageDeps = {}): Promise<Base316UsageSummary | null> {
	const now = deps.now ?? new Date();
	const enabled = deps.enabled ?? (await import("@/lib/base316/config")).usesBase316;
	if (!enabled()) return null;
	const { monthOf } = await import("@/lib/usage/shared");
	const prisma = (await import("@/lib/prisma")).default;
	const record = deps.record ?? (await import("@/lib/base316/api")).recordUsageEvent;
	const month = monthOf(now);
	const day = now.toISOString().slice(0, 10);
	const occurredAt = now.toISOString();

	const snapshots = await prisma.usageSnapshot.findMany({
		where: { month, organisationId: { not: null } },
		select: { organisationId: true, monitoredPeople: true, productionApps: true },
	});
	const ids = snapshots.map((s) => s.organisationId as string);
	const plans = ids.length ? await prisma.organisationPlan.findMany({ where: { organisationId: { in: ids } }, select: { organisationId: true, plan: true, status: true } }) : [];
	const planOf = new Map(plans.map((p) => [p.organisationId, p]));

	const summary: Base316UsageSummary = { month, organisations: snapshots.length, recorded: 0, duplicates: 0, skipped: 0, failed: 0 };
	for (const snapshot of snapshots) {
		const organisationId = snapshot.organisationId as string;
		if (!billedPlan(planOf.get(organisationId))) {
			summary.skipped += 1;
			continue;
		}
		const events = [
			{ event: BASE316_USAGE_EVENTS.monitoredPeople, meter: "people" as const, value: snapshot.monitoredPeople },
			{ event: BASE316_USAGE_EVENTS.productionApps, meter: "apps" as const, value: snapshot.productionApps },
		];
		for (const item of events) {
			try {
				const result = await record({
					event: item.event,
					idempotencyKey: base316UsageKey(organisationId, month, day, item.meter),
					externalId: organisationId,
					payload: { value: item.value, month },
					occurredAt,
				});
				if (result?.duplicate) summary.duplicates += 1;
				else summary.recorded += 1;
			} catch (err) {
				summary.failed += 1;
				// The error names the path and status only (lib/base316/api.ts), never the key.
				console.error(`Base316 usage for organization ${organisationId} was not recorded: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}`);
			}
		}
	}
	return summary;
}

// SHIELD: four-pillar billing (SaaS) — the daily usage report Base316 bills
// overage from (plans.ts SAAS_METERS). Once a day (the same cron, after the
// count), for the previous UTC day and every organization on a paid SaaS tier
// (Team or Business, active or past due — Free is hard-capped, trials are
// not billed):
//
//   shield360.telemetry_spans   { value, day }   that day's spans kept           (SUM)
//   shield360.log_gb            { value, day }   that day's log GB kept           (SUM)
//   shield360.metric_samples    { value, day }   that day's metric samples kept   (SUM)
//   shield360.protected_apps    { value, month } the month's protected apps to that day, less extra_apps bought (MAX)
//   shield360.computers         { value, month } the month's computers to that day, less extra_computers bought (MAX)
//
// against the Base316 customer whose externalId is the organization id.
// Never double-reports: each (organization, day, meter) is a
// base316_usage_reports row written before it is sent, with its value fixed
// and the idempotency key shield360-usage:<org>:<YYYY-MM>:<YYYY-MM-DD>:<meter>;
// a retry sends that same value under the same key (Base316 answers a
// duplicate, never counts it twice), and a reported row is never sent again.
// Failed sends are retried (RETRY_DELAYS_MS) and left pending for the next
// run, which retries pending rows of the last PENDING_DAYS days. Once across
// the fleet, under a lease. Does nothing in self-hosted (usesBase316()).
// Counts only: no names leave Shield360.

// SHIELD: security-first pricing (OWNER 2026-11-20) — an organization on a
// security plan (Team or Business, security_*) reports the six covered types
// (MAX, the month's count less the units its extra_sec_* add-ons already pay
// for), and the Engineering plugin's spans, log GB and metric samples (SUM,
// the day's delta) only while it holds the plugin: without it, Security's own
// logs and traces are fair use within the tier's included amounts, under the
// abuse ceiling. Self-hosted never reports (usesBase316()).
//
//   shield360.hosts            { value, month }  servers with the host agent this month
//   shield360.mailboxes        { value, month }  monitored mailboxes over the trailing 30 days
//   shield360.edge_instances   { value, month }  Edge instances this month
//   shield360.ai_agents        { value, month }  AI agents (agent identities) this month

export type PillarMeterKey = "spans" | "log_gb" | "metric_samples" | "protected_apps" | "computers" | "hosts" | "mailboxes" | "edge_instances" | "ai_agents";

const PILLAR_METER_KEYS: Record<import("@/lib/base316/plans").SaasMeterId, PillarMeterKey> = {
	spans: "spans",
	logGb: "log_gb",
	metricSamples: "metric_samples",
	protectedApps: "protected_apps",
	computers: "computers",
	hosts: "hosts",
	mailboxes: "mailboxes",
	edgeInstances: "edge_instances",
	aiAgents: "ai_agents",
};

/**
 * SHIELD: security-first pricing — the meters one organization reports: the
 * legacy five, or on a security plan the covered types and, with the
 * Engineering plugin, its usage. Pure.
 */
export function metersToReport(snapshot: { saasCatalog?: string | null; modules: readonly string[] }): import("@/lib/base316/plans").SaasMeterId[] {
	if (snapshot.saasCatalog !== "security") return ["spans", "logGb", "metricSamples", "protectedApps", "computers"];
	const engineering = snapshot.modules.includes("observability") || snapshot.modules.includes("developer");
	const usage = ["spans", "logGb", "metricSamples"] as const;
	const covered = ["protectedApps", "computers", "hosts", "mailboxes", "edgeInstances", "aiAgents"] as const;
	return [...covered, ...(engineering ? usage : [])];
}

const RETRY_DELAYS_MS = [500, 2_000];
const PENDING_DAYS = 7;
const LEASE = "base316-pillar-usage";
const LEASE_TTL_MS = 30 * 60_000;

export type PillarUsageDeps = Base316UsageDeps & {
	sleep?: (ms: number) => Promise<void>;
	emit?: (event: import("@/lib/alerts/emit").AlertEventInput) => Promise<unknown>;
	/** Runs the task under the fleet-wide lease (tests: directly). */
	lease?: <T>(task: () => Promise<T>) => Promise<{ ran: boolean; result?: T }>;
};

export type PillarUsageSummary = { day: string; organisations: number; recorded: number; duplicates: number; alreadyReported: number; failed: number; skipped: number; annualAlerts: number };

/** The previous UTC day, YYYY-MM-DD. */
export const previousUtcDay = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1)).toISOString().slice(0, 10);

/** Whether a SaaS snapshot is billed for usage: a live paid tier, active or past due. */
export function billedForUsage(snapshot: { saasTier: string | null; status: string } | null | undefined): boolean {
	return Boolean(snapshot && (snapshot.saasTier === "team" || snapshot.saasTier === "business") && BILLED_STATUSES.has(snapshot.status));
}

/** A MAX meter's reported count: the month's count less what add-ons already pay for. Pure. */
export function countBeyondAddOns(count: number, allowance: number | null, tierIncluded: number | null): number {
	if (allowance === null || tierIncluded === null) return count;
	return Math.max(0, count - Math.max(0, allowance - tierIncluded));
}

type ReportRow = { id: string; organisationId: string; day: Date; meter: string; value: unknown; idempotencyKey: string; status: string; attempts: number };

async function sendWithRetries(
	row: ReportRow,
	record: NonNullable<Base316UsageDeps["record"]>,
	sleep: (ms: number) => Promise<void>,
	event: string,
	payload: Record<string, unknown>
): Promise<{ ok: true; duplicate: boolean } | { ok: false; error: string; attempts: number }> {
	let attempts = 0;
	let error = "error";
	const dayText = row.day.toISOString().slice(0, 10);
	for (let i = 0; i <= RETRY_DELAYS_MS.length; i++) {
		attempts += 1;
		try {
			const result = await record({
				event,
				idempotencyKey: row.idempotencyKey,
				externalId: row.organisationId,
				payload: { ...payload, value: Number(String(row.value)) },
				// The day's last moment: the usage lands in the period that day belongs to.
				occurredAt: `${dayText}T23:59:59.000Z`,
			});
			return { ok: true, duplicate: Boolean(result?.duplicate) };
		} catch (err) {
			const status = (err as { status?: unknown })?.status;
			error = typeof status === "number" ? `http_${status}` : err instanceof Error ? err.name : "error";
			// A 4xx other than 408/429 will not get better by asking again now.
			if (typeof status === "number" && status >= 400 && status < 500 && status !== 408 && status !== 429) break;
			if (i < RETRY_DELAYS_MS.length) await sleep(RETRY_DELAYS_MS[i]);
		}
	}
	return { ok: false, error, attempts };
}

export async function reportPillarUsageToBase316(deps: PillarUsageDeps = {}): Promise<PillarUsageSummary | null> {
	const now = deps.now ?? new Date();
	const enabled = deps.enabled ?? (await import("@/lib/base316/config")).usesBase316;
	if (!enabled()) return null;
	const lease =
		deps.lease ??
		(async <T,>(task: () => Promise<T>) => {
			const { withLease } = await import("@/lib/scheduler/lease");
			return withLease(LEASE, LEASE_TTL_MS, task);
		});
	const outcome = await lease(() => reportPillarDay(now, deps));
	return outcome.ran ? (outcome.result ?? null) : null;
}

async function reportPillarDay(now: Date, deps: PillarUsageDeps): Promise<PillarUsageSummary> {
	const prisma = (await import("@/lib/prisma")).default;
	const record = deps.record ?? (await import("@/lib/base316/api")).recordUsageEvent;
	const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
	const { SAAS_METERS, SECURITY_METER_ORDER, allowancesOfCatalog } = await import("@/lib/base316/plans");
	const { snapshotOf } = await import("@/lib/base316/plan-record");
	const { dayUsage, activeComputers, protectedAppCount, limitKeyOf, coveredCounts } = await import("@/lib/base316/pillar-usage");
	const { isDemoOrganisationId } = await import("@/lib/demo/config");

	const day = previousUtcDay(now);
	const dayDate = new Date(`${day}T00:00:00.000Z`);
	const month = day.slice(0, 7);
	const monthStart = new Date(`${month}-01T00:00:00.000Z`);
	const dayEnd = new Date(dayDate.getTime() + 86_400_000);
	const summary: PillarUsageSummary = { day, organisations: 0, recorded: 0, duplicates: 0, alreadyReported: 0, failed: 0, skipped: 0, annualAlerts: 0 };

	const records = await prisma.organisationPlan.findMany({ where: { organisation: { terminatedAt: null } } });
	for (const planRecord of records) {
		const organisationId = planRecord.organisationId;
		const snapshot = snapshotOf(planRecord);
		if (isDemoOrganisationId(organisationId) || !billedForUsage(snapshot) || !snapshot.saasTier) {
			summary.skipped += 1;
			continue;
		}
		summary.organisations += 1;
		const tier = snapshot.saasTier;
		// SHIELD: security-first pricing — the catalog decides the meters and the tier's included counts.
		const catalog = snapshot.saasCatalog ?? "legacy";
		const included = allowancesOfCatalog(catalog)[tier];
		const reported = metersToReport(snapshot);
		let values: Record<string, number>;
		try {
			const [usage, computers, apps, covered] = await Promise.all([
				dayUsage(organisationId, day),
				activeComputers(organisationId, monthStart, dayEnd),
				protectedAppCount(organisationId, month, dayEnd),
				catalog === "security" ? coveredCounts(organisationId, monthStart, dayEnd) : Promise.resolve({ hosts: 0, mailboxes: 0, edgeInstances: 0, aiAgents: 0 }),
			]);
			const beyond = (id: Exclude<import("@/lib/base316/plans").SaasMeterId, "spans" | "logGb" | "metricSamples">, count: number) =>
				countBeyondAddOns(count, snapshot.limits[limitKeyOf(id) as keyof typeof snapshot.limits], included[SAAS_METERS[id].allowance]);
			values = {
				spans: usage.spans,
				logGb: usage.logGb,
				metricSamples: usage.metricSamples,
				protectedApps: beyond("protectedApps", apps),
				computers: beyond("computers", computers),
				hosts: beyond("hosts", covered.hosts),
				mailboxes: beyond("mailboxes", covered.mailboxes),
				edgeInstances: beyond("edgeInstances", covered.edgeInstances),
				aiAgents: beyond("aiAgents", covered.aiAgents),
			};
		} catch (err) {
			summary.failed += 1;
			console.error(`Pillar usage for organization ${organisationId} could not be counted: ${err instanceof Error ? err.name : "error"}`);
			continue;
		}
		for (const id of reported) {
			const meter = PILLAR_METER_KEYS[id];
			const idempotencyKey = base316UsageKey(organisationId, month, day, meter);
			// Written before it is sent: the value is fixed from here on.
			const row = (await prisma.base316UsageReport.upsert({
				where: { organisationId_day_meter: { organisationId, day: dayDate, meter } },
				create: { organisationId, day: dayDate, meter, value: String(values[id]), idempotencyKey },
				update: {},
			})) as ReportRow;
			if (row.status === "reported") {
				summary.alreadyReported += 1;
				continue;
			}
			const definition = SAAS_METERS[id];
			const payload = definition.aggregation === "SUM" ? { day } : { month };
			await settle(prisma, row, await sendWithRetries(row, record, sleep, definition.event, payload), summary, now);
		}
		// SHIELD: four-pillar billing — annual usage is billed once, at the year's end: warn at 80% / 100% of the year's allowance.
		// SHIELD: security-first pricing — only while the usage is billed (the Engineering plugin on a security plan).
		if (snapshot.saasInterval === "annual" && reported.includes("spans")) {
			summary.annualAlerts += await alertAnnualAllowance(organisationId, snapshot, now, deps.emit).catch(() => 0);
		}
	}

	// Earlier days still pending (Base316 was down): the same value, the same key.
	const pending = (await prisma.base316UsageReport.findMany({
		where: { status: "pending", day: { gte: new Date(dayDate.getTime() - PENDING_DAYS * 86_400_000), lt: dayDate } },
		take: 5_000,
	})) as ReportRow[];
	const eventOf = new Map(SECURITY_METER_ORDER.map((id) => [PILLAR_METER_KEYS[id] as string, SAAS_METERS[id]]));
	for (const row of pending) {
		const definition = eventOf.get(row.meter);
		if (!definition) continue;
		const rowDay = row.day.toISOString().slice(0, 10);
		const payload = definition.aggregation === "SUM" ? { day: rowDay } : { month: rowDay.slice(0, 7) };
		await settle(prisma, row, await sendWithRetries(row, record, sleep, definition.event, payload), summary, now);
	}
	return summary;
}

async function settle(
	prisma: typeof import("@/lib/prisma").default,
	row: ReportRow,
	result: Awaited<ReturnType<typeof sendWithRetries>>,
	summary: PillarUsageSummary,
	now: Date
) {
	if (result.ok) {
		await prisma.base316UsageReport.update({ where: { id: row.id }, data: { status: "reported", reportedAt: now, attempts: { increment: 1 }, lastError: null } });
		if (result.duplicate) summary.duplicates += 1;
		else summary.recorded += 1;
		return;
	}
	summary.failed += 1;
	await prisma.base316UsageReport.update({ where: { id: row.id }, data: { attempts: { increment: result.attempts }, lastError: result.error } }).catch(() => undefined);
	// The error is a status or an error name only (lib/base316/api.ts), never the key.
	console.error(`Base316 pillar usage ${row.meter} for organization ${row.organisationId} was not recorded: ${result.error}`);
}

/** The levels of the year's allowance reached: 80% and 100%. Pure. */
export function annualLevels(used: number, allowance: number): (80 | 100)[] {
	if (allowance <= 0) return used > 0 ? [80, 100] : [];
	const out: (80 | 100)[] = [];
	if (used >= allowance * 0.8) out.push(80);
	if (used >= allowance) out.push(100);
	return out;
}

/**
 * SHIELD: four-pillar billing — an annual subscription's spans, log GB and
 * metric samples year to date against the year's allowance (monthly × 12):
 * an alert at 80% and at 100%, once per meter, level and subscription year
 * (claimed as an unsent `alert:<meter>:<level>` row in base316_usage_reports),
 * so the year-end usage bill is never a surprise.
 */
async function alertAnnualAllowance(
	organisationId: string,
	snapshot: import("@/lib/base316/plan-record").PlanSnapshot,
	now: Date,
	emitOverride?: PillarUsageDeps["emit"]
): Promise<number> {
	const prisma = (await import("@/lib/prisma")).default;
	const { annualPeriod, yearToDate } = await import("@/lib/base316/pillar-usage");
	const { ANNUAL_ALLOWANCE_MONTHS } = await import("@/lib/base316/plans");
	const { default: getMessage } = await import("@/constants/messages");
	const emit = emitOverride ?? (await import("@/lib/alerts/emit")).emitAlertEvent;
	const m = getMessage();
	const period = annualPeriod(snapshot.currentPeriodEnd, now);
	const ytd = await yearToDate(organisationId, period.start, now);
	const startDay = period.start.toISOString().slice(0, 10);
	const meters = [
		{ id: "spans" as const, monthly: snapshot.limits.telemetrySpansPerMonth },
		{ id: "logGb" as const, monthly: snapshot.limits.logGbPerMonth },
		{ id: "metricSamples" as const, monthly: snapshot.limits.metricSamplesPerMonth },
	];
	let raised = 0;
	for (const meter of meters) {
		if (meter.monthly === null) continue;
		const allowance = meter.monthly * ANNUAL_ALLOWANCE_MONTHS;
		const used = ytd[meter.id];
		for (const level of annualLevels(used, allowance)) {
			// Claimed once per subscription year, across pods and runs: a row that is never sent (status reported).
			const key = `annual-alert:${organisationId}:${startDay}:${meter.id}:${level}`;
			const { count } = await prisma.base316UsageReport.createMany({
				data: [{ organisationId, day: period.start, meter: `alert:${meter.id}:${level}`, value: String(used), idempotencyKey: key, status: "reported", reportedAt: now }],
				skipDuplicates: true,
			});
			if (count !== 1) continue;
			await emit({
				organisationId,
				kind: level === 100 ? "billing.annual_allowance_reached" : "billing.annual_allowance_warning",
				severity: level === 100 ? "critical" : "warning",
				title: m.ANNUAL_ALLOWANCE_ALERT_TITLE(m.PILLAR_METER_LABELS[meter.id], level),
				body: m.ANNUAL_ALLOWANCE_ALERT_BODY(period.end.toISOString().slice(0, 10)),
				link: "/settings/billing",
				dedupeKey: `annual-allowance:${organisationId}:${startDay}:${meter.id}:${level}`,
				attributes: { meter: meter.id, used, allowance, percent: level, periodEnd: period.end.toISOString() },
			});
			raised += 1;
		}
	}
	return raised;
}
