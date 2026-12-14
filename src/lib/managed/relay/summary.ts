import { providerGrantEnded } from "@/lib/managed/policy";
import { effectiveTargets, tierOf } from "@/lib/managed/tiers";

// SHIELD: managed relay — the raw summary of one organisation, before
// redaction (redaction.ts decides what of it may leave).
//
// Fast sections, every batch: the grant's tier, the environments, alerts
// firing or resolved in the last day, incidents open or closed in the last
// week, the provider's findings and actions of the last 30 days, and the
// playbooks. Slow sections, at most hourly (`full`): CVE exposure per
// environment (the security posture summary's one bounded read each),
// telemetry health (collector, Edge and extension check-ins), a 30-day
// "work done" funnel and this month's and last month's managed-service
// counts for the monthly report.
//
// Indexed Postgres reads, scoped by organisation; every part is read on its
// own, so one that fails is left out rather than sent as zero.

const db = async () => (await import("@/lib/prisma")).default;

const DAY_MS = 86_400_000;
const MAX_ENVIRONMENTS = 20;
const HEALTHY_MS = 15 * 60_000;
const ATTENTION_MS = DAY_MS;
const COLLECTOR_KINDS = ["machine", "browser", "proxy", "ide", "edge"];

async function settle<T>(read: () => Promise<T>): Promise<T | undefined> {
	try {
		return await read();
	} catch {
		return undefined;
	}
}

const monthKey = (at: Date) => at.toISOString().slice(0, 7);
const monthStart = (at: Date, back = 0) => new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() - back, 1));

type HealthGroup = { databaseConfigId: string; kind: string; _count: { _all: number } };

/**
 * Check-in counts per environment and kind, merged from three grouped counts:
 * healthy (seen in 15 minutes), needing attention (in a day), disconnected
 * (longer, or never). Pure.
 */
export function mergeHealth(groups: { healthy: HealthGroup[]; attention: HealthGroup[]; disconnected: HealthGroup[] }) {
	const rows = new Map<string, { environmentId: string; kind: string; healthy: number; attention: number; disconnected: number }>();
	for (const state of ["healthy", "attention", "disconnected"] as const) {
		for (const g of groups[state]) {
			const kind = COLLECTOR_KINDS.includes(g.kind) ? g.kind : "other";
			const key = `${g.databaseConfigId}:${kind}`;
			const row = rows.get(key) ?? { environmentId: g.databaseConfigId, kind, healthy: 0, attention: 0, disconnected: 0 };
			row[state] += g._count._all;
			rows.set(key, row);
		}
	}
	return Array.from(rows.values());
}

export async function buildRawSummary(organisationId: string, options: { providerKey: string; full: boolean; now?: Date }): Promise<Record<string, unknown>> {
	const prisma = await db();
	const now = options.now ?? new Date();
	const summary: Record<string, unknown> = {};

	const environments = await settle(() =>
		prisma.databaseConfig.findMany({
			where: { project: { organisationId } },
			select: { id: true, environment: true, projectId: true, project: { select: { name: true } } },
			orderBy: { createdAt: "asc" },
			take: 50,
		})
	);
	if (environments) summary.environments = environments.map((e) => ({ id: e.id, kind: e.environment, name: [e.project?.name, e.environment].filter(Boolean).join(" / ") }));
	const envIds = (environments ?? []).map((e) => e.id);

	const grant = await settle(async () => {
		const grants = await prisma.providerGrant.findMany({
			where: { organisationId, providerKey: options.providerKey, revokedAt: null, expiresAt: { gt: now } },
			select: { tier: true, expiresAt: true, revokedAt: true, responseTargets: true },
			orderBy: { expiresAt: "desc" },
			take: 1,
		});
		const current = grants.find((g) => !providerGrantEnded(g, now));
		if (!current) return null;
		const org = await prisma.organisation.findUnique({ where: { id: organisationId }, select: { timezone: true } });
		const tier = tierOf(current.tier);
		return { tier, expiresAt: current.expiresAt, timezone: org?.timezone ?? null, responseTargets: effectiveTargets(tier, current.responseTargets) };
	});
	if (grant) summary.grant = grant;

	const alerts = await settle(() =>
		prisma.alertEvent.findMany({
			where: { organisationId, OR: [{ status: "firing" }, { resolvedAt: { gte: new Date(now.getTime() - DAY_MS) } }] },
			select: { id: true, kind: true, severity: true, status: true, databaseConfigId: true, firedAt: true, lastSeenAt: true, resolvedAt: true, occurrences: true, acknowledgedAt: true, title: true },
			orderBy: { firedAt: "desc" },
			take: 500,
		})
	);
	if (alerts) summary.alerts = alerts.map((a) => ({ ...a, environmentId: a.databaseConfigId, acknowledged: !!a.acknowledgedAt }));

	const incidents = await settle(() =>
		prisma.securityCase.findMany({
			where: { databaseConfig: { project: { organisationId } }, OR: [{ status: { in: ["new", "investigating", "escalated"] } }, { closedAt: { gte: new Date(now.getTime() - 7 * DAY_MS) } }] },
			select: { id: true, severity: true, status: true, source: true, databaseConfigId: true, createdAt: true, updatedAt: true, slaDueAt: true, closedAt: true, riskScore: true, title: true },
			orderBy: { createdAt: "desc" },
			take: 500,
		})
	);
	if (incidents) summary.incidents = incidents.map((c) => ({ ...c, environmentId: c.databaseConfigId }));

	const since = new Date(now.getTime() - 30 * DAY_MS);
	const findings = await settle(() =>
		prisma.managedFinding.findMany({
			where: { organisationId, OR: [{ status: { in: ["open", "acknowledged"] } }, { createdAt: { gte: since } }, { statusChangedAt: { gte: since } }] },
			select: { id: true, externalId: true, severity: true, category: true, status: true, databaseConfigId: true, createdAt: true, dueAt: true, firstResponseAt: true, statusChangedAt: true, resolvedAt: true, statusNote: true },
			orderBy: { createdAt: "desc" },
			take: 500,
		})
	);
	if (findings) summary.findings = findings.map((f) => ({ ...f, environmentId: f.databaseConfigId }));

	const actions = await settle(async () => {
		const rows = await prisma.managedActionRequest.findMany({
			where: { organisationId, OR: [{ status: "pending" }, { createdAt: { gte: since } }, { executedAt: { gte: since } }] },
			select: { id: true, findingId: true, kind: true, source: true, status: true, databaseConfigId: true, createdAt: true, decidedAt: true, executedAt: true, undoneAt: true, expiresAt: true, failureReason: true },
			orderBy: { createdAt: "desc" },
			take: 300,
		});
		const sent = rows.length
			? await prisma.managedRelayInbound.findMany({ where: { organisationId, resultId: { in: rows.map((r) => r.id) } }, select: { messageId: true, resultId: true } })
			: [];
		const refOf = new Map(sent.map((s) => [s.resultId, s.messageId]));
		return rows.map((r) => ({ ...r, environmentId: r.databaseConfigId, ref: refOf.get(r.id) }));
	});
	if (actions) summary.actions = actions;

	const playbooks = await settle(() =>
		prisma.managedPlaybook.findMany({
			where: { organisationId },
			select: { id: true, template: true, databaseConfigId: true, maxDurationMinutes: true, layer: true, revokedAt: true, lastTriggeredAt: true, name: true, routes: true, apps: true },
			take: 100,
		})
	);
	if (playbooks) summary.playbooks = playbooks.map((p) => ({ ...p, environmentId: p.databaseConfigId, active: !p.revokedAt }));

	if (!options.full) return summary;

	const cves = await settle(async () => {
		const { gatherPostureData } = await import("@/lib/reports/posture/posture");
		const out: Record<string, unknown>[] = [];
		for (const env of (environments ?? []).filter((e): e is typeof e & { projectId: string } => !!e.projectId).slice(0, MAX_ENVIRONMENTS)) {
			const posture = await settle(() => gatherPostureData({ organisationId, projectId: env.projectId, databaseConfigId: env.id }, 30, now));
			if (posture?.cves) out.push({ environmentId: env.id, ...posture.cves, impactsFound: posture.impacts.found });
		}
		return out;
	});
	if (cves) summary.cves = cves;

	const health = await settle(async () => {
		if (!envIds.length) return [];
		const fresh = new Date(now.getTime() - HEALTHY_MS);
		const stale = new Date(now.getTime() - ATTENTION_MS);
		const grouped = (lastSeen: Record<string, unknown>) =>
			prisma.collectorDevice.groupBy({ by: ["databaseConfigId", "kind"], where: { databaseConfigId: { in: envIds }, revokedAt: null, ...lastSeen }, _count: { _all: true } }) as unknown as Promise<HealthGroup[]>;
		const [healthy, attention, disconnected] = await Promise.all([
			grouped({ lastSeenAt: { gte: fresh } }),
			grouped({ lastSeenAt: { gte: stale, lt: fresh } }),
			grouped({ OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: stale } }] }),
		]);
		return mergeHealth({ healthy, attention, disconnected });
	});
	if (health) summary.health = health;

	const funnel = await settle(async () => {
		const [alertsRaised, casesOpened, casesEscalated, findingsOpened, actionsExecuted, responses] = await Promise.all([
			prisma.alertEvent.count({ where: { organisationId, firedAt: { gte: since } } }),
			prisma.securityCase.count({ where: { databaseConfig: { project: { organisationId } }, createdAt: { gte: since } } }),
			prisma.securityCase.count({ where: { databaseConfig: { project: { organisationId } }, createdAt: { gte: since }, status: "escalated" } }),
			prisma.managedFinding.count({ where: { organisationId, createdAt: { gte: since } } }),
			prisma.managedActionRequest.count({ where: { organisationId, executedAt: { gte: since } } }),
			envIds.length ? prisma.responseAction.groupBy({ by: ["outcome"], where: { databaseConfigId: { in: envIds }, createdAt: { gte: since } }, _count: { _all: true } }) : Promise.resolve([]),
		]);
		const of = (outcome: string) => (responses as { outcome: string; _count: { _all: number } }[]).find((g) => g.outcome === outcome)?._count._all ?? 0;
		const blocking = Array.isArray(summary.cves) ? (summary.cves as { block?: number }[]).reduce((sum, c) => sum + (c.block ?? 0), 0) : 0;
		return { windowDays: 30, alertsRaised, casesOpened, casesEscalated, findingsOpened, actionsExecuted, prevented: { edgeBlocked: of("blocked"), edgeChallenged: of("challenged"), virtualPatchesBlocking: blocking } };
	});
	if (funnel) summary.funnel = funnel;

	const months = await settle(async () => {
		const { findingsIn, actionsIn } = await import("@/lib/reports/managed/gather");
		const out: Record<string, unknown>[] = [];
		for (const back of [0, 1]) {
			const start = monthStart(now, back);
			const end = back === 0 ? now : monthStart(now, back - 1);
			const [f, a, responses] = await Promise.all([
				settle(() => findingsIn(organisationId, start, end, now)),
				settle(() => actionsIn(organisationId, start, end)),
				settle(() => (envIds.length ? prisma.responseAction.groupBy({ by: ["outcome"], where: { databaseConfigId: { in: envIds }, createdAt: { gte: start, lt: end } }, _count: { _all: true } }) : Promise.resolve([]))),
			]);
			const of = (outcome: string) => (responses as { outcome: string; _count: { _all: number } }[] | undefined)?.find((g) => g.outcome === outcome)?._count._all ?? 0;
			out.push({ month: monthKey(start), findings: f, actions: a, attacks: responses ? { blocked: of("blocked"), challenged: of("challenged"), alerted: of("alerted") } : undefined });
		}
		return out;
	});
	if (months) summary.months = months;

	return summary;
}
