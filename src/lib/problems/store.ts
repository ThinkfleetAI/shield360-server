import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { consoleLog } from "@/utils/log";
import { writeAuditEvent } from "@/lib/audit/record";
import { AlertError, type AlertScope } from "@/lib/alerts/scope";
import {
	PROBLEM_ID,
	PROBLEM_LIMITS,
	isProblemStatusFilter,
	severityOf,
	type BlastRadius,
	type ProblemDetailView,
	type ProblemGraph,
	type ProblemList,
	type ProblemSignal,
	type ProblemView,
	type RootCause,
} from "@/lib/problems/shared";

// SHIELD: problems — what the routes read and change. Every read and write
// names the caller's organization, project and environment (database
// config), so an id from elsewhere is a 404.

type Row = NonNullable<Awaited<ReturnType<typeof prisma.problem.findFirst>>>;

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const inScope = (s: Pick<AlertScope, "organisationId" | "projectId" | "databaseConfigId">) => ({ organisationId: s.organisationId, projectId: s.projectId, databaseConfigId: s.databaseConfigId });
const obj = <T>(v: Prisma.JsonValue, fallback: T): T => (v && typeof v === "object" ? (v as unknown as T) : fallback);
const blastOf = (v: Prisma.JsonValue): BlastRadius => {
	const b = obj<Partial<BlastRadius>>(v, {});
	return { nodes: Array.isArray(b.nodes) ? b.nodes : [], requests: Number(b.requests) || 0, failedRequests: Number(b.failedRequests) || 0 };
};

export function toProblemView(row: Row): ProblemView {
	const blast = blastOf(row.blastRadius);
	const signals = Array.isArray(row.signals) ? (row.signals as unknown as ProblemSignal[]) : [];
	const affected = new Set([...signals.map((s) => s.node), ...blast.nodes.map((n) => n.node)].filter((id) => typeof id === "string" && id.startsWith("service:")));
	return {
		id: row.id,
		status: row.status === "closed" ? "closed" : "open",
		title: row.title,
		severity: severityOf(row.severity),
		rootNode: row.rootNode,
		rootLabel: row.rootLabel,
		signalCount: row.signalCount,
		affectedNodes: [...new Set(signals.map((s) => s.node).filter((n) => typeof n === "string"))].sort().slice(0, PROBLEM_LIMITS.maxGraphNodes),
		affectedServices: affected.size,
		failedRequests: blast.failedRequests,
		incidentId: row.incidentId,
		startedAt: row.startedAt.toISOString(),
		lastSignalAt: row.lastSignalAt.toISOString(),
		closedAt: iso(row.closedAt),
		acknowledgedAt: iso(row.acknowledgedAt),
		acknowledgedByEmail: row.acknowledgedByEmail,
	};
}

/** Open problems first (newest first), then closed ones; with the tile counts. */
export async function listProblems(scope: AlertScope, status: string | null): Promise<ProblemList> {
	const filter = status || "all";
	if (!isProblemStatusFilter(filter)) throw new AlertError(getMessage().PROBLEM_INVALID_STATUS, 400);
	const where = filter === "all" ? inScope(scope) : { ...inScope(scope), status: filter };
	const [rows, open, critical, acknowledged, closed] = await Promise.all([
		prisma.problem.findMany({ where, orderBy: [{ status: "desc" }, { startedAt: "desc" }], take: PROBLEM_LIMITS.maxList }),
		prisma.problem.count({ where: { ...inScope(scope), status: "open" } }),
		prisma.problem.count({ where: { ...inScope(scope), status: "open", severity: "critical" } }),
		prisma.problem.count({ where: { ...inScope(scope), status: "open", acknowledgedAt: { not: null } } }),
		prisma.problem.count({ where: { ...inScope(scope), status: "closed" } }),
	]);
	return { items: rows.map(toProblemView), counts: { open, critical, acknowledged, closed } };
}

async function findProblem(scope: AlertScope, id: unknown): Promise<Row> {
	if (typeof id !== "string" || !PROBLEM_ID.test(id)) throw new AlertError(getMessage().PROBLEM_NOT_FOUND, 404);
	const row = await prisma.problem.findFirst({ where: { id, ...inScope(scope) } });
	if (!row) throw new AlertError(getMessage().PROBLEM_NOT_FOUND, 404);
	return row;
}

export async function problemDetail(scope: AlertScope, id: unknown): Promise<ProblemDetailView> {
	const row = await findProblem(scope, id);
	const incident = row.incidentId
		? await prisma.incident.findFirst({ where: { id: row.incidentId, organisationId: scope.organisationId, projectId: scope.projectId }, select: { id: true, title: true, status: true } })
		: null;
	const rootCause = obj<RootCause | null>(row.rootCause, null);
	return {
		...toProblemView(row),
		rootCause: rootCause && typeof rootCause.node === "string" ? { ...rootCause, alternatives: rootCause.alternatives ?? [], topErrors: rootCause.topErrors ?? [], signalTypes: rootCause.signalTypes ?? [] } : null,
		blastRadius: blastOf(row.blastRadius),
		signals: Array.isArray(row.signals) ? (row.signals as unknown as ProblemSignal[]) : [],
		graph: obj<ProblemGraph>(row.graph, { nodes: [], edges: [] }),
		incident,
		summary: row.summary ? { text: row.summary, model: row.summaryModel, at: (row.summaryAt ?? row.updatedAt).toISOString() } : null,
		canManage: scope.canManage,
	};
}

async function audit(scope: AlertScope, action: string, id: string, metadata: Record<string, unknown> = {}) {
	await writeAuditEvent(
		{ category: "change", action, outcome: "success", targetType: "problem", targetId: id, metadata: { projectId: scope.projectId, ...metadata } },
		{ actorType: "user", actorId: scope.userId, actorEmail: scope.email, organisationId: scope.organisationId, databaseConfigId: scope.databaseConfigId }
	).catch((err) => consoleLog(`Problem audit failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`));
}

/**
 * Acknowledges a problem as the caller, and its incident too while that is
 * still triggered (the incident records it on its own timeline). Twice
 * changes nothing.
 */
export async function acknowledgeProblem(scope: AlertScope, id: unknown, now = new Date()): Promise<ProblemView> {
	const row = await findProblem(scope, id);
	const r = await prisma.problem.updateMany({
		where: { id: row.id, ...inScope(scope), acknowledgedAt: null },
		data: { acknowledgedAt: now, acknowledgedByUserId: scope.userId, acknowledgedByEmail: scope.email ?? null },
	});
	if (r.count) {
		await audit(scope, "problem.acknowledged", row.id);
		if (row.incidentId) {
			const { acknowledgeIncident } = await import("@/lib/incidents/store");
			await acknowledgeIncident(scope, row.incidentId, now).catch(() => undefined);
		}
	}
	return toProblemView(await findProblem(scope, row.id));
}

/** Saves Rex's summary on the problem. */
export async function saveProblemSummary(scope: AlertScope, id: string, text: string, model: string, now = new Date()): Promise<void> {
	await prisma.problem.updateMany({ where: { id, ...inScope(scope) }, data: { summary: text.slice(0, 4_000), summaryModel: model.slice(0, 120), summaryAt: now } });
	await audit(scope, "problem.summarized", id);
}

export { findProblem };
