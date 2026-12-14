import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { AlertError, type AlertScope } from "@/lib/alerts/scope";
import { issueTitle } from "@/lib/issues/fingerprint";
import { ISSUE_SORTS, isIssueStatus, type IssueListView, type IssueSort, type IssueStatus, type IssueView } from "@/lib/issues/shared";

// SHIELD: error tracking — what the routes read and change: the issues of
// the caller's project and data source. An id from elsewhere is a 404.

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

type IssueRow = NonNullable<Awaited<ReturnType<typeof prisma.errorIssue.findFirst>>>;

const inScope = (scope: AlertScope) => ({ organisationId: scope.organisationId, projectId: scope.projectId, databaseConfigId: scope.databaseConfigId });

export function toIssueView(row: IssueRow): IssueView {
	return {
		id: row.id,
		title: issueTitle(row),
		source: row.source === "log" ? "log" : "span",
		service: row.service,
		exceptionType: row.exceptionType,
		message: row.message,
		culprit: row.culprit,
		frames: row.frames ? row.frames.split(" | ") : [],
		status: isIssueStatus(row.status) ? row.status : "open",
		count: Number(row.count),
		firstSeen: row.firstSeen.toISOString(),
		lastSeen: row.lastSeen.toISOString(),
		releases: row.releases,
		lastTraceId: row.lastTraceId,
		lastSpanId: row.lastSpanId,
		resolvedAt: iso(row.resolvedAt),
		resolvedByEmail: row.resolvedByEmail,
		regressedAt: iso(row.regressedAt),
	};
}

export type IssueServiceCounts = { open: number; new: number };

/**
 * SHIELD: Command — per app ("" for none), the open issues of the given data
 * sources of one project, and the issues first seen since `since` (any status).
 */
export async function issueCountsByService(
	scope: { organisationId: string; projectId: string; databaseConfigIds: string[] },
	since: Date
): Promise<Map<string, IssueServiceCounts>> {
	const out = new Map<string, IssueServiceCounts>();
	if (!scope.databaseConfigIds.length) return out;
	const where = { organisationId: scope.organisationId, projectId: scope.projectId, databaseConfigId: { in: scope.databaseConfigIds } };
	const [open, fresh] = await Promise.all([
		prisma.errorIssue.groupBy({ by: ["service"], where: { ...where, status: "open" }, _count: { _all: true } }),
		prisma.errorIssue.groupBy({ by: ["service"], where: { ...where, firstSeen: { gte: since } }, _count: { _all: true } }),
	]);
	const entry = (service: string) => out.get(service) || out.set(service, { open: 0, new: 0 }).get(service)!;
	for (const g of open) entry(g.service).open += g._count._all;
	for (const g of fresh) entry(g.service).new += g._count._all;
	return out;
}

const ORDER: Record<IssueSort, object> = { last_seen: { lastSeen: "desc" }, count: { count: "desc" }, first_seen: { firstSeen: "desc" } };

export async function listIssues(scope: AlertScope, query: { status?: string | null; sort?: string | null; service?: string | null }): Promise<IssueListView> {
	const status: IssueStatus = isIssueStatus(query.status) ? query.status : "open";
	const sort: IssueSort = (ISSUE_SORTS as readonly unknown[]).includes(query.sort) ? (query.sort as IssueSort) : "last_seen";
	const service = query.service && query.service.length <= 200 ? query.service : null;
	const [rows, grouped] = await Promise.all([
		prisma.errorIssue.findMany({ where: { ...inScope(scope), status, ...(service ? { service } : {}) }, orderBy: ORDER[sort], take: 200 }),
		prisma.errorIssue.groupBy({ by: ["status"], where: inScope(scope), _count: { _all: true } }),
	]);
	const counts: Record<IssueStatus, number> = { open: 0, resolved: 0, ignored: 0 };
	for (const g of grouped) if (isIssueStatus(g.status)) counts[g.status] = g._count._all;
	return { items: rows.map(toIssueView), counts, canManage: scope.canManage };
}

async function findIssue(scope: AlertScope, id: unknown): Promise<IssueRow> {
	if (typeof id !== "string" || !ID.test(id)) throw new AlertError(getMessage().ISSUE_NOT_FOUND, 404);
	const row = await prisma.errorIssue.findFirst({ where: { id, ...inScope(scope) } });
	if (!row) throw new AlertError(getMessage().ISSUE_NOT_FOUND, 404);
	return row;
}

export async function issueDetail(scope: AlertScope, id: unknown): Promise<IssueView> {
	return toIssueView(await findIssue(scope, id));
}

/** Resolve, ignore or reopen an issue: { status }. Audited by the route. */
export async function setIssueStatus(scope: AlertScope, id: unknown, body: unknown, now = new Date()): Promise<IssueView> {
	const status = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).status : undefined;
	if (!isIssueStatus(status)) throw new AlertError(getMessage().ISSUE_INVALID_STATUS, 400);
	const row = await findIssue(scope, id);
	const data =
		status === "resolved"
			? { status, resolvedAt: now, resolvedByEmail: scope.email || null, ignoredAt: null }
			: status === "ignored"
				? { status, ignoredAt: now, resolvedAt: null, resolvedByEmail: null }
				: { status, resolvedAt: null, resolvedByEmail: null, ignoredAt: null };
	await prisma.errorIssue.updateMany({ where: { id: row.id, ...inScope(scope) }, data });
	return toIssueView(await findIssue(scope, row.id));
}
