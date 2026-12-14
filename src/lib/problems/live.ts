import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { consoleLog } from "@/utils/log";
import { query as queryTraces, serviceMap } from "@/lib/apm/read";
import { buildDeploysQuery, buildErrorsQuery } from "@/lib/apm/sql";
import { correlateChange, type ChangeEvent } from "@/lib/behavior/correlate";
import type { GroupedProblem } from "@/lib/problems/group";
import type { ReconcilePlan, StoredOpenProblem } from "@/lib/problems/reconcile";
import type { ProblemDeps } from "@/lib/problems/run";
import { readStoredSignals, tenantsWithSignals, type ProblemTenant } from "@/lib/problems/signals";
// SHIELD: service level objectives — fast SLO burns are problem signals (registers the slo_burn source).
import "@/lib/slo/problem-source";
import { BASELINE_WINDOW_MS, buildBaselineQuery, buildMinuteErrorsQuery, dependencyErrors, errorJumps, JUMP_WINDOW_MS } from "@/lib/problems/trace-signals";
import { severityOf, worstSeverity, type ProblemErrorGroup, type ProblemSignal, type RootCause } from "@/lib/problems/shared";
// SHIELD: automation workflows — opened, worse and closed problems queue matching workflow runs (never throws).
import { workflowsOnProblem } from "@/lib/automation/hook";

// SHIELD: problems — the live dependencies of the scheduled run: Postgres for
// signals and stored problems, the project's own trace table (through the APM
// reads, bounded and LIMITed) for the map, error jumps and the root's top
// errors and releases.

const num = (v: unknown) => {
	const n = typeof v === "number" ? v : Number(v);
	return Number.isFinite(n) ? n : 0;
};
const str = (v: unknown) => (v == null ? "" : String(v));
const isUniqueViolation = (err: unknown) => (err as { code?: string })?.code === "P2002";

async function graph(t: ProblemTenant, now: Date) {
	const map = await serviceMap(t.databaseConfigId, "15m", now);
	return { nodes: map.nodes, edges: map.edges };
}

async function traceSignals(t: ProblemTenant, now: Date, g: { nodes: import("@/lib/apm/shared").MapNode[] }): Promise<ProblemSignal[]> {
	const at = now.getTime();
	const [minutes, baseline] = await Promise.all([
		queryTraces(t.databaseConfigId, buildMinuteErrorsQuery("__TRACES__", at)),
		queryTraces(t.databaseConfigId, buildBaselineQuery("__TRACES__", at)).catch(() => []),
	]);
	const jumps = errorJumps(
		minutes.map((r) => ({ service: str(r.service), at: num(r.at), requests: num(r.requests), errors: num(r.errors) })),
		baseline.map((r) => ({ service: str(r.service), requests: num(r.requests), errors: num(r.errors) }))
	).map((s) => {
		const key = g.nodes.find((n) => n.id === s.node)?.agentKey;
		return { ...s, link: key ? `/agents/${key}?from=services&tab=performance` : "/telemetry/services" };
	});
	return [...jumps, ...dependencyErrors(g.nodes, at - JUMP_WINDOW_MS, at)];
}

/** Flag and settings changes of the environment, as the behavior engine reads them. */
async function changesOf(t: ProblemTenant, since: Date, until: Date): Promise<ChangeEvent[]> {
	const { changes } = await import("@/lib/behavior/live");
	return changes({ id: t.databaseConfigId, projectId: t.projectId, organisationId: t.organisationId }, since, until);
}

async function enrich(t: ProblemTenant, g: GroupedProblem, now: Date): Promise<void> {
	const since = new Date(Math.max(g.root.startedAt - BASELINE_WINDOW_MS, now.getTime() - 24 * 3_600_000));
	const w = { since, until: now };
	const service = g.root.kind === "service" ? g.root.label : null;
	const [errors, deploys, changes] = await Promise.all([
		service ? queryTraces(t.databaseConfigId, buildErrorsQuery("__TRACES__", { since: new Date(g.root.startedAt - 5 * 60_000), until: now }, service)).catch(() => []) : [],
		service ? queryTraces(t.databaseConfigId, buildDeploysQuery("__TRACES__", w, service)).catch(() => []) : [],
		changesOf(t, since, now).catch(() => [] as ChangeEvent[]),
	]);
	const { mayStoreContent } = await import("@/lib/platform/retention/apply");
	const keepText = await mayStoreContent(t.databaseConfigId, "free_text").catch(() => false);
	g.root.topErrors = errors.slice(0, 3).map(
		(r): ProblemErrorGroup => ({ operation: str(r.operation).slice(0, 200), type: str(r.type).slice(0, 200), message: keepText ? str(r.message).slice(0, 300) : null, count: num(r.count), traceId: str(r.traceId), spanId: str(r.spanId) })
	);
	// A version first seen after the window opened is a deploy (the first one was already running).
	const releases: ChangeEvent[] = deploys
		.map((r) => ({ kind: "deploy" as const, label: str(r.version).slice(0, 80), at: num(r.firstSeen), entity: service }))
		.filter((d, i) => i > 0 && d.label);
	g.root.change = correlateChange(g.root.startedAt, g.root.label, [...changes, ...releases]);
}

type Row = { id: string; rootNode: string; signals: Prisma.JsonValue; lastSignalAt: Date; startedAt: Date };

const asSignals = (v: Prisma.JsonValue): ProblemSignal[] => (Array.isArray(v) ? (v as unknown as ProblemSignal[]).filter((s) => s && typeof s === "object" && typeof s.node === "string") : []);

async function openProblems(t: ProblemTenant): Promise<StoredOpenProblem[]> {
	const rows: Row[] = await prisma.problem.findMany({
		where: { organisationId: t.organisationId, projectId: t.projectId, databaseConfigId: t.databaseConfigId, status: "open" },
		select: { id: true, rootNode: true, signals: true, lastSignalAt: true, startedAt: true },
		orderBy: { startedAt: "asc" },
		take: 200,
	});
	return rows.map((r) => ({ id: r.id, rootNode: r.rootNode, signals: asSignals(r.signals), lastSignalAt: r.lastSignalAt.getTime(), startedAt: r.startedAt.getTime() }));
}

/** The incident that gathered any of these alerts: an open one first, else the latest. */
async function incidentFor(t: ProblemTenant, signals: ProblemSignal[]): Promise<string | null> {
	const alertIds = signals.filter((s) => s.type === "alert").map((s) => s.sourceId);
	if (!alertIds.length) return null;
	const links = await prisma.incidentAlert.findMany({
		where: { organisationId: t.organisationId, alertEventId: { in: alertIds.slice(0, 100) }, incident: { projectId: t.projectId } },
		select: { incidentId: true, incident: { select: { status: true, triggeredAt: true } } },
		take: 50,
	});
	const sorted = links.sort((a, b) => Number(b.incident.status !== "resolved") - Number(a.incident.status !== "resolved") || b.incident.triggeredAt.getTime() - a.incident.triggeredAt.getTime());
	return sorted[0]?.incidentId ?? null;
}

const affectedServices = (g: GroupedProblem) => g.affected.filter((id) => id.startsWith("service:")).length;

function rowData(g: GroupedProblem, signals: ProblemSignal[]) {
	const m = getMessage();
	return {
		title: m.PROBLEM_TITLE(g.root.label, Math.max(1, affectedServices(g) + g.blast.nodes.filter((n) => !n.affected && n.kind === "service").length)),
		severity: worstSeverity([g.severity, ...signals.map((s) => s.severity)]),
		rootLabel: g.root.label.slice(0, 200),
		blastRadius: g.blast as unknown as Prisma.InputJsonValue,
		signals: signals as unknown as Prisma.InputJsonValue,
		signalCount: signals.length,
		graph: g.graph as unknown as Prisma.InputJsonValue,
		lastSignalAt: new Date(Math.max(...signals.map((s) => s.lastAt), g.lastSignalAt)),
	};
}

async function apply(t: ProblemTenant, plan: ReconcilePlan, now: Date) {
	let created = 0;
	let updated = 0;
	let closed = 0;
	for (const g of plan.create) {
		try {
			const row = await prisma.problem.create({
				data: {
					organisationId: t.organisationId,
					projectId: t.projectId,
					databaseConfigId: t.databaseConfigId,
					status: "open",
					openKey: g.root.node,
					rootNode: g.root.node,
					rootCause: g.root as unknown as Prisma.InputJsonValue,
					startedAt: new Date(g.startedAt),
					incidentId: await incidentFor(t, g.signals).catch(() => null),
					...rowData(g, g.signals),
				},
			});
			created++;
			await workflowsOnProblem(t, row, "opened");
		} catch (err) {
			// Another open problem already has this root: the next run continues it.
			if (!isUniqueViolation(err)) throw err;
		}
	}
	for (const u of plan.update) {
		const before = await prisma.problem.findFirst({ where: { id: u.id, projectId: t.projectId, status: "open" }, select: { rootNode: true, rootCause: true, incidentId: true, severity: true } });
		if (!before) continue;
		const sameRoot = before.rootNode === u.problem.root.node;
		const prior = (before.rootCause ?? {}) as Partial<RootCause>;
		// The same root keeps the evidence read when it was chosen.
		const rootCause: RootCause = sameRoot ? { ...u.problem.root, topErrors: prior.topErrors ?? [], change: prior.change ?? null } : u.problem.root;
		const data = {
			...rowData(u.problem, u.signals),
			startedAt: new Date(u.startedAt),
			rootCause: rootCause as unknown as Prisma.InputJsonValue,
			incidentId: (await incidentFor(t, u.signals).catch(() => null)) ?? before.incidentId,
		};
		try {
			await prisma.problem.updateMany({ where: { id: u.id, status: "open" }, data: sameRoot ? data : { ...data, rootNode: u.problem.root.node, openKey: u.problem.root.node } });
		} catch (err) {
			if (!isUniqueViolation(err)) throw err;
			// The new root is another open problem's: keep this one's root, take its signals.
			const { rootCause: _drop, ...rest } = data;
			void _drop;
			await prisma.problem.updateMany({ where: { id: u.id, status: "open" }, data: rest });
		}
		updated++;
		// SHIELD: automation workflows — a problem that got worse.
		const rank = { info: 0, warning: 1, critical: 2 };
		if (rank[data.severity] > rank[severityOf(before.severity)]) {
			await workflowsOnProblem(t, { id: u.id, title: data.title, severity: data.severity, rootLabel: data.rootLabel }, "escalated");
		}
	}
	if (plan.close.length) {
		// SHIELD: automation workflows — the problems this run closes, read before closing them.
		const closing = await prisma.problem.findMany({ where: { id: { in: plan.close }, projectId: t.projectId, status: "open" }, select: { id: true, title: true, severity: true, rootLabel: true } });
		const r = await prisma.problem.updateMany({ where: { id: { in: plan.close }, projectId: t.projectId, status: "open" }, data: { status: "closed", openKey: null, closedAt: now } });
		closed = r.count;
		for (const p of closing) await workflowsOnProblem(t, p, "resolved");
	}
	return { created, updated, closed };
}

async function allows(organisationId: string): Promise<boolean> {
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	return moduleJobGate("observability").allows(organisationId);
}

export const liveProblemDeps: ProblemDeps = {
	tenants: (now) => tenantsWithSignals(now),
	allows,
	signals: readStoredSignals,
	graph,
	traceSignals: (t, now, g) => traceSignals(t, now, g),
	openProblems,
	enrich,
	apply: async (t, plan, now) => {
		try {
			return await apply(t, plan, now);
		} catch (err) {
			consoleLog(`Problems: could not save a project's problems: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
			throw err;
		}
	},
	clock: () => Date.now(),
};
