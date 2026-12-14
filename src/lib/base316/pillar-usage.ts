import prisma from "@/lib/prisma";
import { usesBase316 } from "@/lib/base316/config";
import { usagePeriod } from "@/lib/base316/fair-use";
import { planSnapshot } from "@/lib/base316/plan-record";
import { isFreePlan } from "@/lib/base316/plan-caps";
import { ANNUAL_ALLOWANCE_MONTHS, SAAS_METER_ORDER, SAAS_METERS, SECURITY_METER_ORDER, type PlanLimits, type SaasMeterId } from "@/lib/base316/plans";
import { buildPillarUsageView, type MeterInput, type PillarUsageView } from "@/lib/billing/pillars";
import { projectMonthEnd } from "@/lib/ingest-controls/usage";

// SHIELD: four-pillar billing (SaaS) — the organization's usage per meter:
// one UTC day's (what the daily report sends for the SUM meters) and the
// calendar month's so far (Settings → Billing and the MAX meters).
//
//   spans / metric samples   records kept at the ingest entrance (ingest_usage_days.kept)
//   log GB                   bytes kept (ingest_usage_days.bytes) / 1e9, 8 decimals
//   protected apps           protected_app_months rows this month (lib/base316/protected-apps.ts)
//   computers                distinct host names of collectors, browser and IDE
//                            extensions seen (or enrolled) this month and not revoked
//                            before it: a computer with the collector and the browser
//                            extension is one computer; Edge and proxies are not computers
//
// SHIELD: four-pillar billing (OWNER 2026-11-18) — SaaS telemetry lives only in
// Shield360-managed ClickHouse, so every environment's usage is counted the
// same way. An environment created before that rule on a customer's own
// ClickHouse (lib/tenancy/byo-clickhouse.ts) is counted like any other.
//
// Organization-scoped throughout: every read names the organization.

export const COMPUTER_KINDS = ["machine", "browser", "ide"] as const;

const DAY_MS = 86_400_000;
const dayStart = (day: string) => new Date(`${day}T00:00:00.000Z`);
const monthStartOf = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
export const toGb = (bytes: number) => Math.round((bytes / 1e9) * 1e8) / 1e8;

type SignalSums = { spans: number; logBytes: number; metricSamples: number };

/** Kept spans, log bytes and metric samples across all the organization's environments. */
async function signalSums(organisationId: string, day: { gte: Date; lt?: Date } | Date): Promise<SignalSums> {
	const rows = await prisma.ingestUsageDay.groupBy({
		by: ["signal"],
		where: { day, databaseConfig: { project: { organisationId } } },
		_sum: { kept: true, bytes: true },
	});
	const out: SignalSums = { spans: 0, logBytes: 0, metricSamples: 0 };
	for (const row of rows) {
		if (row.signal === "spans") out.spans += Number(row._sum.kept ?? 0);
		else if (row.signal === "metrics") out.metricSamples += Number(row._sum.kept ?? 0);
		else if (row.signal === "logs") out.logBytes += Number(row._sum.bytes ?? 0);
	}
	return out;
}

export type DayUsage = { spans: number; logGb: number; metricSamples: number };

/** One UTC day's spans, log GB and metric samples kept. */
export async function dayUsage(organisationId: string, day: string): Promise<DayUsage> {
	const sums = await signalSums(organisationId, dayStart(day));
	return { spans: sums.spans, logGb: toGb(sums.logBytes), metricSamples: sums.metricSamples };
}

/** Distinct computers active in the month up to `until` (exclusive). */
export async function activeComputers(organisationId: string, monthStart: Date, until: Date): Promise<number> {
	const rows = await prisma.collectorDevice.findMany({
		where: {
			kind: { in: [...COMPUTER_KINDS] },
			databaseConfig: { project: { organisationId } },
			enrolledAt: { lt: until },
			OR: [{ revokedAt: null }, { revokedAt: { gte: monthStart } }],
			AND: [{ OR: [{ lastSeenAt: { gte: monthStart } }, { enrolledAt: { gte: monthStart } }] }],
		},
		select: { hostname: true },
		take: 100_000,
	});
	return new Set(rows.map((r) => r.hostname.trim().toLowerCase()).filter(Boolean)).size;
}

// SHIELD: security-first pricing (OWNER 2026-11-20) — the covered types added
// 2026-11-20, each counted once per organization:
//
//   servers (hosts)   distinct host names (trimmed, lower-cased) in host_agents
//                     that heartbeat or were first seen in the month
//   Edge instances    Edge instances that heartbeat or enrolled in the month,
//                     except marketplace installs (edge_usage_hour rows that
//                     month): those are the standalone Edge Firewall product,
//                     billed by the hour through the marketplace, never twice
//   AI agents         agent identities that exist in the month (created before
//                     `until`, not revoked before the month started)
//   mailboxes         distinct monitored mailboxes over the trailing 30 days
//                     (MAILBOX_WINDOW_DAYS) ending at `until`: each person with an
//                     Outlook add-in sign-in used or made in the window, plus each
//                     distinct recipient mailbox an email-security connector
//                     checked in it (email_connector_mailboxes.last_checked_at,
//                     and email_threats.source "connector"), counted
//                     once per ORGANIZATION: recipient hashes are organization-
//                     scoped keys (email-safety/mailbox-key.ts), so a mailbox
//                     seen in two environments counts once, and an add-in person
//                     whose sign-in address is also a connector mailbox counts
//                     once (their address is keyed the same way, in memory only).

export const MAILBOX_WINDOW_DAYS = 30;

const configIdsOf = async (organisationId: string) =>
	(await prisma.databaseConfig.findMany({ where: { project: { organisationId } }, select: { id: true } })).map((c) => c.id);

/** Distinct servers (host agents) active in the month up to `until` (exclusive). */
export async function activeHosts(organisationId: string, monthStart: Date, until: Date): Promise<number> {
	const ids = await configIdsOf(organisationId);
	if (!ids.length) return 0;
	const rows = await prisma.hostAgent.findMany({
		where: { databaseConfigId: { in: ids }, firstSeenAt: { lt: until }, OR: [{ lastHeartbeatAt: { gte: monthStart } }, { firstSeenAt: { gte: monthStart } }] },
		select: { hostname: true },
		take: 100_000,
	});
	return new Set(rows.map((r) => r.hostname.trim().toLowerCase()).filter(Boolean)).size;
}

/** Edge instances that heartbeat or enrolled in the month up to `until`. */
export async function activeEdgeInstances(organisationId: string, monthStart: Date, until: Date): Promise<number> {
	const ids = await configIdsOf(organisationId);
	if (!ids.length) return 0;
	const marketplace = await prisma.edgeUsageHour.findMany({
		where: { databaseConfigId: { in: ids }, hour: { gte: monthStart, lt: until } },
		distinct: ["instanceId"],
		select: { instanceId: true },
		take: 100_000,
	});
	return prisma.edgeInstance.count({
		where: {
			databaseConfigId: { in: ids },
			enrolledAt: { lt: until },
			// edge_usage_hour.instance_id is the instance's collector device (edge_instance.device_id).
			deviceId: { notIn: marketplace.map((m) => m.instanceId) },
			OR: [{ lastHeartbeatAt: { gte: monthStart } }, { enrolledAt: { gte: monthStart } }],
		},
	});
}

/** AI agents (agent identities) that exist in the month up to `until`. */
export async function activeAiAgents(organisationId: string, monthStart: Date, until: Date): Promise<number> {
	const ids = await configIdsOf(organisationId);
	if (!ids.length) return 0;
	return prisma.agentIdentity.count({
		where: { databaseConfigId: { in: ids }, createdAt: { lt: until }, OR: [{ revokedAt: null }, { revokedAt: { gte: monthStart } }] },
	});
}

/** Distinct monitored mailboxes over the MAILBOX_WINDOW_DAYS ending at `until`. */
export async function monitoredMailboxes(organisationId: string, until: Date): Promise<number> {
	const since = new Date(until.getTime() - MAILBOX_WINDOW_DAYS * DAY_MS);
	const [people, recipients, watched] = await Promise.all([
		// distinct userId: one person, however many environments they signed in from.
		prisma.officeAddinSession.findMany({
			where: {
				host: "outlook",
				databaseConfig: { project: { organisationId } },
				createdAt: { lt: until },
				AND: [{ OR: [{ revokedAt: null }, { revokedAt: { gte: since } }] }, { OR: [{ lastUsedAt: { gte: since } }, { createdAt: { gte: since } }] }],
			},
			distinct: ["userId"],
			select: { userId: true },
			take: 100_000,
		}),
		prisma.emailThreat.findMany({
			where: { organisationId, source: "connector", recipientHash: { not: null }, createdAt: { gte: since, lt: until } },
			distinct: ["recipientHash"],
			select: { recipientHash: true },
			take: 100_000,
		}),
		// SHIELD: email connectors — every mailbox a connector checked in the window, safe mail included (keyed per organization).
		prisma.emailConnectorMailbox.findMany({
			where: { connector: { organisationId }, lastCheckedAt: { gte: since, lt: until } },
			distinct: ["mailboxKey"],
			select: { mailboxKey: true },
			take: 100_000,
		}),
	]);
	const connectorKeys = new Set([...recipients.map((r) => r.recipientHash as string), ...watched.map((w) => w.mailboxKey)]);
	if (!people.length) return connectorKeys.size;
	// A person's mailbox is their sign-in address, keyed as a connector keys a
	// recipient; the address is read, keyed and dropped, never kept.
	const { mailboxKey } = await import("@/lib/security/email-safety/mailbox-key");
	const users = await prisma.user.findMany({ where: { id: { in: people.map((p) => p.userId) } }, select: { id: true, email: true }, take: 100_000 });
	const emails = new Map(users.map((u) => [u.id, u.email]));
	const keys = connectorKeys;
	for (const p of people) {
		const email = emails.get(p.userId);
		keys.add(email ? mailboxKey(organisationId, email) : `user:${p.userId}`);
	}
	return keys.size;
}

/** SHIELD: security-first pricing — the covered types' counts for the month up to `until`. */
export async function coveredCounts(organisationId: string, monthStart: Date, until: Date): Promise<{ hosts: number; mailboxes: number; edgeInstances: number; aiAgents: number }> {
	const [hosts, mailboxes, edgeInstances, aiAgents] = await Promise.all([
		activeHosts(organisationId, monthStart, until),
		monitoredMailboxes(organisationId, until),
		activeEdgeInstances(organisationId, monthStart, until),
		activeAiAgents(organisationId, monthStart, until),
	]);
	return { hosts, mailboxes, edgeInstances, aiAgents };
}

/** Protected apps first seen in the month before `until`. */
export async function protectedAppCount(organisationId: string, month: string, until: Date): Promise<number> {
	return prisma.protectedAppMonth.count({ where: { organisationId, month, firstSeenAt: { lt: until } } });
}

/** The month so far, per meter. */
export async function monthUsage(organisationId: string, now = new Date(), options: { covered?: boolean } = {}): Promise<{ used: Record<SaasMeterId, number>; projected: Record<SaasMeterId, number | null>; protectedApps: string[] }> {
	const start = monthStartOf(now);
	const month = usagePeriod(now);
	const [sums, computers, apps, first, appCount, covered] = await Promise.all([
		signalSums(organisationId, { gte: start }),
		activeComputers(organisationId, start, now),
		prisma.protectedAppMonth.findMany({ where: { organisationId, month }, select: { name: true }, orderBy: { firstSeenAt: "asc" }, take: 1_000 }),
		prisma.ingestUsageDay.findFirst({ where: { day: { gte: start }, databaseConfig: { project: { organisationId } } }, orderBy: { day: "asc" }, select: { day: true } }),
		prisma.protectedAppMonth.count({ where: { organisationId, month } }),
		// SHIELD: security-first pricing — counted only for a security plan (the legacy view shows none).
		options.covered ? coveredCounts(organisationId, start, now) : Promise.resolve({ hosts: 0, mailboxes: 0, edgeInstances: 0, aiAgents: 0 }),
	]);
	const since = first?.day ?? null;
	const project = (value: number) => projectMonthEnd(value, now, since);
	const projectGb = (bytes: number) => {
		const projected = project(bytes);
		return projected === null ? null : toGb(projected);
	};
	return {
		used: { spans: sums.spans, logGb: toGb(sums.logBytes), metricSamples: sums.metricSamples, protectedApps: appCount, computers, ...covered },
		projected: { spans: project(sums.spans), logGb: projectGb(sums.logBytes), metricSamples: project(sums.metricSamples), protectedApps: appCount, computers, ...covered },
		protectedApps: apps.map((a) => a.name),
	};
}

/** The plan limit a meter's included amount is (computers are the plan's devices). */
export function limitKeyOf(id: SaasMeterId): keyof PlanLimits {
	const allowance = SAAS_METERS[id].allowance;
	return (allowance === "computers" ? "devices" : allowance) as keyof PlanLimits;
}

// SHIELD: four-pillar billing (OWNER: 2026-11-18) — annual subscriptions are
// billed for usage once, at the end of the subscription year, against the
// year's allowance (monthly × 12). The year to date is what was reported to
// Base316 for each earlier day of the year (base316_usage_reports, kept for
// good, unlike the 120-day meter rows) plus today's meter rows.

/** The subscription year that `now` falls in, ending at the period end Base316 gave (else the calendar year). */
export function annualPeriod(periodEnd: Date | null | undefined, now: Date): { start: Date; end: Date } {
	const end = periodEnd && !Number.isNaN(periodEnd.getTime()) && periodEnd > now ? new Date(periodEnd) : new Date(Date.UTC(now.getUTCFullYear() + 1, 0, 1));
	const start = new Date(end);
	start.setUTCFullYear(start.getUTCFullYear() - 1);
	return { start, end };
}

/** The period's end at the rate so far since `since`; null before a full day. Pure. */
export function projectToEnd(value: number, now: Date, since: Date, end: Date): number | null {
	const elapsed = now.getTime() - since.getTime();
	if (elapsed < DAY_MS) return null;
	return value + (value / elapsed) * Math.max(0, end.getTime() - now.getTime());
}

/** The SUM meters as reported (usage-recorder.ts PILLAR_METER_KEYS). */
export const REPORTED_SUM_METERS = Object.freeze({
	spans: "spans",
	logGb: "log_gb",
	metricSamples: "metric_samples",
} as const);

export type YearToDate = Record<keyof typeof REPORTED_SUM_METERS, number> & { since: Date | null };

/** The SUM meters from the year's start to now, and the first day counted. */
export async function yearToDate(organisationId: string, start: Date, now: Date): Promise<YearToDate> {
	const today = new Date(Math.floor(now.getTime() / DAY_MS) * DAY_MS);
	const [reported, first, live] = await Promise.all([
		prisma.base316UsageReport.groupBy({ by: ["meter"], where: { organisationId, day: { gte: start, lt: today } }, _sum: { value: true } }),
		prisma.base316UsageReport.findFirst({ where: { organisationId, day: { gte: start } }, orderBy: { day: "asc" }, select: { day: true } }),
		signalSums(organisationId, today),
	]);
	const sumOf = (meter: string) => Number(reported.find((r) => r.meter === meter)?._sum.value ?? 0);
	const anyToday = Boolean(live.spans || live.logBytes || live.metricSamples);
	return {
		spans: sumOf(REPORTED_SUM_METERS.spans) + live.spans,
		logGb: toGb(sumOf(REPORTED_SUM_METERS.logGb) * 1e9 + live.logBytes),
		metricSamples: sumOf(REPORTED_SUM_METERS.metricSamples) + live.metricSamples,
		since: first?.day ?? (anyToday ? today : null),
	};
}

/** Settings → Billing's per-pillar view; self-hosted (no Base316) is "all features included". */
export async function pillarUsageView(organisationId: string, now = new Date()): Promise<PillarUsageView> {
	if (!usesBase316()) return { mode: "self_hosted" };
	const snapshot = await planSnapshot(organisationId);
	const usage = await monthUsage(organisationId, now, { covered: snapshot?.saasCatalog === "security" });
	const free = isFreePlan(snapshot);
	const annual = !free && snapshot?.saasInterval === "annual";
	// SHIELD: security-first pricing — the security plans show the six covered types too.
	const catalog = snapshot?.saasCatalog ?? "legacy";
	const meters = {} as Record<SaasMeterId, MeterInput>;
	for (const id of catalog === "security" ? SECURITY_METER_ORDER : SAAS_METER_ORDER) {
		const included = snapshot ? snapshot.limits[limitKeyOf(id)] : null;
		meters[id] = { used: usage.used[id], included: included ?? null, projected: usage.projected[id] };
	}
	// Free runs Edge Community: not counted against anything.
	if (catalog === "security" && free) meters.edgeInstances = { ...meters.edgeInstances, included: null };
	let period: { start: Date; end: Date } | null = null;
	if (annual) {
		// The year's usage against the year's allowance, projected to the year's end; the month beside it.
		period = annualPeriod(snapshot?.currentPeriodEnd, now);
		const ytd = await yearToDate(organisationId, period.start, now);
		const since = ytd.since && ytd.since > period.start ? ytd.since : period.start;
		for (const id of Object.keys(REPORTED_SUM_METERS) as (keyof typeof REPORTED_SUM_METERS)[]) {
			const monthly = meters[id].included;
			const projected = projectToEnd(ytd[id], now, since, period.end);
			meters[id] = {
				used: ytd[id],
				included: monthly === null ? null : monthly * ANNUAL_ALLOWANCE_MONTHS,
				projected: projected === null ? null : id === "logGb" ? Math.round(projected * 1e8) / 1e8 : Math.round(projected),
				monthToDate: usage.used[id],
			};
		}
	}
	// SHIELD: four-pillar billing — the abuse ceiling, when one stops data (lib/base316/plan-caps.ts).
	const { ceilingView } = await import("@/lib/base316/plan-caps");
	const ceilings = await ceilingView(organisationId, now).catch(() => []);
	return buildPillarUsageView({
		month: usagePeriod(now),
		tier: snapshot?.saasTier ?? null,
		free,
		modules: snapshot?.modules ?? [],
		meters,
		protectedApps: usage.protectedApps,
		interval: annual ? "annual" : "monthly",
		periodStart: period ? period.start.toISOString().slice(0, 10) : null,
		periodEnd: period ? period.end.toISOString().slice(0, 10) : null,
		ceilings,
		catalog,
	});
}
