import prisma from "@/lib/prisma";
import { nodeId } from "@/lib/apm/shared";
import { serviceOf } from "@/lib/incidents/policy";
import { PROBLEM_LIMITS, severityOf, type ProblemSignal, type ProblemSignalType } from "@/lib/problems/shared";

// SHIELD: problems — the signals read from Postgres for one project: alerts
// firing (or seen in the lookback), behavior findings still open (anomalies,
// and security ones as detections), analyst findings about those alerts, and
// uptime monitors that are down. Each source is bounded by time and `take`.
// Every signal names its service as a node; one that names none is left out
// (it still reaches incidents through its alert).
//
// SLO burns: the SLO module registers its source with
// registerProblemSignalSource({ type: "slo_burn", read }) (lib/slo/problem-source.ts,
// imported by live.ts) and its signals group like any other.

/** `primary`: the project's oldest environment, where project-wide signals (uptime) count. */
export type ProblemTenant = { organisationId: string; projectId: string; databaseConfigId: string; primary?: boolean };

export type ProblemSignalSource = {
	type: ProblemSignalType;
	read(tenant: ProblemTenant, since: Date, now: Date): Promise<ProblemSignal[]>;
};

const extraSources: ProblemSignalSource[] = [];

/** Adds a signal source (an SLO module's burn alerts, for one). Registering the same object twice is a no-op. */
export function registerProblemSignalSource(source: ProblemSignalSource): void {
	if (!extraSources.includes(source)) extraSources.push(source);
}

export const registeredSignalSources = (): readonly ProblemSignalSource[] => extraSources;

const serviceNode = (name: string) => (name ? nodeId("service", name) : "");
const clip = (s: string, n = 160) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

async function alertSignals(t: ProblemTenant, since: Date): Promise<{ signals: ProblemSignal[]; alertIds: Map<string, string> }> {
	const rows = await prisma.alertEvent.findMany({
		where: {
			organisationId: t.organisationId,
			// An alert of this environment; one that names only the project counts in its primary environment.
			OR: [{ databaseConfigId: t.databaseConfigId }, ...(t.primary ? [{ projectId: t.projectId, databaseConfigId: null }] : [])],
			AND: [{ OR: [{ status: "firing" }, { lastSeenAt: { gte: since } }] }],
			firedAt: { gte: new Date(since.getTime() - 24 * 3_600_000) },
		},
		select: { id: true, kind: true, severity: true, title: true, attributes: true, firedAt: true, lastSeenAt: true, link: true },
		orderBy: { firedAt: "desc" },
		take: PROBLEM_LIMITS.maxSignalsPerSource,
	});
	const alertIds = new Map<string, string>();
	const signals: ProblemSignal[] = [];
	for (const r of rows) {
		const node = serviceNode(serviceOf(r));
		if (!node) continue;
		alertIds.set(r.id, node);
		signals.push({
			type: "alert",
			sourceId: r.id,
			node,
			severity: severityOf(r.severity),
			title: clip(r.title),
			startedAt: r.firedAt.getTime(),
			lastAt: r.lastSeenAt.getTime(),
			link: r.link && r.link.startsWith("/") && !r.link.startsWith("//") ? r.link.slice(0, 500) : "/alerts",
		});
	}
	return { signals, alertIds };
}

async function behaviorSignals(t: ProblemTenant, since: Date): Promise<ProblemSignal[]> {
	const rows = await prisma.behaviorFinding.findMany({
		where: { databaseConfigId: t.databaseConfigId, status: { in: ["open", "acknowledged"] }, lastSeenAt: { gte: since } },
		select: { id: true, kind: true, category: true, signal: true, entity: true, severity: true, value: true, firstSeenAt: true, lastSeenAt: true },
		orderBy: { lastSeenAt: "desc" },
		take: PROBLEM_LIMITS.maxSignalsPerSource,
	});
	return rows
		.filter((r) => r.entity && r.kind !== "prediction")
		.map((r) => ({
			type: r.category === "security" ? ("detection" as const) : ("anomaly" as const),
			sourceId: r.id,
			node: serviceNode(r.entity),
			severity: severityOf(r.severity),
			title: clip(`${r.signal} ${r.kind}`),
			startedAt: r.firstSeenAt.getTime(),
			lastAt: r.lastSeenAt.getTime(),
			value: r.value,
			link: r.category === "security" ? "/detections" : `/telemetry/behavior?finding=${encodeURIComponent(r.id)}`,
		}));
}

async function analystSignals(t: ProblemTenant, alertIds: Map<string, string>): Promise<ProblemSignal[]> {
	if (!alertIds.size) return [];
	const rows = await prisma.analystFinding.findMany({
		where: { organisationId: t.organisationId, databaseConfigId: t.databaseConfigId, alertEventId: { in: [...alertIds.keys()] }, status: { in: ["new", "acknowledged"] } },
		select: { id: true, title: true, severity: true, alertEventId: true, createdAt: true, updatedAt: true },
		take: PROBLEM_LIMITS.maxSignalsPerSource,
	});
	return rows.map((r) => ({
		type: "detection" as const,
		sourceId: r.id,
		node: alertIds.get(r.alertEventId ?? "") ?? "",
		severity: severityOf(r.severity),
		title: clip(r.title),
		startedAt: r.createdAt.getTime(),
		lastAt: r.updatedAt.getTime(),
		link: `/analyst/findings?finding=${encodeURIComponent(r.id)}`,
	}));
}

async function uptimeSignals(t: ProblemTenant, now: Date): Promise<ProblemSignal[]> {
	const rows = await prisma.uptimeMonitor.findMany({
		where: { organisationId: t.organisationId, projectId: t.projectId, enabled: true, status: "down", service: { not: "" } },
		select: { id: true, name: true, service: true, severity: true, downSince: true, lastCheckedAt: true },
		take: PROBLEM_LIMITS.maxSignalsPerSource,
	});
	return rows.map((r) => ({
		type: "uptime" as const,
		sourceId: r.id,
		node: serviceNode(r.service),
		severity: severityOf(r.severity),
		title: clip(r.name),
		startedAt: (r.downSince ?? r.lastCheckedAt ?? now).getTime(),
		lastAt: (r.lastCheckedAt ?? now).getTime(),
		link: `/telemetry/uptime?monitor=${encodeURIComponent(r.id)}`,
	}));
}

/** Every Postgres-backed signal of one project in the lookback. A source that fails is skipped. */
export async function readStoredSignals(t: ProblemTenant, now: Date): Promise<ProblemSignal[]> {
	const since = new Date(now.getTime() - PROBLEM_LIMITS.lookbackMs);
	const alerts = await alertSignals(t, since).catch(() => ({ signals: [] as ProblemSignal[], alertIds: new Map<string, string>() }));
	const rest = await Promise.all([
		behaviorSignals(t, since).catch(() => []),
		analystSignals(t, alerts.alertIds).catch(() => []),
		t.primary ? uptimeSignals(t, now).catch(() => []) : Promise.resolve([] as ProblemSignal[]),
		...extraSources.map((s) =>
			s
				.read(t, since, now)
				.then((list) => list.slice(0, PROBLEM_LIMITS.maxSignalsPerSource))
				.catch(() => [])
		),
	]);
	return [...alerts.signals, ...rest.flat()].filter((s) => s.node);
}

/** Organizations, projects and environments with a signal in the lookback or an open problem, oldest environment first, at most `limit`. */
export async function tenantsWithSignals(now: Date, limit: number = PROBLEM_LIMITS.maxProjectsPerTick): Promise<ProblemTenant[]> {
	const since = new Date(now.getTime() - PROBLEM_LIMITS.lookbackMs);
	// GROUP BY in the database, so the bound is on distinct environments, not rows.
	const take = limit * 4;
	const [alerts, findings, monitors, open] = await Promise.all([
		prisma.alertEvent.groupBy({
			by: ["databaseConfigId", "projectId"],
			where: { OR: [{ status: "firing" }, { lastSeenAt: { gte: since } }], firedAt: { gte: new Date(since.getTime() - 24 * 3_600_000) } },
			orderBy: [{ databaseConfigId: "asc" }, { projectId: "asc" }],
			take,
		}),
		prisma.behaviorFinding.groupBy({ by: ["databaseConfigId"], where: { status: { in: ["open", "acknowledged"] }, lastSeenAt: { gte: since } }, orderBy: { databaseConfigId: "asc" }, take }),
		prisma.uptimeMonitor.groupBy({ by: ["projectId"], where: { enabled: true, status: "down", service: { not: "" } }, orderBy: { projectId: "asc" }, take }),
		// Open problems are revisited until they close.
		prisma.problem.groupBy({ by: ["databaseConfigId"], where: { status: "open" }, orderBy: { databaseConfigId: "asc" }, take }),
	]);
	const configIds = new Set<string>();
	for (const r of [...open, ...alerts, ...findings]) if (r.databaseConfigId) configIds.add(r.databaseConfigId);
	// Alerts that name a project and no environment count in its oldest one, like uptime.
	const projectIds = new Set<string>(monitors.map((m) => m.projectId));
	for (const a of alerts) if (!a.databaseConfigId && a.projectId) projectIds.add(a.projectId);
	const configs = await prisma.databaseConfig.findMany({
		where: { OR: [{ id: { in: [...configIds] } }, { projectId: { in: [...projectIds] } }] },
		select: { id: true, projectId: true, createdAt: true, project: { select: { organisationId: true } } },
		orderBy: [{ createdAt: "asc" }, { id: "asc" }],
		take: limit * 4,
	});
	// Uptime monitors belong to a project, not an environment: they count once, in its oldest environment.
	const primary = new Map<string, string>();
	for (const c of configs) if (c.projectId && !primary.has(c.projectId)) primary.set(c.projectId, c.id);
	return configs
		.filter((c) => c.projectId && c.project?.organisationId && (configIds.has(c.id) || primary.get(c.projectId) === c.id))
		.slice(0, limit)
		.map((c) => ({ organisationId: c.project!.organisationId, projectId: c.projectId!, databaseConfigId: c.id, primary: primary.get(c.projectId!) === c.id }));
}
