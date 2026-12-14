import prisma from "@/lib/prisma";
import { getCurrentUser } from "@/lib/session";
import { toCsv, Cell } from "@/lib/platform/collector/spend-export";
import type { Window } from "@/lib/platform/collector/queries";

// Reading the audit log: who did what in Shield360, who looked at what, and
// who signed in. Only an organisation's owners and admins read it, and only
// their own organisation's records.

export const CATEGORIES = ["change", "access", "auth"] as const;
export type Category = (typeof CATEGORIES)[number];
const OUTCOMES = ["success", "denied", "failed"] as const;

export type AuditFilters = {
	category?: Category;
	outcome?: (typeof OUTCOMES)[number];
	/** Actor email or key name, exact. */
	actor?: string;
	/** Records about one person, computer, or item. */
	target?: string;
	/** Free text over the action and path. */
	search?: string;
	/** SHIELD: drill-down (C10) — one record by its id: the window is not applied, the organization and environment are. */
	id?: string;
};

export function parseAuditFilters(body: unknown): AuditFilters {
	const raw = (body || {}) as Record<string, unknown>;
	const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 256) : undefined);
	return {
		category: CATEGORIES.find((c) => c === raw.category),
		outcome: OUTCOMES.find((o) => o === raw.outcome),
		actor: text(raw.actor),
		target: text(raw.target),
		search: text(raw.search),
		id: typeof raw.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(raw.id) ? raw.id : undefined,
	};
}

/**
 * The organisation whose audit log the caller may read: their current one,
 * when they are its owner or an admin. Returns null for everyone else.
 */
export async function auditReaderOrganisation(permission = "compliance.audit.view"): Promise<string | null> {
	const { currentPrincipal, allows } = await import("@/lib/rbac/permissions");
	const principal = await currentPrincipal();
	if (!principal?.organisationId) return null;
	// SHIELD: auditor access — an Auditor reads one environment's records, never
	// the organisation's whole log; auditReaderScope says which.
	if (principal.auditor) return null;
	return allows(principal.permissions, permission) ? principal.organisationId : null;
}

/**
 * SHIELD: auditor access — whose audit log the caller may read, and for an
 * Auditor the one environment it is narrowed to. Null for everyone else who
 * lacks the permission.
 */
export async function auditReaderScope(permission = "compliance.audit.view"): Promise<{ organisationId: string; environmentId?: string } | null> {
	const { currentPrincipal, allows } = await import("@/lib/rbac/permissions");
	const principal = await currentPrincipal();
	if (!principal?.organisationId || !allows(principal.permissions, permission)) return null;
	if (principal.auditor) {
		return principal.auditor.databaseConfigId && !principal.auditor.ended
			? { organisationId: principal.organisationId, environmentId: principal.auditor.databaseConfigId }
			: null;
	}
	return { organisationId: principal.organisationId };
}

/**
 * SHIELD: auditor access — records about one environment: written with its
 * database config, or naming it as the tenant in their details.
 */
export function environmentFilter(environmentId?: string) {
	if (!environmentId) return {};
	return {
		AND: [{ OR: [{ databaseConfigId: environmentId }, { metadata: { path: ["tenantId"], equals: environmentId } }] }],
	};
}

function where(organisationId: string, window: Window, f: AuditFilters, environmentId?: string) {
	// One record by id, wherever it falls in time; still only this organization's (and environment's).
	if (f.id) return { organisationId, ...environmentFilter(environmentId), id: f.id };
	return {
		organisationId,
		...environmentFilter(environmentId),
		createdAt: { gte: window.start, lte: window.end },
		...(f.category ? { category: f.category } : {}),
		...(f.outcome ? { outcome: f.outcome } : {}),
		...(f.actor ? { actorEmail: f.actor } : {}),
		...(f.target ? { targetId: f.target } : {}),
		...(f.search
			? {
					OR: [
						{ action: { contains: f.search, mode: "insensitive" as const } },
						{ path: { contains: f.search, mode: "insensitive" as const } },
						{ targetId: { contains: f.search, mode: "insensitive" as const } },
					],
				}
			: {}),
	};
}

export type AuditRow = {
	id: string;
	createdAt: string;
	category: string;
	action: string;
	outcome: string;
	actorType: string;
	actorEmail: string;
	targetType: string;
	targetId: string;
	method: string;
	path: string;
	status: number | null;
	ip: string;
	metadata: Record<string, unknown>;
};

export type AuditReport = {
	summary: { events: number; changes: number; access: number; signIns: number; failedSignIns: number; denied: number; actors: number };
	topActors: { actor: string; events: number }[];
	events: AuditRow[];
	truncated: boolean;
};

const LIST_LIMIT = 300;
const EXPORT_LIMIT = 100_000;

const toRow = (e: {
	id: string;
	createdAt: Date;
	category: string;
	action: string;
	outcome: string;
	actorType: string;
	actorEmail: string | null;
	targetType: string | null;
	targetId: string | null;
	method: string | null;
	path: string | null;
	status: number | null;
	ip: string | null;
	metadata: unknown;
}): AuditRow => ({
	id: e.id,
	createdAt: e.createdAt.toISOString(),
	category: e.category,
	action: e.action,
	outcome: e.outcome,
	actorType: e.actorType,
	actorEmail: e.actorEmail || "",
	targetType: e.targetType || "",
	targetId: e.targetId || "",
	method: e.method || "",
	path: e.path || "",
	status: e.status,
	ip: e.ip || "",
	metadata: (e.metadata && typeof e.metadata === "object" ? e.metadata : {}) as Record<string, unknown>,
});

export async function getAuditReport(organisationId: string, window: Window, filters: AuditFilters, environmentId?: string): Promise<AuditReport> {
	const w = where(organisationId, window, filters, environmentId);
	const [byCategory, failedSignIns, denied, actors, events] = await Promise.all([
		prisma.auditEvent.groupBy({ by: ["category"], where: w, _count: { _all: true } }),
		prisma.auditEvent.count({ where: { ...w, category: "auth", outcome: "failed" } }),
		prisma.auditEvent.count({ where: { ...w, outcome: "denied" } }),
		prisma.auditEvent.groupBy({
			by: ["actorEmail"],
			where: { ...w, actorEmail: { not: null } },
			_count: { _all: true },
			orderBy: { _count: { actorEmail: "desc" } },
			take: 50,
		}),
		prisma.auditEvent.findMany({ where: w, orderBy: { createdAt: "desc" }, take: LIST_LIMIT + 1 }),
	]);
	const count = (c: string) => byCategory.find((b) => b.category === c)?._count._all || 0;
	return {
		summary: {
			events: byCategory.reduce((n, b) => n + b._count._all, 0),
			changes: count("change"),
			access: count("access"),
			signIns: count("auth"),
			failedSignIns,
			denied,
			actors: actors.length,
		},
		topActors: actors.slice(0, 10).map((a) => ({ actor: a.actorEmail || "", events: a._count._all })),
		events: events.slice(0, LIST_LIMIT).map(toRow),
		truncated: events.length > LIST_LIMIT,
	};
}

export async function buildAuditCsv(organisationId: string, window: Window, filters: AuditFilters, environmentId?: string): Promise<string> {
	const rows = await prisma.auditEvent.findMany({
		where: where(organisationId, window, filters, environmentId),
		orderBy: { createdAt: "asc" },
		take: EXPORT_LIMIT,
	});
	const header: Cell[] = ["Event ID", "Time (UTC)", "Category", "Action", "Outcome", "Actor type", "Actor", "Target type", "Target", "Method", "Path", "Status", "IP address", "Details"];
	return toCsv([
		header,
		...rows.map(toRow).map((r) => [
			r.id,
			r.createdAt,
			r.category,
			r.action,
			r.outcome,
			r.actorType,
			r.actorEmail,
			r.targetType,
			r.targetId,
			r.method,
			r.path,
			r.status ?? "",
			r.ip,
			Object.keys(r.metadata).length ? JSON.stringify(r.metadata) : "",
		]),
	]);
}
